#!/usr/bin/env python3
"""N8 real-image rehearsal for the zero-downtime slot deployment program."""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[2] / 'scripts/deploy'))

import harness as H  # noqa: E402
from harness import (BUILD_SHAS, CHECK_KEYS, Fixture, ImageCatalog, MigrationLab,  # noqa: E402
                     PUBLIC_CONFIG, SERVICES, docker, free_port, http_json, http_upload,
                     safe_message, wait_until)
import agent  # noqa: E402
import release as rel  # noqa: E402
import slots  # noqa: E402

RUN_PY = str(Path(__file__).resolve())
REQUIRED_IMAGES = [
    'zd-n8-web:main', 'zd-n8-web:old', 'zd-n8-web:new',
    'zd-n8-server:main', 'zd-n8-server:old', 'zd-n8-server:new',
    'zd-n8-server:online', 'zd-n8-server:offline', 'zd-n8-server:broken',
    'zd-n8-sync:main', 'zd-n8-sync:old', 'zd-n8-sync:new',
]


def make_work_root(prefix):
    work = Path(tempfile.mkdtemp(prefix='zd-n8-suite-'))
    probe_root = work / 'probe_root'
    (probe_root / 'scripts/deploy/probe').mkdir(parents=True)
    (probe_root / 'web').mkdir(parents=True)
    source = H.ROOT / 'scripts/deploy/probe'
    for item in source.iterdir():
        if item.is_file():
            shutil.copy2(item, probe_root / 'scripts/deploy/probe' / item.name)
    shutil.copy2(H.ROOT / 'web/package.json', probe_root / 'web/package.json')
    cid = docker(['create', 'zd-n8-web:main']).decode().strip()
    try:
        subprocess.run(['docker', 'cp', cid + ':/app/node_modules', str(probe_root / 'web')],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    finally:
        subprocess.run(['docker', 'rm', '-f', cid], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not (probe_root / 'web/node_modules/@hocuspocus').exists():
        raise RuntimeError('web image node_modules extraction failed')
    return work, probe_root


def base_release(fixture, tag, baseline_tag='main', run_id=1):
    spec = {service: tag for service in SERVICES}
    baseline = {service: baseline_tag for service in SERVICES}
    return {
        'version': 1, 'repository': rel.REPOSITORY, 'environment': 'production',
        'sha': BUILD_SHAS[tag], 'platform': 'linux/amd64', 'runtime_contract': 1,
        'config_sha256': rel.fingerprint(fixture.public_config), 'run_id': run_id, 'run_attempt': 1,
        'images': fixture.catalog.refs(spec), 'baseline': fixture.catalog.refs(baseline),
        'evidence_sha256': 'e' * 64,
    }


def container_image(cid):
    return docker(['inspect', '--format', '{{.Image}}', cid]).decode().strip()


def container_running(cid):
    return docker(['inspect', '--format', '{{.State.Running}}', cid]).decode().strip() == 'true'


def expected_image(fixture, reference):
    return fixture.rt.image_id(reference)


def slot_containers(fixture, service, slot):
    return fixture.container_ids('%s-%s' % (service, slot))


def serving_release(fixture, version):
    try:
        shas = rel.service_shas(version)
        status, body = http_json('GET', fixture.web_base + '/api/deployment', timeout=3)
        if status != 200 or not isinstance(body, dict) or body.get('sha') != shas['web'] or body.get('status') != 'ready':
            return False
        status, health = http_json('GET', fixture.api_base + '/health', timeout=3)
        if status != 200 or not isinstance(health, dict) or health.get('status') != 'ok':
            return False
        slots_mode = fixture.layout == 'slots' or (fixture.state_dir / 'proxy' / 'active.json').exists()
        if slots_mode:
            active = fixture.rt.active_slots()
            for service in SERVICES:
                cid = fixture.container_id('%s-%s' % (service, active[service]))
                if not container_running(cid) or container_image(cid) != expected_image(fixture, version['images'][service]):
                    return False
        else:
            for service in SERVICES:
                cid = fixture.container_id(service)
                if not container_running(cid) or container_image(cid) != expected_image(fixture, version['images'][service]):
                    return False
        return True
    except Exception:
        return False


def legacy_ids(fixture):
    return {service: fixture.container_ids(service) for service in SERVICES}


def download_attachment(fixture, file_id):
    request = urllib.request.Request(
        fixture.api_base + '/boards/%s/files/%s' % (fixture.account['board'], file_id),
        headers={'authorization': 'Bearer ' + fixture.account['access_token']})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=10) as response:
        return response.read()


def upload_attachment(fixture, content):
    status, body = http_upload(
        fixture.api_base + '/boards/%s/files' % fixture.account['board'],
        fixture.account['access_token'], content)
    if status != 201 or not body or not body.get('id'):
        raise RuntimeError('attachment upload failed HTTP %s' % status)
    return body['id']


def attempt_record(fixture, ident):
    state = fixture.store.read()
    return state.get('attempts', {}).get(str(ident))


def empty_metrics():
    return {'http_requests': 0, 'http_failures': 0, 'longest_failure_ms': 0,
            'sync_gap_ms': None, 'sync_written': None, 'sync_missing': None}


def criterion(name, passed, detail=''):
    return {'name': name, 'pass': bool(passed), 'detail': detail}


def failed_in(attempt, phase):
    failure = attempt.get('failure') or {}
    return criterion('failed_in_' + phase, failure.get('phase') == phase, 'failure=%s' % failure)


def make_result(test_id, name, criteria, detail=None, reproduction='', exception=None):
    passed = all(item['pass'] for item in criteria)
    failure = None
    if not passed:
        failed = [item for item in criteria if not item['pass']]
        failure = '; '.join('%s: %s' % (item['name'], item['detail'] or 'FAIL') for item in failed[:4])
    return {
        'id': test_id,
        'name': name,
        'status': 'PASS' if passed else 'FAIL',
        'criteria': criteria,
        'detail': detail or {},
        'exception': exception,
        'failure_reason': failure,
        'reproduction': reproduction,
    }


class TestContext:
    def __init__(self, fixture, work_root, probe_root, round_index):
        self.fixture = fixture
        self.work_root = work_root
        self.probe_root = probe_root
        self.round_index = round_index
        self.metrics = None
        self.detail = {}
        self.exception = None

    def start_probe(self):
        self.fixture.start_probe(self.work_root, self.probe_root)

    def stop_probe(self):
        self.metrics = self.fixture.stop_probe()
        return self.metrics

    def metrics_or_empty(self):
        return self.metrics if self.metrics is not None else empty_metrics()


def setup_fixture(ctx, layout, base_tag, paused, baseline_tag='main', require_lock=False):
    fixture = ctx.fixture
    fixture.create_resources()
    base = base_release(fixture, base_tag, baseline_tag=baseline_tag)
    fixture.start_base(base, require_lock=require_lock)
    history = fixture.save_initial(base, paused=paused)
    fixture.setup_account()
    ctx.start_probe()
    return base, history


def finish_probe_metrics(ctx):
    metrics = ctx.stop_probe()
    return metrics


def run_worker(job_path):
    job = json.loads(Path(job_path).read_text())
    evidence = job['evidence']
    github = H.FakeGitHub()
    github.main = job['main_sha']
    github.evidence = evidence
    image_map = job['image_map']
    fixture_stub = type('FixtureStub', (), {'catalog': None})
    rt = H.HarnessSlotRuntime(job['config'], github, image_map, job['smoke_ctx'])
    rt.smoke_fail_once = set(job.get('smoke_fail') or [])
    store = agent.Store(job['state_dir'])
    try:
        slots.apply_slots(store, rt, job['ident'], job['manifest'])
    except Exception as error:
        sys.stderr.write(safe_message(error) + '\n')
        return 1
    return 0


def start_worker(fixture, ident, manifest, smoke_fail=()):
    job = {
        'config': fixture.config,
        'image_map': fixture.catalog.map,
        'evidence': fixture.github.evidence,
        'manifest': manifest,
        'ident': ident,
        'main_sha': manifest['sha'],
        'smoke_ctx': fixture.smoke_ctx,
        'state_dir': str(fixture.state_dir),
        'smoke_fail': list(smoke_fail),
    }
    job_path = fixture.dir / ('worker-%d-%s.json' % (ident, secrets.token_hex(3)))
    job_path.write_text(json.dumps(job))
    job_path.chmod(0o600)
    proc = subprocess.Popen([sys.executable, RUN_PY, '--worker', str(job_path)],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                            start_new_session=True)
    return proc, job_path


def wait_for_phase(fixture, proc, target, timeout=90):
    deadline = time.monotonic() + timeout
    state_path = fixture.state_dir / 'state.json'
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            return False, proc.stderr.read() if proc.stderr else ''
        try:
            state = json.loads(state_path.read_text())
        except (OSError, ValueError):
            state = None
        active = (state or {}).get('active')
        if active and active.get('phase') == target:
            return True, ''
        time.sleep(0.01)
    return False, 'timeout waiting for phase %s' % target


def ensure_serving_matches(fixture, release_obj):
    try:
        state = fixture.store.read()
        if release_obj.get('sha') != state['current'].get('sha'):
            return False, 'recorded current sha differs'
        active = fixture.rt.active_slots()
        for service in SERVICES:
            cid = fixture.container_id('%s-%s' % (service, active[service]))
            if not container_running(cid):
                return False, service + ' not running'
            if container_image(cid) != expected_image(fixture, release_obj['images'][service]):
                return False, service + ' image differs'
        return (serving_release(fixture, release_obj), 'serving check failed' if not serving_release(fixture, release_obj) else '')
    except Exception as error:
        return False, safe_message(error)


# --- individual tests -------------------------------------------------------

def test_01(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'legacy_runtime', 'main', paused=False)
    try:
        candidate, evidence, details = H.make_manifest(
            fixture, BUILD_SHAS['old'], {s: 'old' for s in SERVICES}, base['images'], history,
            rel.fingerprint(fixture.public_config), run_id=101)
        fixture.github.main = candidate['sha']
        agent.apply(fixture.store, fixture.rt, 101, candidate)
    finally:
        metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 101) or {}
    state = fixture.store.read()
    serving = serving_release(fixture, candidate)
    criteria = [
        criterion('deploy_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        criterion('current_updated', state.get('current', {}).get('sha') == candidate['sha'],
                  'current sha=%s' % state.get('current', {}).get('sha')),
        criterion('serving_old', serving, 'web/api/containers do not match old images'),
        criterion('downtime_measured', metrics.get('longest_failure_ms') is not None,
                  'probe did not report failures'),
    ]
    detail = {'attempt': {k: attempt.get(k) for k in ('outcome', 'rollback', 'failure', 'phases')},
              'migration_evidence': details,
              'downtime_ms': metrics.get('longest_failure_ms'),
              'api_summary': base['sha'] + ' -> ' + candidate['sha']}
    return make_result(1, 'legacy main -> old via agent.apply', criteria, detail,
                       reproduction='Run test 1 with --only 1.')


def test_02(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'legacy_adopt', 'main', paused=True)
    before = legacy_ids(fixture)
    fixture.write_config_file()
    rejected = False
    message = ''
    try:
        slots.adopt(fixture.store, fixture.rt, str(fixture.config_path))
    except Exception as error:
        rejected = True
        message = safe_message(error)
    metrics = ctx.stop_probe()
    after_state = fixture.store.read()
    proxy_files = any((fixture.state_dir / 'proxy' / name).exists()
                      for name in ('active.json', 'nginx.conf'))
    config_now = json.loads(fixture.config_path.read_text())
    unchanged = (before == legacy_ids(fixture) and all(before[s] for s in SERVICES)
                 and serving_release(fixture, base))
    criteria = [
        criterion('rejected', rejected, message or 'adopt did not reject'),
        criterion('services_unchanged', unchanged, 'legacy container ids or serving changed'),
        criterion('state_unchanged', after_state.get('active') is None and after_state.get('paused') is True
                  and not proxy_files and 'layout' not in config_now,
                  'state/proxy/config changed: active=%s paused=%s proxy=%s layout=%s' % (
                      after_state.get('active'), after_state.get('paused'), proxy_files,
                      config_now.get('layout'))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s' % metrics.get('http_failures')),
        criterion('sync_gap_zero', metrics.get('sync_gap_ms') == 0 and metrics.get('sync_error') is None,
                  'gap=%s err=%s' % (metrics.get('sync_gap_ms'), metrics.get('sync_error'))),
    ]
    return make_result(2, 'adopt-slots refused while main sync lacks leader lock', criteria,
                       {'rejection': message, 'before_ids': {k: len(v) for k, v in before.items()}},
                       reproduction='Run test 2 with --only 2.')


def test_03(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'legacy_adopt', 'old', paused=True, require_lock=True)
    fixture.write_config_file()
    content = ('attachment-' + secrets.token_hex(4)).encode()
    try:
        file_id = upload_attachment(fixture, content)
    except Exception as error:
        file_id = None
        ctx.detail['upload_error'] = safe_message(error)
    adopted = False
    adopt_error = None
    try:
        slots.adopt(fixture.store, fixture.rt, str(fixture.config_path))
        adopted = True
    except Exception as error:
        adopt_error = safe_message(error)
    metrics = ctx.stop_probe()
    after = fixture.store.read()
    config_now = json.loads(fixture.config_path.read_text())
    attachment_ok = False
    if file_id:
        try:
            attachment_ok = download_attachment(fixture, file_id) == content
        except Exception as error:
            ctx.detail['download_error'] = safe_message(error)
    data_kept = attachment_ok and metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None
    serving = serving_release(fixture, base)
    active_ok = False
    try:
        active_ok = fixture.rt.active_slots() == {'web': 'a', 'server': 'a', 'sync': 'a'}
    except Exception:
        active_ok = False
    criteria = [
        criterion('adopt_success', adopted, adopt_error or 'ok'),
        criterion('downtime_measured', metrics.get('longest_failure_ms') is not None,
                  'probe missing'),
        criterion('data_kept', data_kept,
                  'attachment=%s missing=%s sync_error=%s' % (
                      attachment_ok, metrics.get('sync_missing'), metrics.get('sync_error'))),
        criterion('slots_layout', adopted and config_now.get('layout') == 'slots' and active_ok and serving,
                  'layout=%s active_ok=%s serving=%s' % (config_now.get('layout'), active_ok, serving)),
    ]
    return make_result(3, 'adopt-slots succeeds from old legacy layout', criteria,
                       {'metrics': metrics, 'adopt_error': adopt_error,
                        'state_active': after.get('active'), 'state_paused': after.get('paused')},
                       reproduction='Run test 3 with --only 3.')


def test_04(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'legacy_adopt', 'old', paused=True, require_lock=True)
    fixture.write_config_file()
    content = ('attachment-' + secrets.token_hex(4)).encode()
    try:
        file_id = upload_attachment(fixture, content)
    except Exception as error:
        file_id = None
        ctx.detail['upload_error'] = safe_message(error)
    fixture.rt.smoke_fail_once.add(base['sha'])
    raised = False
    message = ''
    try:
        slots.adopt(fixture.store, fixture.rt, str(fixture.config_path))
    except Exception as error:
        raised = True
        message = safe_message(error)
    metrics = ctx.stop_probe()
    config_now = json.loads(fixture.config_path.read_text())
    proxy_files = any((fixture.state_dir / 'proxy' / name).exists()
                      for name in ('active.json', 'nginx.conf'))
    legacy_restored = (bool(legacy_ids(fixture)['web']) and bool(legacy_ids(fixture)['server'])
                       and bool(legacy_ids(fixture)['sync']) and serving_release(fixture, base)
                       and not proxy_files and 'layout' not in config_now)
    attachment_ok = False
    if file_id:
        try:
            attachment_ok = download_attachment(fixture, file_id) == content
        except Exception as error:
            ctx.detail['download_error'] = safe_message(error)
    data_kept = attachment_ok and metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None
    state = fixture.store.read()
    criteria = [
        criterion('failure_raised', raised, message or 'adopt did not fail'),
        criterion('injected_smoke_reached', fixture.rt.injected_smoke_failed,
                  message or 'smoke injection never triggered'),
        criterion('legacy_restored', legacy_restored and state.get('active') is None,
                  'legacy_restored=%s active=%s' % (legacy_restored, state.get('active'))),
        criterion('data_kept', data_kept,
                  'attachment=%s missing=%s' % (attachment_ok, metrics.get('sync_missing'))),
    ]
    return make_result(4, 'adopt-slots with failing new-slot smoke restores legacy', criteria,
                       {'metrics': metrics, 'error': message,
                        'injected_smoke': fixture.rt.injected_smoke_failed},
                       reproduction='Run test 4 with --only 4.')


def test_05_base(ctx, ident=105):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    candidate, evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, base['images'], history,
        rel.fingerprint(fixture.public_config), run_id=ident)
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, ident, candidate)
    return base, candidate, history, details


def test_05(ctx):
    fixture = ctx.fixture
    base, candidate, history, details = test_05_base(ctx)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 105) or {}
    state = fixture.store.read()
    active = {}
    try:
        active = fixture.rt.active_slots()
    except Exception:
        active = {}
    criteria = [
        criterion('outcome_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s rollback=%s' % (
                      attempt.get('outcome'), attempt.get('failure'), attempt.get('rollback'))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s longest=%s' % (metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
        criterion('sync_gap_within_10s', metrics.get('sync_gap_ms') is not None
                  and metrics.get('sync_gap_ms') <= 10000 and metrics.get('sync_error') is None,
                  'gap=%s err=%s' % (metrics.get('sync_gap_ms'), metrics.get('sync_error'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_written', 0) > 0,
                  'written=%s missing=%s' % (metrics.get('sync_written'), metrics.get('sync_missing'))),
        criterion('slots_b_serving', active == {'web': 'b', 'server': 'b', 'sync': 'b'}
                  and state.get('current', {}).get('sha') == candidate['sha'],
                  'active=%s current=%s' % (active, state.get('current', {}).get('sha'))),
    ]
    return make_result(5, 'old -> new full slot rotation', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'phases')},
                        'migration_evidence': details, 'active_slots': active},
                       reproduction='Run test 5 with --only 5.')


def test_06(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    before_server = fixture.container_ids('server-a')
    before_sync = fixture.container_ids('sync-a')
    before_web = fixture.container_ids('web-a')
    spec = {'web': 'new', 'server': 'old', 'sync': 'old'}
    candidate, _evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], spec, base['images'], history,
        rel.fingerprint(fixture.public_config), run_id=106, kind='web', baseline_sha=base['sha'])
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, 106, candidate)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 106) or {}
    state = fixture.store.read()
    active = fixture.rt.active_slots()
    after_server = fixture.container_ids('server-a')
    after_sync = fixture.container_ids('sync-a')
    criteria = [
        criterion('outcome_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s' % metrics.get('http_failures')),
        criterion('sync_gap_zero', metrics.get('sync_gap_ms') == 0 and metrics.get('sync_error') is None,
                  'gap=%s err=%s' % (metrics.get('sync_gap_ms'), metrics.get('sync_error'))),
        criterion('server_sync_ids_unchanged', before_server == after_server and before_sync == after_sync
                  and bool(before_server) and bool(before_sync),
                  'server %s->%s sync %s->%s' % (before_server, after_server, before_sync, after_sync)),
        criterion('web_slot_b_serving', active == {'web': 'b', 'server': 'a', 'sync': 'a'}
                  and serving_release(fixture, candidate)
                  and state.get('current', {}).get('sha') == candidate['sha'],
                  'active=%s current=%s' % (active, state.get('current', {}).get('sha'))),
    ]
    return make_result(6, 'web-only slot rotation keeps server and sync', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'phases')},
                        'active_slots': active, 'migration_evidence': details},
                       reproduction='Run test 6 with --only 6.')


def test_07(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    spec = {'web': 'new', 'server': 'broken', 'sync': 'new'}
    candidate, _evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], spec, base['images'], history,
        rel.fingerprint(fixture.public_config), run_id=107,
        history_tag='new', migration_tag='new')
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, 107, candidate)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 107) or {}
    state = fixture.store.read()
    active = {}
    try:
        active = fixture.rt.active_slots()
    except Exception:
        pass
    criteria = [
        criterion('outcome_failure', attempt.get('outcome') == 'failure',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        failed_in(attempt, 'candidates'),
        criterion('server_crashed', bool(fixture.rt.failed_starts)
                  and (fixture.rt.failed_starts[0]['restarts'] > 0 or fixture.rt.failed_starts[0]['exit_code'] == 1),
                  'failed_starts=%s' % fixture.rt.failed_starts),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s' % metrics.get('http_failures')),
        criterion('sync_gap_zero', metrics.get('sync_gap_ms') == 0 and metrics.get('sync_error') is None,
                  'gap=%s err=%s' % (metrics.get('sync_gap_ms'), metrics.get('sync_error'))),
        criterion('old_version_continues', active == {'web': 'a', 'server': 'a', 'sync': 'a'}
                  and serving_release(fixture, base)
                  and state.get('current', {}).get('sha') == base['sha'],
                  'active=%s current=%s' % (active, state.get('current', {}).get('sha'))),
    ]
    return make_result(7, 'broken new server fails without touching serving old', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'phases')},
                        'active_slots': active, 'failed_starts': fixture.rt.failed_starts},
                       reproduction='Run test 7 with --only 7.')


def test_08(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    candidate, evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, base['images'], history,
        rel.fingerprint(fixture.public_config), run_id=108)
    fixture.github.main = candidate['sha']
    fixture.rt.smoke_fail_once.add(candidate['sha'])
    slots.apply_slots(fixture.store, fixture.rt, 108, candidate)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 108) or {}
    state = fixture.store.read()
    active = fixture.rt.active_slots()
    criteria = [
        criterion('outcome_failure', attempt.get('outcome') == 'failure',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        failed_in(attempt, 'smoke'),
        criterion('rollback_succeeded', attempt.get('rollback') == 'succeeded',
                  'rollback=%s' % attempt.get('rollback')),
        criterion('injected_smoke_reached', fixture.rt.injected_smoke_failed,
                  'post-switch smoke injection was never reached'),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s longest=%s' % (metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                  'written=%s missing=%s err=%s' % (
                      metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
        criterion('old_still_serving', active == {'web': 'a', 'server': 'a', 'sync': 'a'}
                  and serving_release(fixture, base)
                  and state.get('current', {}).get('sha') == base['sha'],
                  'active=%s current=%s' % (active, state.get('current', {}).get('sha'))),
    ]
    return make_result(8, 'post-switch smoke failure rolls back to old', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'phases')},
                        'injected_smoke': fixture.rt.injected_smoke_failed, 'active_slots': active},
                       reproduction='Run test 8 with --only 8.')


def online_manifest(fixture, base, history, ident, server_tag='online'):
    spec = {'web': 'new', 'server': server_tag, 'sync': 'new'}
    sha = BUILD_SHAS[server_tag]
    return H.make_manifest(fixture, sha, spec, base['images'], history,
                           rel.fingerprint(fixture.public_config), run_id=ident)


def test_09(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    candidate, evidence, details = online_manifest(fixture, base, history, 109, 'online')
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, 109, candidate)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 109) or {}
    table_created = fixture.table_exists('zd_probe') and fixture.column_exists('boards', 'zd_note')
    criteria = [
        criterion('outcome_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s longest=%s' % (metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                  'written=%s missing=%s err=%s' % (
                      metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
        criterion('online_table_created', table_created,
                  'zd_probe=%s boards.zd_note=%s' % (
                      fixture.table_exists('zd_probe'), fixture.column_exists('boards', 'zd_note'))),
    ]
    return make_result(9, 'server online migration V15 deploys without stopping', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'phases')},
                        'migration_evidence': details, 'table_created': table_created},
                       reproduction='Run test 9 with --only 9.')


def psql_lock_session(fixture):
    pg = fixture.container_id('postgres')
    proc = subprocess.Popen(
        ['docker', 'exec', '-i', pg, 'sh', '-c',
         'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    proc.stdin.write("BEGIN;\nLOCK TABLE boards IN ROW EXCLUSIVE MODE;\nSELECT 'LOCKED';\n")
    proc.stdin.flush()
    import select
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        ready, _, _ = select.select([proc.stdout], [], [], 0.2)
        if proc.stdout in ready:
            line = proc.stdout.readline().strip()
            if line == 'LOCKED':
                return proc
        if proc.poll() is not None:
            break
    raise RuntimeError('boards lock session did not confirm')


def unlock_session(proc):
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.stdin.write('ROLLBACK;\n\\q\n')
            proc.stdin.flush()
            proc.stdin.close()
        proc.wait(timeout=10)
    except Exception:
        proc.kill()
        proc.wait(timeout=5)


def test_10(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    candidate, evidence, details = online_manifest(fixture, base, history, 1010, 'online')
    fixture.github.main = candidate['sha']
    lock = None
    try:
        lock = psql_lock_session(fixture)
        slots.apply_slots(fixture.store, fixture.rt, 1010, candidate)
    finally:
        unlock_session(lock)
    attempt1 = attempt_record(fixture, 1010) or {}
    history_after_fail = fixture.db_history()
    schema_unchanged = (not fixture.table_exists('zd_probe')
                        and not fixture.column_exists('boards', 'zd_note'))
    history_unchanged = rel.digest(history_after_fail) == rel.digest(history)
    active_after_fail = {}
    try:
        active_after_fail = fixture.rt.active_slots()
    except Exception:
        pass
    old_serving_after_fail = serving_release(fixture, base)
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, 1011, candidate)
    attempt2 = attempt_record(fixture, 1011) or {}
    metrics = ctx.stop_probe()
    state = fixture.store.read()
    table_after_retry = fixture.table_exists('zd_probe') and fixture.column_exists('boards', 'zd_note')
    criteria = [
        criterion('locked_deploy_failure', attempt1.get('outcome') == 'failure',
                  'outcome=%s failure=%s' % (attempt1.get('outcome'), attempt1.get('failure'))),
        failed_in(attempt1, 'candidates'),
        criterion('failed_by_lock_timeout', bool(fixture.rt.failed_starts)
                  and 'lock timeout' in fixture.rt.failed_starts[0]['log'],
                  'failed_starts=%s' % fixture.rt.failed_starts),
        criterion('db_history_unchanged', history_unchanged,
                  'flyway history digest changed after failed migration'),
        criterion('schema_unchanged', schema_unchanged,
                  'zd_probe=%s boards.zd_note=%s' % (
                      fixture.table_exists('zd_probe'), fixture.column_exists('boards', 'zd_note'))),
        criterion('old_serving_during_failure', active_after_fail == {'web': 'a', 'server': 'a', 'sync': 'a'}
                  and old_serving_after_fail,
                  'active=%s serving=%s' % (active_after_fail, old_serving_after_fail)),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s longest=%s' % (metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
        criterion('retry_success_after_unlock', attempt2.get('outcome') == 'success',
                  'retry outcome=%s failure=%s' % (attempt2.get('outcome'), attempt2.get('failure'))),
        criterion('table_after_retry', table_after_retry,
                  'zd_probe=%s boards.zd_note=%s' % (
                      fixture.table_exists('zd_probe'), fixture.column_exists('boards', 'zd_note'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                  'written=%s missing=%s err=%s' % (
                      metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
    ]
    return make_result(10, 'locked boards fails online migration, retry succeeds', criteria,
                       {'metrics': metrics,
                        'attempt_locked': {k: attempt1.get(k) for k in ('outcome', 'failure', 'rollback')},
                        'attempt_retry': {k: attempt2.get(k) for k in ('outcome', 'failure', 'rollback')},
                        'failed_starts': fixture.rt.failed_starts, 'migration_evidence': details, 'current_sha': state.get('current', {}).get('sha')},
                       reproduction='Run test 10 with --only 10. Open psql in postgres, run LOCK TABLE boards IN ROW EXCLUSIVE MODE in a transaction, then deploy the online image.')


def test_11(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    candidate, evidence, details = online_manifest(fixture, base, history, 111, 'offline')
    fixture.github.main = candidate['sha']
    slots.apply_slots(fixture.store, fixture.rt, 111, candidate)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, 111) or {}
    state = fixture.store.read()
    criteria = [
        criterion('outcome_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s rollback=%s' % (
                      attempt.get('outcome'), attempt.get('failure'), attempt.get('rollback'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None
                  and metrics.get('sync_written', 0) > 0,
                  'written=%s missing=%s err=%s' % (
                      metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
        criterion('stopped_and_measured', metrics.get('longest_failure_ms', 0) > 0,
                  'longest_failure_ms=%s' % metrics.get('longest_failure_ms')),
        criterion('current_updated', state.get('current', {}).get('sha') == candidate['sha'],
                  'current=%s' % state.get('current', {}).get('sha')),
    ]
    return make_result(11, 'server offline migration V15 stops and deploys', criteria,
                       {'metrics': metrics, 'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'phases')},
                        'migration_evidence': details,
                        'downtime_ms': metrics.get('longest_failure_ms')},
                       reproduction='Run test 11 with --only 11.')


def record_matches_reality(fixture, attempt, target):
    state = fixture.store.read()
    problems = []
    if attempt.get('failure', {}).get('phase') != target:
        problems.append('failure.phase=%s' % attempt.get('failure', {}).get('phase'))
    running = attempt.get('running') or {}
    if running.get('state') == 'serving':
        ok, why = ensure_serving_matches(fixture, state['current'])
        if not ok:
            problems.append('claims serving but ' + why)
        if attempt.get('sha') != state['current'].get('sha'):
            problems.append('sha %s != current %s' % (attempt.get('sha'), state['current'].get('sha')))
    elif running.get('state') == 'unverified':
        if attempt.get('sha') is not None:
            problems.append('unverified record has sha')
        if not state.get('paused'):
            problems.append('unverified/error should pause')
        try:
            fixture.rt.active_slots()
        except Exception as error:
            problems.append('proxy active unreadable: ' + safe_message(error))
    else:
        problems.append('unexpected running state %s' % running.get('state'))
    actual_digest = rel.digest(fixture.db_history())
    if state.get('current_migrations_sha256') != actual_digest:
        problems.append('recorded migration digest differs from actual DB')
    return (not problems), '; '.join(problems)


def test_12(ctx):
    subcases = []
    aggregate = {'http_requests': 0, 'http_failures': 0, 'longest_failure_ms': 0,
                 'sync_gap_ms': 0, 'sync_written': 0, 'sync_missing': 0}
    for index, target in enumerate(['candidates', 'switch', 'sync', 'smoke']):
        ident = 1200 + index
        fixture = Fixture('r%dt12%s' % (ctx.round_index, target), 'slots',
                          ctx.work_root, ctx.fixture.catalog, ctx.fixture.lab)
        subctx = TestContext(fixture, ctx.work_root, ctx.probe_root, ctx.round_index)
        sub = {'phase': target, 'status': 'FAIL'}
        try:
            base, history = setup_fixture(subctx, 'slots', 'old', paused=False, require_lock=True)
            candidate, evidence, details = H.make_manifest(
                fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, base['images'], history,
                rel.fingerprint(fixture.public_config), run_id=ident)
            fixture.github.main = candidate['sha']
            proc, job_path = start_worker(fixture, ident, candidate)
            reached, detail = wait_for_phase(fixture, proc, target, timeout=90)
            killed = False
            if reached:
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait(timeout=10)
                killed = True
            else:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=5)
            recover_error = None
            journal_phase = (fixture.store.read().get('active') or {}).get('phase')
            if fixture.store.read().get('active') is not None:
                try:
                    slots.recover_slots(fixture.store, fixture.rt)
                except Exception as error:
                    recover_error = safe_message(error)
            metrics = subctx.metrics or {}
            if subctx.metrics is None:
                metrics = fixture.stop_probe()
                subctx.metrics = metrics
            metrics = subctx.metrics
            for key in ('http_requests', 'http_failures', 'sync_written'):
                aggregate[key] += metrics.get(key) or 0
            aggregate['longest_failure_ms'] = max(aggregate['longest_failure_ms'],
                                                  metrics.get('longest_failure_ms') or 0)
            aggregate['sync_gap_ms'] = max(aggregate['sync_gap_ms'], metrics.get('sync_gap_ms') or 0)
            aggregate['sync_missing'] = max(aggregate['sync_missing'], metrics.get('sync_missing') or 0)
            attempt = attempt_record(fixture, ident) or {}
            state = fixture.store.read()
            matches, why = record_matches_reality(fixture, attempt, target) if attempt else (False, 'no attempt record')
            criteria = [
                criterion('killed_at_phase', killed, detail if not reached else 'killed'),
                criterion('journal_at_kill', journal_phase == target, 'phase=%s' % journal_phase),
                criterion('recorded_outcome', attempt.get('outcome') in ('failure', 'error'),
                          'outcome=%s' % attempt.get('outcome')),
                criterion('active_cleared', state.get('active') is None, 'active=%s' % state.get('active')),
                criterion('record_matches_reality', matches, why),
                criterion('http_continued', metrics.get('http_failures') == 0,
                          'http_failures=%s longest=%s' % (
                              metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
                criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                          'written=%s missing=%s err=%s' % (
                              metrics.get('sync_written'), metrics.get('sync_missing'),
                              metrics.get('sync_error'))),
            ]
            sub['status'] = 'PASS' if all(c['pass'] for c in criteria) else 'FAIL'
            sub['criteria'] = criteria
            sub['metrics'] = metrics
            sub['attempt'] = {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'running', 'sha')}
            sub['recover_error'] = recover_error
            sub['worker_detail'] = detail if not reached else ''
            sub['killed'] = killed
            if not reached:
                sub['worker_error'] = detail[-300:] if isinstance(detail, str) else ''
        except Exception as error:
            sub['error'] = safe_message(error)
            sub['trace'] = traceback.format_exc()[-1000:]
        finally:
            try:
                if subctx.metrics is None:
                    subctx.stop_probe()
            except Exception:
                pass
            sub['cleanup'] = fixture.cleanup()
        subcases.append(sub)
    criteria = [criterion('phase_' + item['phase'], item['status'] == 'PASS',
                          item.get('worker_detail') or item.get('error') or '')
                for item in subcases]
    return make_result(12, 'SIGKILL at candidates/switch/sync/smoke then recover',
                       criteria, {'subcases': subcases, 'aggregate_metrics': aggregate},
                       reproduction='Run test 12 with --only 12.') , aggregate


def test_13(ctx):
    fixture = ctx.fixture
    ident = 1300
    fixture.create_resources()
    base = base_release(fixture, 'old')
    fixture.start_base(base, require_lock=True)
    history = fixture.save_initial(base, paused=False)
    fixture.setup_account()
    ctx.start_probe()
    candidate = None
    result = None
    try:
        candidate, evidence, details = H.make_manifest(
            fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, base['images'], history,
            rel.fingerprint(fixture.public_config), run_id=ident)
        fixture.github.main = candidate['sha']
        proc, job_path = start_worker(fixture, ident, candidate)
        reached, detail = wait_for_phase(fixture, proc, 'sync', timeout=90)
        killed = False
        if reached:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=10)
            killed = True
        else:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
        reboot_error = None
        journal_phase = (fixture.store.read().get('active') or {}).get('phase')
        recover_error = restore_error = reconcile_error = None
        if killed:
            try:
                ids = docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + fixture.project]).decode().split()
                to_restart = []
                for cid in ids:
                    service = docker(['inspect', '--format',
                                      '{{index .Config.Labels "com.docker.compose.service"}}', cid]).decode().strip()
                    if service == 'postgres':
                        continue
                    to_restart.append(cid)
                if to_restart:
                    subprocess.run(['docker', 'restart', *to_restart], stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, check=False, timeout=180)
            except Exception as error:
                reboot_error = safe_message(error)
            try:
                slots.recover_slots(fixture.store, fixture.rt)
            except Exception as error:
                recover_error = safe_message(error)
            try:
                slots.restore_current(fixture.store, fixture.rt)
            except Exception as error:
                restore_error = safe_message(error)
            try:
                agent.reconcile(fixture.store, fixture.rt, ident)
            except Exception as error:
                reconcile_error = safe_message(error)
        metrics = ctx.stop_probe()
        state = fixture.store.read()
        attempt = attempt_record(fixture, ident) or {}
        serving_old = serving_release(fixture, base)
        reconciled = bool((attempt.get('reconciled') or {}).get('time'))
        criteria = [
            criterion('killed_at_sync_phase', killed, detail if not reached else 'killed'),
            criterion('journal_at_kill', journal_phase == 'sync', 'phase=%s' % journal_phase),
            criterion('reboot_restarted', killed and reboot_error is None, reboot_error or 'not killed'),
            criterion('recover_ran', killed and recover_error is None, recover_error or 'not killed'),
            criterion('restore_current_ran', killed and restore_error is None, restore_error or 'not killed'),
            criterion('reconcile_ran', killed and reconcile_error is None and reconciled,
                      reconcile_error or ('reconciled=%s' % reconciled)),
            criterion('old_serving', serving_old and state.get('current', {}).get('sha') == base['sha'],
                      'current=%s serving=%s' % (state.get('current', {}).get('sha'), serving_old)),
            criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                      'written=%s missing=%s err=%s' % (
                          metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
        ]
        result = make_result(13, 'sync-phase crash + slot/proxy restart + recover/restore/reconcile',
                             criteria,
                             {'metrics': metrics, 'killed': killed, 'worker_detail': detail if not reached else '',
                              'reboot_error': reboot_error, 'recover_error': recover_error,
                              'restore_error': restore_error, 'reconcile_error': reconcile_error,
                              'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'reconciled')}},
                             reproduction='Run test 13 with --only 13.')
        return result
    finally:
        pass


def test_14(ctx):
    fixture = ctx.fixture
    fixture.create_resources()
    old_manifest = base_release(fixture, 'old')
    starter = base_release(fixture, 'new', baseline_tag='old')
    fixture.start_base(starter, require_lock=True)
    history = fixture.db_history()
    new_manifest, new_evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, old_manifest['images'], history,
        rel.fingerprint(fixture.public_config), run_id=114)
    fixture.store.save({
        'current': new_manifest, 'previous': old_manifest, 'attempts': {}, 'reports': [],
        'active': None, 'paused': False,
        'current_migrations_sha256': rel.digest(history),
        'current_evidence': new_evidence,
    })
    fixture.setup_account()
    ctx.start_probe()
    rollback_id = None
    error_message = None
    try:
        rollback_id = slots.rollback_slots(fixture.store, fixture.rt, fixture.github)
    except Exception as error:
        error_message = safe_message(error)
    metrics = ctx.stop_probe()
    state = fixture.store.read()
    attempt = None
    if rollback_id is not None:
        attempt = attempt_record(fixture, rollback_id) or {}
    active = {}
    try:
        active = fixture.rt.active_slots()
    except Exception:
        pass
    criteria = [
        criterion('rollback_completed', rollback_id is not None and error_message is None,
                  error_message or 'rollback returned no identity'),
        criterion('old_serving', serving_release(fixture, old_manifest)
                  and state.get('current', {}).get('sha') == old_manifest['sha']
                  and active == {'web': 'b', 'server': 'b', 'sync': 'b'},
                  'current=%s active=%s serving=%s' % (
                      state.get('current', {}).get('sha'), active, serving_release(fixture, old_manifest))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s longest=%s' % (metrics.get('http_failures'), metrics.get('longest_failure_ms'))),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                  'written=%s missing=%s err=%s' % (
                      metrics.get('sync_written'), metrics.get('sync_missing'), metrics.get('sync_error'))),
    ]
    return make_result(14, 'rollback-previous from new returns to old', criteria,
                       {'metrics': metrics, 'error': error_message, 'active_slots': active,
                        'attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback', 'phases')} if attempt else None,
                        'migration_evidence': details, 'current_sha': state.get('current', {}).get('sha')},
                       reproduction='Run test 14 with --only 14.')


class AttachmentChurn(threading.Thread):
    def __init__(self, fixture):
        super().__init__(daemon=True)
        self.fixture = fixture
        self.stop_event = threading.Event()
        self.uploads = 0
        self.deletes = 0
        self.failures = 0
        self.errors = []

    def run(self):
        while not self.stop_event.is_set():
            board = 'b-aux' + secrets.token_hex(5)
            token = self.fixture.account['access_token']
            api = self.fixture.api_base
            try:
                status, _ = http_json('POST', api + '/boards/%s/share' % board, {'name': 'churn'}, token=token)
                if status != 200:
                    self.failures += 1
                    continue
                content = secrets.token_bytes(4096)
                status, body = http_upload(api + '/boards/%s/files' % board, token, content)
                self.uploads += 1
                if status != 201:
                    self.failures += 1
                    continue
                request = urllib.request.Request(api + '/boards/%s/share' % board, method='DELETE',
                                                 headers={'authorization': 'Bearer ' + token})
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open(request, timeout=15) as response:
                    status = response.status
                self.deletes += 1
                if status not in (200, 204):
                    self.failures += 1
            except Exception as error:
                self.failures += 1
                if len(self.errors) < 5:
                    self.errors.append(safe_message(error))
            self.stop_event.wait(0.05)


def test_15(ctx):
    fixture = ctx.fixture
    base, history = setup_fixture(ctx, 'slots', 'old', paused=False, require_lock=True)
    ident = 115
    candidate, evidence, details = H.make_manifest(
        fixture, BUILD_SHAS['new'], {s: 'new' for s in SERVICES}, base['images'], history,
        rel.fingerprint(fixture.public_config), run_id=ident)
    fixture.github.main = candidate['sha']
    churn = AttachmentChurn(fixture)
    churn.start()
    try:
        slots.apply_slots(fixture.store, fixture.rt, ident, candidate)
    finally:
        churn.stop_event.set()
        churn.join(timeout=10)
    metrics = ctx.stop_probe()
    attempt = attempt_record(fixture, ident) or {}
    backup_dir = fixture.backup_dir / str(ident)
    backup_files = {name: (backup_dir / name).exists() and (backup_dir / name).stat().st_size > 0
                    for name in ('database.dump', 'files.tar.gz', 'metadata.json')}
    deleted = None
    metadata = None
    if backup_files.get('metadata.json'):
        try:
            metadata = json.loads((backup_dir / 'metadata.json').read_text())
            deleted = metadata.get('deleted_during_backup')
        except Exception:
            metadata = None
    backup_success = all(backup_files.values()) and attempt.get('failure', {}).get('phase') != 'backup'
    criteria = [
        criterion('outcome_success', attempt.get('outcome') == 'success',
                  'outcome=%s failure=%s' % (attempt.get('outcome'), attempt.get('failure'))),
        criterion('http_failures_zero', metrics.get('http_failures') == 0,
                  'http failures=%s' % metrics.get('http_failures')),
        criterion('lossless', metrics.get('sync_missing') == 0 and metrics.get('sync_error') is None,
                  'missing=%s err=%s' % (metrics.get('sync_missing'), metrics.get('sync_error'))),
        criterion('attachment_requests_ok', churn.failures == 0 and (churn.uploads + churn.deletes) > 0,
                  'uploads=%s deletes=%s failures=%s errors=%s' % (
                      churn.uploads, churn.deletes, churn.failures, churn.errors[:2])),
        criterion('backup_succeeded', backup_success,
                  'files=%s failed_phase=%s' % (backup_files, attempt.get('failure', {}).get('phase'))),
    ]
    return make_result(15, 'attachment upload/delete churn during old->new rotation', criteria,
                       {'metrics': metrics, 'churn': {'uploads': churn.uploads, 'deletes': churn.deletes,
                                                      'failures': churn.failures, 'errors': churn.errors},
                        'backup_files': backup_files,
                        'deleted_during_backup': deleted,
                        'deploy_attempt': {k: attempt.get(k) for k in ('outcome', 'failure', 'rollback')}},
                       reproduction='Run test 15 with --only 15.')


TEST_FUNCTIONS = {
    1: test_01, 2: test_02, 3: test_03, 4: test_04, 5: test_05, 6: test_06, 7: test_07,
    8: test_08, 9: test_09, 10: test_10, 11: test_11, 12: test_12, 13: test_13,
    14: test_14, 15: test_15,
}
TEST_NAMES = {
    1: 'legacy main -> old via agent.apply',
    2: 'adopt-slots refused on main',
    3: 'adopt-slots from old',
    4: 'adopt-slots smoke failure restores legacy',
    5: 'old -> new full rotation',
    6: 'web-only rotation',
    7: 'broken server candidate',
    8: 'post-switch smoke failure',
    9: 'server online V15',
    10: 'server online V15 with locked boards',
    11: 'server offline V15',
    12: 'SIGKILL at phases then recover',
    13: 'sync crash + reboot simulation',
    14: 'rollback-previous from new',
    15: 'attachment churn during rotation',
}


def run_test(test_id, round_index, work_root, probe_root, catalog, lab):
    label = 'r%dt%02d' % (round_index, test_id)
    layout = 'legacy_runtime' if test_id == 1 else ('legacy_adopt' if test_id in (2, 3, 4) else 'slots')
    fixture = Fixture(label, layout, work_root, catalog, lab)
    ctx = TestContext(fixture, work_root, probe_root, round_index)
    started = time.time()
    result = None
    metrics = None
    try:
        output = TEST_FUNCTIONS[test_id](ctx)
        if isinstance(output, tuple):
            result, aggregate = output
            result.setdefault('detail', {})['aggregate_metrics'] = aggregate
        else:
            result = output
        metrics = ctx.metrics if ctx.metrics is not None else (fixture.metrics if fixture.metrics is not None else empty_metrics())
    except Exception as error:
        try:
            metrics = ctx.stop_probe()
        except Exception:
            metrics = fixture.metrics or empty_metrics()
        criteria = [criterion('test_completed', False, safe_message(error))]
        result = make_result(test_id, TEST_NAMES[test_id], criteria,
                             {'trace': traceback.format_exc()[-1500:]},
                             reproduction='Run test %d with --only %d.' % (test_id, test_id))
    finally:
        try:
            if fixture.probe is not None and fixture.probe_raw is None:
                fixture.stop_probe()
            if metrics is None:
                metrics = fixture.metrics or empty_metrics()
        except Exception:
            metrics = metrics or empty_metrics()
        cleanup = fixture.cleanup()
    result['metrics'] = metrics
    result['smoke_calls'] = fixture.rt.smoke_calls
    result['cleanup'] = cleanup
    result['duration_ms'] = int((time.time() - started) * 1000)
    result.setdefault('detail', {})['probe'] = {
        'http_error': metrics.get('http_error'), 'sync_error': metrics.get('sync_error'),
        'per_url': metrics.get('per_url'), 'sync_gaps_ms': metrics.get('sync_gaps_ms'),
    }
    return result


def round_entry(round_index, tests, work_root, probe_root, catalog, lab, only):
    started = time.time()
    results = []
    for test_id in sorted(only or TEST_FUNCTIONS.keys()):
        sys.stderr.write('round %d test %d starting\n' % (round_index, test_id))
        sys.stderr.flush()
        results.append(run_test(test_id, round_index, work_root, probe_root, catalog, lab))
        sys.stderr.write('round %d test %d -> %s\n' % (
            round_index, test_id, results[-1]['status']))
        sys.stderr.flush()
    return {'round': round_index, 'started_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
            'duration_ms': int((time.time() - started) * 1000), 'tests': results}


def resources_with_prefix(prefix):
    containers = docker(['ps', '-a', '--format', '{{.Names}}']).decode().split()
    volumes = docker(['volume', 'ls', '--format', '{{.Name}}']).decode().split()
    networks = docker(['network', 'ls', '--format', '{{.Name}}']).decode().split()
    return {
        'containers': [name for name in containers if name.startswith(prefix)],
        'volumes': [name for name in volumes if name.startswith(prefix)],
        'networks': [name for name in networks if name.startswith(prefix)],
    }


def volume_created_at(name):
    try:
        inspected = json.loads(docker(['volume', 'inspect', name]).decode())
        return inspected[0].get('CreatedAt')
    except Exception:
        return None


def removed_our_leftovers(prefix):
    removed = {'containers': [], 'volumes': [], 'networks': []}
    current = resources_with_prefix(prefix)
    for name in current['containers']:
        subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        removed['containers'].append(name)
    for name in current['volumes']:
        subprocess.run(['docker', 'volume', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        removed['volumes'].append(name)
    for name in current['networks']:
        subprocess.run(['docker', 'network', 'rm', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        removed['networks'].append(name)
    return removed


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--images', default='zd-n8')
    parser.add_argument('--output')
    parser.add_argument('--rounds', type=int, default=2)
    parser.add_argument('--only', default='')
    parser.add_argument('--worker')
    args = parser.parse_args(argv)
    if args.worker:
        return run_worker(args.worker)
    if not args.output:
        parser.error('--output is required')
    prefix = args.images
    only = [int(value) for value in args.only.split(',') if value.strip()] if args.only else None
    images_before = subprocess.run(['docker', 'image', 'inspect', '--format', '{{.Id}}', *REQUIRED_IMAGES],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if images_before.returncode != 0:
        raise SystemExit('required images missing: ' + images_before.stderr.strip()[:300])
    moss_before = {
        'moss_pgdata': volume_created_at('moss_pgdata'),
        'moss_filedata': volume_created_at('moss_filedata'),
    }
    work_root, probe_root = make_work_root(prefix)
    catalog = ImageCatalog(prefix)
    lab = MigrationLab(catalog, work_root)
    output = {
        'images': prefix,
        'started_at': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'replaced': {
            'github': 'FakeGitHub: main_sha, deployment record, evidence verify; no network',
            'image_pull_signature': 'local image tag mapping, no pull or attestation',
            'smoke': 'deploy/rehearsal/slots/smoke.mjs over the real proxy with real account/clients',
        },
        'thresholds': {'http_failures': 0, 'sync_gap_ms': 10000, 'sync_missing': 0},
        'rounds': [],
        'moss_volumes': {'before': moss_before},
    }
    rounds_results = []
    try:
        for round_index in range(1, args.rounds + 1):
            rounds_results.append(round_entry(round_index, None, work_root, probe_root,
                                              catalog, lab, only))
            output['rounds'] = rounds_results
            Path(args.output).write_text(json.dumps(output, indent=2, ensure_ascii=False) + '\n')
            Path(args.output).chmod(0o600)
    finally:
        lab.stop()
        removed = removed_our_leftovers(prefix)
        moss_after = {
            'moss_pgdata': volume_created_at('moss_pgdata'),
            'moss_filedata': volume_created_at('moss_filedata'),
        }
        leftovers = resources_with_prefix(prefix)
        output['finished_at'] = time.strftime('%Y-%m-%dT%H:%M:%S%z')
        output['leftovers'] = leftovers
        output['leftovers_removed'] = removed
        output['moss_volumes'] = {'before': moss_before, 'after': moss_after,
                                  'unchanged': moss_before == moss_after}
        output['rounds'] = rounds_results
        Path(args.output).write_text(json.dumps(output, indent=2, ensure_ascii=False) + '\n')
        Path(args.output).chmod(0o600)
        shutil.rmtree(work_root, ignore_errors=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
