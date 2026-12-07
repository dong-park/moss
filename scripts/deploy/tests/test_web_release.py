"""Web-only fast path (moss/120): path decision, web-only contract, web-only host replacement with
attestation/label checks, automatic previous-web restore, and per-service release SHAs afterwards.
The real agent.apply / Runtime.prepare_web / control.rollback run; Docker, GitHub and smoke are stubbed."""
import copy
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent
import publish
import release
import runtime
from release import Rejected

control_spec = importlib.util.spec_from_file_location('control_web', Path(__file__).resolve().parents[1] / 'control.py')
control = importlib.util.module_from_spec(control_spec); control_spec.loader.exec_module(control)

ROOT = Path(__file__).resolve().parents[3]
PUBLIC = {'api_url': 'https://moss.test', 'sync_url': 'wss://sync.test', 'google_client_id': 'id', 'terms_version': 'v1'}
CFG = release.fingerprint(PUBLIC)
FULL_SHA, WEB_SHA, WEB2_SHA = '1' * 40, '2' * 40, '3' * 40


def images(web, server='a', sync='a'):
    tags = {'web': web, 'server': server, 'sync': sync}
    return {s: f'ghcr.io/dong-park/moss-deploy-{s}@sha256:' + tags[s] * 64 for s in release.SERVICES}


FULL = {'version': 1, 'repository': release.REPOSITORY, 'environment': 'production', 'sha': FULL_SHA,
        'platform': 'linux/amd64', 'runtime_contract': 1, 'config_sha256': CFG, 'run_id': 1, 'run_attempt': 1,
        'images': images('a'), 'baseline': images('9', '9', '9'), 'evidence_sha256': '0' * 64}


def web_release(sha=WEB_SHA, base=FULL, web='b'):
    return {'version': 1, 'repository': release.REPOSITORY, 'environment': 'production', 'sha': sha,
            'platform': 'linux/amd64', 'runtime_contract': 1, 'config_sha256': CFG, 'run_id': 2, 'run_attempt': 1,
            'images': dict(base['images'], web=images(web)['web']), 'baseline': dict(base['images']), 'kind': 'web',
            'baseline_sha': base['sha'], 'service_shas': dict(release.service_shas(base), web=sha)}


def compare(paths, base=FULL_SHA, status='ahead'):
    return {'status': status, 'merge_base_commit': {'sha': base}, 'files': [{'filename': p} for p in paths]}


class PathDecisionTest(unittest.TestCase):
    """Condition: server, sync, migration and deployment-script changes always take the full path."""
    WEB = ['web/src/app/page.tsx']

    def test_web_only_and_docs_take_the_fast_path(self):
        self.assertEqual(release.classify(self.WEB), 'web')
        self.assertEqual(release.classify(self.WEB + ['docs/x.md', 'README.md', 'spec/a.md', 'web/Dockerfile']), 'web')

    def test_anything_reaching_server_sync_db_or_deploy_takes_the_full_path(self):
        for other in ['server/src/main/kotlin/com/moss/server/App.kt',
                      'server/src/main/resources/db/migration/V12__add.sql', 'sync/src/index.ts',
                      'shared/doc-model/src/index.ts', 'scripts/deploy/agent.py', 'scripts/deploy/runtime.py',
                      'deploy/compose.runtime.yml', 'deploy/systemd/moss-deploy.timer', '.github/workflows/release.yml',
                      'docker-compose.prod.yml', 'mcp/src/index.ts', 'package.json', 'scripts/backup.sh', 'webx/a.ts']:
            with self.subTest(other=other):
                self.assertEqual(release.classify(self.WEB + [other]), 'full')

    def test_no_web_change_is_full(self):
        self.assertEqual(release.classify([]), 'full')
        self.assertEqual(release.classify(['docs/a.md']), 'full')

    def test_rename_out_of_server_is_full(self):
        paths = release.compare_paths({'status': 'ahead', 'merge_base_commit': {'sha': FULL_SHA},
            'files': [{'filename': 'web/x.ts', 'previous_filename': 'server/x.ts'}]}, FULL_SHA)
        self.assertEqual(release.classify(paths), 'full')

    def test_compare_must_prove_ancestry_and_a_complete_list(self):
        release.require_web_change(compare(self.WEB), FULL_SHA)
        for bad in (compare(self.WEB, status='diverged'), compare(self.WEB, status='behind'),
                    compare(self.WEB, base='f' * 40), compare(['web/a'] * release.COMPARE_FILE_LIMIT),
                    {'status': 'ahead', 'merge_base_commit': {'sha': FULL_SHA}}, None):
            with self.subTest(bad=str(bad)[:60]):
                with self.assertRaises(Rejected): release.require_web_change(bad, FULL_SHA)

    def test_ci_decision_falls_back_to_full_on_any_doubt(self):
        ok = lambda base, head: compare(self.WEB, base)
        self.assertEqual(publish.decide(WEB_SHA, lambda: FULL, ok)[0], 'web')
        self.assertEqual(publish.decide(WEB_SHA, lambda: FULL, lambda b, h: compare(self.WEB + ['sync/a.ts'], b))[0], 'full')
        bootstrap = {'images': FULL['images'], 'sha': None, 'bootstrap': True, 'config_sha256': CFG}
        self.assertEqual(publish.decide(WEB_SHA, lambda: bootstrap, ok)[0], 'full')
        self.assertEqual(publish.decide(WEB_SHA, lambda: None, ok)[0], 'full')
        def offline(): raise OSError('github down')
        self.assertEqual(publish.decide(WEB_SHA, offline, ok)[0], 'full')


class WebContractTest(unittest.TestCase):
    def test_valid_web_release(self):
        release.validate(web_release())
        self.assertTrue(release.is_web(web_release()))
        self.assertEqual(release.service_shas(web_release()), {'web': WEB_SHA, 'server': FULL_SHA, 'sync': FULL_SHA})

    def test_web_release_cannot_change_server_or_sync_or_claim_evidence(self):
        def mutate(change):
            m = web_release(); change(m); return m
        bad = [mutate(lambda m: m['images'].update(server=images('b', 'b')['server'])),
               mutate(lambda m: m['images'].update(sync=images('b', 'a', 'b')['sync'])),
               mutate(lambda m: m['images'].update(web=m['baseline']['web'])),
               mutate(lambda m: m['service_shas'].update(web='f' * 40)),
               mutate(lambda m: m['service_shas'].update(server='bad')),
               mutate(lambda m: m.update(kind='full')),
               mutate(lambda m: m.update(evidence_sha256='0' * 64)),
               mutate(lambda m: m.update(baseline_sha=m['sha'])),
               mutate(lambda m: m.pop('service_shas'))]
        for m in bad:
            with self.subTest(m=json.dumps(m)[-80:]):
                with self.assertRaises(Rejected): release.validate(m)

    def test_web_run_needs_every_web_gate_and_full_run_still_needs_every_full_gate(self):
        m = web_release()
        run = dict(id=2, run_attempt=1, event='push', head_sha=m['sha'], head_branch='main',
                   path='.github/workflows/release.yml', repository={'full_name': m['repository']})
        jobs = [dict(name=n, conclusion='success', status='completed') for n in release.WEB_GATES]
        release.verify_run(m, run, jobs)
        for gate in release.WEB_GATES:
            broken = [j for j in jobs if j['name'] != gate]
            with self.assertRaises(Rejected): release.verify_run(m, run, broken)
        full_run = dict(run, id=1, head_sha=FULL_SHA)
        with self.assertRaises(Rejected): release.verify_run(FULL, full_run, jobs)

    def test_release_workflow_web_jobs_are_exactly_the_web_gates(self):
        text = (ROOT / '.github/workflows/release.yml').read_text()
        jobs = dict(re.findall(r'^  ([a-z-]+):\n((?:    .*\n|\n)*)', text, re.M))
        self.assertIn("name: web-test (${{ matrix.shard }})", jobs['web-test'])
        self.assertIn('shard: [1, 2, 3, 4]', jobs['web-test'])
        names = {'changes', 'web-static', 'web-build'} | {f'web-test ({n})' for n in range(1, release.WEB_SHARDS + 1)}
        self.assertEqual(names, set(release.WEB_GATES))
        for job in ('web-test', 'web-static', 'web-build', 'web-request'):
            self.assertIn("if: needs.changes.outputs.path == 'web'", jobs[job], job)
        # Full-path roots run on every non-web decision, including a failed decision job.
        for job in ('ci', 'audit', 'contract'):
            self.assertIn("if: ${{ !cancelled() && needs.changes.outputs.path != 'web' }}", jobs[job], job)
        self.assertIn('needs: [changes, web-test, web-static, web-build]', jobs['web-request'])
        self.assertIn('publish.py request-web', jobs['web-request'])
        # Every web check of ci.yml web-checks still runs on the fast path (tests sharded, build in Docker).
        static = jobs['web-static']
        for step in ('npx tsc --noEmit', 'bun run lint', 'bun run check:i18n', 'scripts/deploy/audit.py'):
            self.assertIn(step, static)
        self.assertIn('npx vitest run --shard=${{ matrix.shard }}/4', jobs['web-test'])

    def test_web_build_proves_privacy_and_attests_like_the_full_build(self):
        text = (ROOT / '.github/workflows/release.yml').read_text()
        build = text.split('\n  web-build:\n', 1)[1].split('\n  web-request:\n', 1)[0]
        order = [build.index(n) for n in ('publish.py registry', 'docker/login-action@', 'docker/build-push-action@',
                                          'actions/attest@')]
        self.assertEqual(order, sorted(order))
        self.assertEqual(build.count('publish.py registry'), 2)
        self.assertGreater(build.rindex('publish.py registry'), build.index('actions/attest@'))
        self.assertIn('org.opencontainers.image.revision=${{ github.sha }}', build)
        self.assertIn('subject-name: ghcr.io/dong-park/moss-deploy-web\n', build)
        self.assertNotIn('continue-on-error', build)

    def test_request_web_manifest_reuses_baseline_digests(self):
        m = publish.web_manifest(images('b')['web'], dict(FULL), PUBLIC, WEB_SHA, 2, 1)
        self.assertEqual(m, web_release())
        later = publish.web_manifest(images('c')['web'], m, PUBLIC, WEB2_SHA, 3, 1)
        self.assertEqual(later['service_shas'], {'web': WEB2_SHA, 'server': FULL_SHA, 'sync': FULL_SHA})
        bootstrap = {'images': FULL['images'], 'sha': None, 'bootstrap': True, 'config_sha256': CFG}
        with self.assertRaises(Rejected): publish.web_manifest(images('b')['web'], bootstrap, PUBLIC, WEB_SHA, 2, 1)


def docker(world):
    def run(argv, **kwargs):
        world['commands'].append(argv)
        if argv[:3] == ['docker', 'image', 'inspect'] and '{{.Id}}' in argv[-1]: return ('id-' + argv[3]).encode()
        if argv[:3] == ['docker', 'pull', '--platform']: world['pulled'].append(argv[-1]); return b''
        if argv[:3] == ['docker', 'image', 'inspect'] and 'Labels' in argv[-1]:
            labels = world['labels'].get(argv[3], {'org.opencontainers.image.revision': world['main'],
                                                   'org.opencontainers.image.source': 'https://github.com/dong-park/moss'})
            return ('"amd64"\n"linux"\n' + json.dumps(labels)).encode()
        if argv[:3] == ['docker', 'image', 'inspect']: return b'linux/amd64'
        raise AssertionError(argv)
    return run


class Host(runtime.Runtime):
    """Real Runtime.prepare_web/start_web; Docker, GitHub and smoke edges recorded/stubbed."""
    def __init__(self, world, config):
        super().__init__(config, None); self.world = world
        class GH:
            def verify_web(self, m):
                world['events'].append('verify_web')
                release.require_web_change(world['compare'], m['baseline_sha'])
            def attest(self, subject, sha):
                world['events'].append(('attest', subject, sha))
                if world.get('attest_fails'): raise Rejected('attestation verification failed')
        self.github = GH()
    def smoke_credentials(self): return {}
    def verify_public_environment(self, rendered): pass
    def topology(self): return 'approved'
    def inspect(self, service): return {'image': 'id-' + self.world['running'][service], 'state': {'Running': True}}
    def main_sha(self): return self.world['main']
    def compose(self, *args, release=None, timeout=None):
        if args[0] == 'up':
            service = args[-1]; self.world['events'].append(('up', service, release['sha']))
            self.world['running'][service] = release['images'][service]
        return b'{}'
    def stop(self): self.world['events'].append('stop')
    def halt(self): self.world['events'].append('halt')
    def backup(self, ident): self.world['events'].append('backup')
    def start_server(self, m): self.world['events'].append('start_server')
    def start_clients(self, m): self.world['events'].append('start_clients')
    def smoke(self, m):
        self.world['events'].append(('smoke', m['sha']))
        failures = self.world['smoke_failures']
        if failures.get(m['sha'], 0) > 0:
            failures[m['sha']] -= 1; raise RuntimeError('smoke failed')


class WebHostTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.store = agent.Store(self.tmp.name)
        self.world = {'running': dict(FULL['images']), 'main': WEB_SHA, 'events': [], 'commands': [], 'pulled': [],
                      'labels': {}, 'smoke_failures': {}, 'compare': compare(['web/src/app/page.tsx'])}
        self.store.save({'current': FULL, 'previous': None, 'attempts': {}, 'reports': [], 'active': None,
                         'paused': False, 'current_migrations_sha256': 'e' * 64, 'current_evidence': {'kept': True}})
        self.config = {'docker_config': self.tmp.name, 'public_config': PUBLIC, 'topology': 'approved',
                       'state_dir': self.tmp.name, 'minimum_free_bytes': 0}
        for patcher in (patch.object(runtime, 'command', side_effect=docker(self.world)),
                        patch.object(runtime.shutil, 'disk_usage', return_value=types.SimpleNamespace(free=10 ** 12))):
            patcher.start(); self.addCleanup(patcher.stop)
        self.m = web_release()

    def host(self): return Host(self.world, self.config)
    def apply(self, ident=201, m=None): agent.apply(self.store, self.host(), ident, m or self.m)
    def attempt(self, ident=201): return self.store.read()['attempts'][str(ident)]
    def ups(self): return [e for e in self.world['events'] if isinstance(e, tuple) and e[0] == 'up']
    WRITER_EVENTS = {'stop', 'halt', 'backup', 'start_server', 'start_clients'}

    def test_success_replaces_only_web(self):
        self.apply()
        self.assertEqual(self.attempt()['outcome'], 'success')
        self.assertEqual(self.ups(), [('up', 'web', WEB_SHA)])
        self.assertFalse(self.WRITER_EVENTS & set(e for e in self.world['events'] if isinstance(e, str)))
        self.assertEqual(self.world['running'], self.m['images'])
        self.assertEqual(self.world['pulled'], [self.m['images']['web']])   # server/sync are not pulled again
        state = self.store.read()
        self.assertEqual((state['current'], state['previous']), (self.m, FULL))
        # Server/sync proof and DB history belong to the unchanged server: kept as they were.
        self.assertEqual(state['current_migrations_sha256'], 'e' * 64)
        self.assertEqual(state['current_evidence'], {'kept': True})
        phases = self.attempt()['phases']
        self.assertEqual(sorted(phases, key=phases.get), ['prepare', 'web', 'smoke'])
        self.assertEqual(self.store.read()['reports'][-1]['state'], 'success')

    def test_web_compose_call_names_only_web_without_dependencies(self):
        rt = runtime.Runtime({'docker_config': self.tmp.name, 'install_dir': self.tmp.name, 'project': 'moss',
                              'app_env': self.tmp.name + '/app.env'}, None)
        captured = []
        def capture(*args, release=None, timeout=None): captured.append(args)
        rt.compose = capture; rt.start_web(self.m)
        self.assertEqual(captured[0][-1], 'web')
        self.assertIn('--no-deps', captured[0]); self.assertNotIn('server', captured[0]); self.assertNotIn('sync', captured[0])

    def test_signature_and_source_labels_are_checked_before_replacement(self):
        self.apply()
        attests = [e for e in self.world['events'] if isinstance(e, tuple) and e[0] == 'attest']
        self.assertEqual(attests, [('attest', 'oci://' + self.m['images']['web'], WEB_SHA)])
        self.assertLess(self.world['events'].index(attests[0]), self.world['events'].index(('up', 'web', WEB_SHA)))
        label_reads = [c for c in self.world['commands'] if 'Labels' in c[-1]]
        self.assertEqual([c[3] for c in label_reads], [self.m['images']['web']])

    def test_failed_attestation_or_wrong_label_never_replaces_web(self):
        for case in ('attest', 'revision', 'source'):
            with self.subTest(case=case):
                self.setUp()
                if case == 'attest': self.world['attest_fails'] = True
                else:
                    labels = {'org.opencontainers.image.revision': WEB_SHA, 'org.opencontainers.image.source': 'https://github.com/dong-park/moss'}
                    labels['org.opencontainers.image.' + case] = 'f' * 40 if case == 'revision' else 'https://github.com/evil/moss'
                    self.world['labels'][self.m['images']['web']] = labels
                self.apply()
                self.assertEqual((self.attempt()['outcome'], self.attempt()['failure']['phase']), ('failure', 'prepare'))
                self.assertEqual(self.ups(), [])
                self.assertEqual(self.store.read()['current'], FULL)

    def test_host_rejects_a_change_outside_web_even_if_ci_said_web(self):
        self.world['compare'] = compare(['web/a.ts', 'server/src/main/resources/db/migration/V9__x.sql'])
        self.apply()
        self.assertEqual(self.attempt()['failure']['reason'], 'not a web-only change')
        self.assertEqual(self.ups(), []); self.assertEqual(self.world['pulled'], [])

    def test_baseline_must_be_the_recorded_current_release(self):
        other = dict(FULL, sha='4' * 40)
        state = self.store.read(); state['current'] = other; self.store.save(state)
        self.apply()
        self.assertEqual(self.attempt()['outcome'], 'failure'); self.assertEqual(self.ups(), [])

    def test_smoke_failure_restores_previous_web_and_keeps_service(self):
        self.world['smoke_failures'] = {WEB_SHA: 1}
        self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(attempt['running'], agent.serving(FULL))
        self.assertEqual(self.ups(), [('up', 'web', WEB_SHA), ('up', 'web', FULL_SHA)])
        self.assertEqual(self.world['running'], FULL['images'])   # previous web image is back
        self.assertIn(('smoke', FULL_SHA), self.world['events'][self.world['events'].index(('up', 'web', FULL_SHA)):])
        self.assertFalse(self.WRITER_EVENTS & set(e for e in self.world['events'] if isinstance(e, str)))
        state = self.store.read()
        self.assertEqual(state['current'], FULL); self.assertFalse(state.get('paused'))
        self.assertEqual(release.describe(state['reports'][-1]), f'running {FULL_SHA}; rollback=succeeded')

    def test_failed_restore_pauses_without_stopping_server_or_sync(self):
        self.world['smoke_failures'] = {WEB_SHA: 1}
        original = Host.smoke
        def smoke(host, m):
            if m['sha'] == FULL_SHA and ('up', 'web', FULL_SHA) in host.world['events']: raise RuntimeError('restore failed')
            return original(host, m)
        with patch.object(Host, 'smoke', smoke): self.apply()
        attempt = self.attempt()
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('error', 'failed'))
        self.assertTrue(self.store.read()['paused'])
        self.assertFalse(self.WRITER_EVENTS & set(e for e in self.world['events'] if isinstance(e, str)))

    def test_crash_during_web_replacement_never_halts_server_or_sync(self):
        state = self.store.read()
        state['active'] = {'id': 201, 'phase': 'web', 'kind': 'web', 'manifest': self.m, 'requested': WEB_SHA, 'phases': {}}
        self.store.save(state)
        host = self.host(); agent.recover(self.store, host)
        self.assertNotIn('halt', self.world['events']); self.assertNotIn('stop', self.world['events'])
        self.assertEqual(self.attempt()['outcome'], 'error'); self.assertTrue(self.store.read()['paused'])

    def test_crash_in_web_prepare_is_a_plain_failure(self):
        state = self.store.read()
        state['active'] = {'id': 201, 'phase': 'prepare', 'kind': 'web', 'manifest': self.m, 'requested': WEB_SHA, 'phases': {}}
        self.store.save(state)
        agent.recover(self.store, self.host())
        self.assertEqual(self.attempt()['outcome'], 'failure'); self.assertFalse(self.store.read().get('paused'))

    def test_stale_main_changes_nothing(self):
        self.world['labels'][self.m['images']['web']] = {'org.opencontainers.image.revision': WEB_SHA,
                                                         'org.opencontainers.image.source': 'https://github.com/dong-park/moss'}
        self.world['main'] = WEB2_SHA; self.apply()
        self.assertEqual(self.attempt()['outcome'], 'inactive'); self.assertEqual(self.ups(), [])

    def test_consecutive_web_releases_chain_service_shas(self):
        self.apply()
        m2 = web_release(WEB2_SHA, self.m, 'c')
        self.world['main'] = WEB2_SHA; self.world['compare'] = compare(['web/b.ts'], WEB_SHA)
        self.apply(202, m2)
        self.assertEqual(self.attempt(202)['outcome'], 'success')
        self.assertEqual(release.service_shas(self.store.read()['current']), {'web': WEB2_SHA, 'server': FULL_SHA, 'sync': FULL_SHA})

    def test_operator_rollback_of_a_web_release_restores_only_web(self):
        self.apply()
        class GH:
            def repo(self, path, body=None): return {'id': 301}
        control.rollback(self.store, self.host(), GH())
        self.assertEqual(self.ups()[-1], ('up', 'web', FULL_SHA))
        self.assertFalse(self.WRITER_EVENTS & set(e for e in self.world['events'] if isinstance(e, str)))
        state = self.store.read()
        self.assertEqual((state['current'], state['previous'], state['paused']), (FULL, None, True))


class PerServiceReleaseShaTest(unittest.TestCase):
    """After a web release, server/sync keep their own build SHA: later restarts and the next full
    release's writer stop must use it (the healthchecks and the sync drain marker require it)."""
    def runtime(self, directory):
        return runtime.Runtime({'docker_config': directory, 'install_dir': directory, 'project': 'moss',
                                'app_env': directory + '/app.env'}, None)

    def test_compose_env_carries_each_service_sha(self):
        with tempfile.TemporaryDirectory() as directory:
            seen = []
            def fake(argv, **kwargs):
                env_file = argv[argv.index('--env-file', argv.index('--env-file') + 1) + 1]
                seen.append(Path(env_file).read_text()); return b''
            with patch.object(runtime, 'command', side_effect=fake):
                self.runtime(directory).compose('config', release=web_release())
                self.runtime(directory).compose('config', release=FULL)
        self.assertIn(f'WEB_RELEASE_SHA={WEB_SHA}\nSERVER_RELEASE_SHA={FULL_SHA}\nSYNC_RELEASE_SHA={FULL_SHA}\n', seen[0])
        self.assertIn(f'WEB_RELEASE_SHA={FULL_SHA}\nSERVER_RELEASE_SHA={FULL_SHA}\nSYNC_RELEASE_SHA={FULL_SHA}\n', seen[1])
        self.assertNotRegex(seen[0], r'(?m)^RELEASE_SHA=')

    def test_runtime_compose_file_maps_each_service_sha(self):
        text = (ROOT / 'deploy/compose.runtime.yml').read_text()
        blocks = dict(re.findall(r'^  ([a-z]+):\n((?:    .*\n)*)', text, re.M))
        for service in release.SERVICES:
            self.assertEqual(re.findall(r'RELEASE_SHA: (\S+)', blocks[service]),
                             ['${' + service.upper() + '_RELEASE_SHA:?required}'])
        self.assertNotIn('${RELEASE_SHA', text)

    def test_full_release_stop_after_web_release_expects_the_sync_build_sha(self):
        with tempfile.TemporaryDirectory() as directory:
            rt = self.runtime(directory); rt.current = web_release()
            def fake(argv, **kwargs):
                if argv[:2] == ['docker', 'logs']:
                    return (json.dumps({'event': 'moss_sync_shutdown_complete', 'sha': FULL_SHA}) + '\n').encode()
                return b''
            stopped = {'Running': False, 'ExitCode': 0, 'OOMKilled': False}
            with patch.object(runtime, 'command', side_effect=fake), \
                 patch.object(rt, 'inspect', side_effect=[{'state': {'Running': True}}, {'state': stopped}] * 3), \
                 patch.object(rt, 'container', return_value='c'):
                rt.stop()   # sync reports its own build SHA (FULL_SHA), not the web release SHA

    def test_rehearsal_input_names_baseline_service_shas(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict('os.environ', {
                'GITHUB_SHA': '5' * 40, 'API_URL': PUBLIC['api_url'], 'SYNC_URL': PUBLIC['sync_url'],
                'GOOGLE_CLIENT_ID': PUBLIC['google_client_id'], 'TERMS_VERSION': PUBLIC['terms_version']}):
            cwd = Path.cwd()
            try:
                import os; os.chdir(directory)
                for service in release.SERVICES:
                    Path(f'images/{service}').mkdir(parents=True)
                    Path(f'images/{service}/image.json').write_text(json.dumps({'service': service, 'image': images('d', 'd', 'd')[service]}))
                with patch.object(publish, 'baseline', return_value=web_release()):
                    publish.inputs()
                value = json.loads(Path('rehearsal-input.json').read_text())
            finally: os.chdir(cwd)
        self.assertEqual(value['baseline_sha'], WEB_SHA)
        self.assertEqual(value['baseline_service_shas'], {'web': WEB_SHA, 'server': FULL_SHA, 'sync': FULL_SHA})

    def test_attestation_uses_each_image_build_sha(self):
        gh = runtime.GitHub({'state_dir': '/tmp', 'docker_config': '/tmp', 'install_dir': '/opt/x', 'auth_mode': 'token'})
        gh.credentials = lambda: 'token'
        with patch.object(runtime, 'command') as run:
            gh.attest('oci://x', FULL_SHA)
        argv = run.call_args[0][0]
        self.assertEqual(argv[argv.index('--signer-digest') + 1], FULL_SHA)
        self.assertEqual(argv[argv.index('--source-digest') + 1], FULL_SHA)
        with self.assertRaises(Rejected): gh.attest('oci://x', None)


class PollCostTest(unittest.TestCase):
    def test_known_terminal_ids_cost_no_status_request(self):
        gh = runtime.GitHub({})
        calls = []
        def repo(path, body=None):
            calls.append(path)
            if path.startswith('/deployments?'):
                return [{'id': 3, 'environment': 'production', 'task': 'deploy'},
                        {'id': 2, 'environment': 'production', 'task': 'deploy'}]
            return []
        gh.repo = repo
        self.assertEqual(gh.latest(known={'3': {}})['id'], 2)
        self.assertEqual([c for c in calls if 'statuses' in c], ['/deployments/2/statuses?per_page=1'])

    def test_timer_notices_within_ten_seconds(self):
        text = (ROOT / 'deploy/systemd/moss-deploy.timer').read_text()
        values = dict(re.findall(r'^(\w+)=(\S+)$', text, re.M))
        seconds = lambda v: int(v[:-1]) * (60 if v.endswith('min') else 1)
        self.assertLessEqual(seconds(values['OnUnitInactiveSec']) + seconds(values['RandomizedDelaySec'])
                             + seconds(values['AccuracySec']), 10)


if __name__ == '__main__': unittest.main()
