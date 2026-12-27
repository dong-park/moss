"""Shared fixtures for the N8 real-image slot rehearsal."""
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
DEPLOY = ROOT / 'scripts/deploy'
sys.path.insert(0, str(DEPLOY))

import agent  # noqa: E402
import migrations  # noqa: E402
import proxy  # noqa: E402
import release as rel  # noqa: E402
import runtime as rtmod  # noqa: E402
import slots  # noqa: E402

SERVICES = rel.SERVICES
BUILD_SHAS = {
    'main': '0' * 40,
    'old': 'a' * 40,
    'new': 'b' * 40,
    'online': 'c' * 40,
    'offline': 'd' * 40,
    'broken': 'b' * 40,
}
PUBLIC_CONFIG = {
    'api_url': 'https://zd-n8.invalid',
    'sync_url': 'wss://zd-n8.invalid',
    'google_client_id': 'zd-n8-client',
    'terms_version': 'v1',
}
CHECK_KEYS = ('normal_auth', 'two_clients', 'graceful_persistence', 'reconnect', 'offline_edits',
              'backup_restore', 'previous_new_previous', 'old_client', 'failed_rollout', 'migration_failure')
RESERVED_PORTS = {3001, 8080, 1234}


def _validate_with_service_shas(m):
    if isinstance(m, dict) and 'service_shas' in m and m.get('kind') != 'web':
        copy = {k: v for k, v in m.items() if k != 'service_shas'}
        _ORIGINAL_VALIDATE(copy)
        shas = m['service_shas']
        rel.require(isinstance(shas, dict) and set(shas) == set(SERVICES)
                    and all(isinstance(v, str) and rel._SHA.fullmatch(v) for v in shas.values()),
                    'invalid service SHAs')
        return m
    return _ORIGINAL_VALIDATE(m)


_ORIGINAL_VALIDATE = rel.validate
rel.validate = _validate_with_service_shas
slots.validate = _validate_with_service_shas
rtmod.validate = _validate_with_service_shas
agent.validate = _validate_with_service_shas


def safe_message(error, limit=400):
    text = str(error).replace('\n', ' ').strip()
    return ('%s: %s' % (type(error).__name__, text))[:limit]


def docker(args, timeout=180, input_bytes=None, env=None):
    result = subprocess.run(['docker', *args], input=input_bytes, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode != 0:
        message = result.stderr.decode('utf-8', 'replace').strip().splitlines()
        raise RuntimeError('docker %s failed: %s' % (' '.join(args[:3]), (message[-1] if message else '')[:300]))
    return result.stdout


def free_port():
    while True:
        sock = socket.socket()
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
        sock.close()
        if port not in RESERVED_PORTS:
            return port


def http_json(method, url, body=None, token=None, timeout=15):
    headers = {}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers['content-type'] = 'application/json'
    if token:
        headers['authorization'] = 'Bearer ' + token
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=timeout) as response:
        raw = response.read()
        if not raw:
            return response.status, None
        try:
            return response.status, json.loads(raw)
        except ValueError:
            return response.status, raw.decode('utf-8', 'replace')


def http_upload(url, token, content, filename='zd-n8.bin'):
    boundary = '----zdn8' + secrets.token_hex(8)
    body = bytearray()
    body += ('--%s\r\n' % boundary).encode()
    body += ('Content-Disposition: form-data; name="file"; filename="%s"\r\n' % filename).encode()
    body += b'Content-Type: application/octet-stream\r\n\r\n'
    body += content
    body += ('\r\n--%s--\r\n' % boundary).encode()
    request = urllib.request.Request(url, data=bytes(body), method='POST',
                                     headers={'authorization': 'Bearer ' + token,
                                              'content-type': 'multipart/form-data; boundary=' + boundary})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=20) as response:
        raw = response.read()
        return response.status, json.loads(raw) if raw else None


def wait_until(predicate, timeout, interval=0.2, label='condition'):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        try:
            value = predicate()
            if value:
                return value
        except Exception as error:  # bounded readiness probe
            last = error
        time.sleep(interval)
    if last is not None:
        raise RuntimeError('timeout waiting for %s: %s' % (label, safe_message(last)))
    raise RuntimeError('timeout waiting for %s' % label)


class ImageCatalog:
    def __init__(self, prefix):
        self.prefix = prefix
        self.map = {}

    def ref(self, service, tag):
        local = '%s-%s:%s' % (self.prefix, service, tag)
        ref = 'ghcr.io/dong-park/moss-deploy-%s@sha256:%s' % (service, rel.digest(local))
        self.map[ref] = local
        return ref

    def refs(self, spec):
        return {service: self.ref(service, spec[service]) for service in SERVICES}

    def local(self, reference):
        return self.map.get(reference, reference)

    def service_shas(self, spec):
        return {service: BUILD_SHAS[spec[service]] for service in SERVICES}


class MigrationLab:
    """Runs produced server images against an isolated Postgres and records real Flyway history."""
    def __init__(self, catalog, work_root):
        self.catalog = catalog
        self.work_root = Path(work_root) / 'migration-lab'
        self.work_root.mkdir(parents=True, exist_ok=True)
        self.histories = {}
        self.directories = {}
        self.started = False
        self.project = None
        self.network = None
        self.volume = None
        self.pg_name = None

    def _start(self):
        if self.started:
            return
        self.project = 'zd-n8-lab-' + secrets.token_hex(4)
        self.network = self.project + '-net'
        self.volume = self.project + '-pgdata'
        self.pg_name = self.project + '-postgres'
        docker(['network', 'create', self.network])
        docker(['volume', 'create', self.volume])
        docker(['run', '-d', '--name', self.pg_name, '--network', self.network,
                '--network-alias', 'postgres', '-v', self.volume + ':/var/lib/postgresql',
                '-e', 'POSTGRES_USER=lab', '-e', 'POSTGRES_PASSWORD=lab',
                '-e', 'POSTGRES_DB=postgres', 'postgres:18-alpine'])
        wait_until(lambda: subprocess.run(['docker', 'exec', self.pg_name, 'pg_isready', '-U', 'lab', '-d', 'postgres'],
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0,
                   90, 0.3, 'lab postgres')
        self.started = True

    def _psql(self, database, sql):
        return docker(['exec', '-i', self.pg_name, 'sh', '-c',
                       'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U lab -d ' + database],
                      input_bytes=sql.encode())

    def _extract_jar(self, tag):
        jar = self.work_root / ('moss-server-%s.jar' % tag)
        if not jar.exists():
            cid = docker(['create', '%s-server:%s' % (self.catalog.prefix, tag)]).decode().strip()
            try:
                docker(['cp', cid + ':/app/lib/moss-server-0.1.0.jar', str(jar)])
            finally:
                subprocess.run(['docker', 'rm', '-f', cid], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return jar

    def migration_dir(self, tag):
        if tag in self.directories:
            return self.directories[tag]
        directory = self.work_root / 'migrations' / tag
        directory.mkdir(parents=True, exist_ok=True)
        jar = self._extract_jar(tag)
        with zipfile.ZipFile(jar) as archive:
            for name in archive.namelist():
                if name.startswith('db/migration/') and name.endswith('.sql'):
                    (directory / Path(name).name).write_bytes(archive.read(name))
        self.directories[tag] = directory
        return directory

    def history(self, tag):
        if tag in self.histories:
            return self.histories[tag]
        self._start()
        database = 'zd_' + tag
        self._psql('postgres', 'DROP DATABASE IF EXISTS %s; CREATE DATABASE %s;' % (database, database))
        port = free_port()
        name = self.project + '-run-' + tag
        env = [
            'RELEASE_SHA=' + BUILD_SHAS[tag], 'PORT=8080',
            'DATABASE_URL=jdbc:postgresql://postgres:5432/' + database,
            'DATABASE_USER=lab', 'DATABASE_PASSWORD=lab',
            'JWT_SECRET=' + 'j' * 48, 'GOOGLE_CLIENT_ID=zd-n8-client',
            'ALLOWED_ORIGINS=http://127.0.0.1', 'FILES_DIR=/tmp/zd-n8-lab-files',
            'SYNC_INTERNAL_URL=http://sync:1235', 'SYNC_INTERNAL_SECRET=lab-internal',
            'PUBLIC_BASE_URL=https://zd-n8.invalid', 'MCP_RESOURCE_URL=',
            'MOSS_TERMS_VERSION=v1', 'MOSS_ACCOUNT_CAP=100', 'MOSS_ADMIN_SECRET=',
            'MOSS_PROTECTED_ACCOUNTS=', 'TRUSTED_PROXY_HOPS=1',
        ]
        args = ['run', '-d', '--name', name, '--network', self.network,
                '-p', '127.0.0.1:%d:8080' % port]
        for item in env:
            args += ['-e', item]
        args.append('%s-server:%s' % (self.catalog.prefix, tag))
        docker(args)
        try:
            def healthy():
                state = docker(['inspect', '--format', '{{.State.Running}}', name]).decode().strip()
                if state != 'true':
                    raise RuntimeError('lab server exited')
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                with opener.open('http://127.0.0.1:%d/health' % port, timeout=3) as response:
                    data = json.loads(response.read())
                    return data.get('status') == 'ok'
            wait_until(healthy, 90, 0.4, 'lab server ' + tag)
            raw = self._psql(database,
                             "SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT version, checksum, success "
                             "FROM flyway_schema_history ORDER BY installed_rank) t;")
            history = json.loads(raw)
            if not isinstance(history, list) or not history:
                raise RuntimeError('empty migration history for ' + tag)
            self.histories[tag] = history
            return history
        finally:
            subprocess.run(['docker', 'rm', '-f', name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def stop(self):
        if not self.started:
            return
        subprocess.run(['docker', 'rm', '-f', self.pg_name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for args in (['volume', 'rm', '-f', self.volume], ['network', 'rm', self.network]):
            subprocess.run(['docker', *args], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.started = False


class FakeGitHub:
    def __init__(self):
        self.main = None
        self.evidence = {}
        self.deployments = {}
        self.next_id = 7000

    def main_sha(self):
        return self.main

    def verify(self, manifest, directory):
        return self.evidence[manifest['sha']]

    def verify_web(self, manifest):
        return {'ok': True}

    def attest(self, subject, sha):
        return None

    def repo(self, path, body=None):
        if body is not None:
            self.next_id += 1
            self.deployments[self.next_id] = {'path': path, 'body': body}
            return {'id': self.next_id}
        raise RuntimeError('unexpected GitHub read: ' + path)


def execute_smoke(smoke_ctx, version):
    service_shas = rel.service_shas(version)
    config = {
        'webUrl': smoke_ctx['web_url'],
        'api': smoke_ctx['api_url'],
        'sync': smoke_ctx['sync_url'],
        'board': smoke_ctx['board'],
        'email': smoke_ctx['email'],
        'password': smoke_ctx['password'],
        'terms': smoke_ctx['terms'],
        'expectedWebSha': service_shas['web'],
        'runId': secrets.token_hex(4),
    }
    config_path = Path(smoke_ctx['call_dir']) / ('smoke-%s.json' % secrets.token_hex(6))
    config_path.write_text(json.dumps(config))
    config_path.chmod(0o600)
    try:
        result = subprocess.run(['bun', smoke_ctx['smoke_script'], str(config_path), smoke_ctx['package_json']],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=120)
    finally:
        try:
            config_path.unlink()
        except OSError:
            pass
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or '').strip().splitlines()
        raise RuntimeError('smoke failed: ' + (detail[-1] if detail else 'exit %d' % result.returncode)[:250])
    lines = [line for line in result.stdout.splitlines() if line.startswith('{')]
    if not lines:
        raise RuntimeError('smoke produced no structured result')
    payload = json.loads(lines[-1])
    if payload.get('ok') is not True:
        raise RuntimeError('smoke reported failure')
    return payload


class HarnessMixin:
    def __init__(self, config, github, image_map, smoke_ctx):
        super().__init__(config, github)
        self.image_map = image_map
        self.smoke_ctx = smoke_ctx
        self.smoke_fail_once = set()
        self.smoke_calls = []
        self.injected_smoke_failed = False

    def remap_release(self, version):
        if version is None:
            return None
        copy = dict(version)
        copy['images'] = {s: self.image_map.get(version['images'][s], version['images'][s]) for s in SERVICES}
        return copy

    def compose(self, *args, release=None, timeout=600):
        version = release
        if version is None:
            version = self.selected or self.current
        return super().compose(*args, release=self.remap_release(version), timeout=timeout)

    def image_id(self, reference):
        local = self.image_map.get(reference, reference)
        return docker(['image', 'inspect', local, '--format', '{{.Id}}'], env=self.env).decode().strip()

    def pull_verified(self, image, sha, platform):
        self.image_id(image)

    def backup(self, attempt, online=False):
        # backup runs the preserved server image as the attachment tar helper; give it the local tag.
        saved = self.current
        self.current = self.remap_release(saved) if saved else saved
        try:
            return super().backup(attempt, online=online)
        finally:
            self.current = saved

    def smoke(self, version):
        shas = rel.service_shas(version)
        call = {'manifest_sha': version.get('sha'), 'web_sha': shas['web'], 'ok': False, 'injected': False}
        self.smoke_calls.append(call)
        execute_smoke(self.smoke_ctx, version)
        call['ok'] = True
        key = version.get('sha')
        if key in self.smoke_fail_once:
            self.smoke_fail_once.discard(key)
            call['injected'] = True
            self.injected_smoke_failed = True
            raise RuntimeError('injected smoke failure')

    def prepare(self, manifest, current, pull=True):
        rel.validate(manifest)
        self.current = current
        self.smoke_credentials()
        self.verify_public_environment(json.loads(self.compose('config', '--format', 'json', release=manifest)))
        rel.require(manifest['config_sha256'] == rel.fingerprint(self.config['public_config']) == current['config_sha256'],
                    'public config mismatch')
        rel.require(self.topology() == self.config['topology'], 'runtime topology differs from approved baseline')
        for service, image in current['images'].items():
            rel.require(self.image_id(image) == self.inspect(service)['image'], 'running baseline image mismatch')
        with tempfile.TemporaryDirectory(prefix='moss-evidence-') as directory:
            self.evidence = self.github.verify(manifest, directory)
        self.before = self.metadata()
        rel.require(self.before in (self.evidence['migrations']['baseline'], self.evidence['migrations']['candidate']),
                    'live migration history is neither the rehearsed baseline nor candidate')
        if pull:
            self.smoke(current)
            for service, image in manifest['images'].items():
                self.pull_verified(image, manifest['sha'], manifest['platform'])
            for image in current['images'].values():
                self.image_id(image)

    def prepare_web(self, manifest, current, pull=True):
        rel.validate(manifest)
        rel.require(rel.is_web(manifest), 'not a web release')
        self.current = current
        rel.require(not current.get('bootstrap') and current.get('sha') == manifest['baseline_sha']
                    and current['images'] == manifest['baseline'],
                    'web release baseline is not the recorded current release')
        rel.require(all(rel.service_shas(current)[s] == manifest['service_shas'][s]
                        for s in SERVICES if s != 'web'),
                    'web release server/sync SHAs differ from the running release')
        self.smoke_credentials()
        self.verify_public_environment(json.loads(self.compose('config', '--format', 'json', release=manifest)))
        rel.require(manifest['config_sha256'] == rel.fingerprint(self.config['public_config']) == current['config_sha256'],
                    'public config mismatch')
        rel.require(self.topology() == self.config['topology'], 'runtime topology differs from approved baseline')
        for service, image in current['images'].items():
            rel.require(self.image_id(image) == self.inspect(service)['image'], 'running baseline image mismatch')
        self.github.verify_web(manifest)
        if pull:
            self.smoke(current)
            self.pull_verified(manifest['images']['web'], manifest['sha'], manifest['platform'])
            self.image_id(current['images']['web'])

    def prepare_rollback(self, current, previous, evidence=None):
        rel.validate(current)
        self.current = current
        self.smoke_credentials()
        rel.require(current['baseline'] == previous['images'], 'recorded rollback images differ from rehearsal')
        rel.require(self.topology() == self.config['topology'], 'runtime topology differs from baseline')
        rel.require(current['config_sha256'] == previous['config_sha256'] == rel.fingerprint(self.config['public_config']),
                    'configuration rollback unsupported')
        if evidence is not None:
            rel.verify_evidence(current, evidence)
            self.evidence = evidence
        else:
            with tempfile.TemporaryDirectory(prefix='moss-rollback-proof-') as directory:
                self.evidence = self.github.verify(current, directory)
        self.before = self.metadata()
        rel.require(self.migration_compatible(current), 'DB no longer matches rehearsed compatibility state')
        for service in SERVICES:
            rel.require(self.image_id(current['images'][service]) == self.inspect(service)['image'],
                        'running release differs from recorded current')
            self.image_id(previous['images'][service])

    def observe(self, version):
        self.current = version
        rel.require(self.topology() == self.config['topology'], 'runtime topology differs from approved baseline')
        for service in SERVICES:
            info = self.inspect(service)
            rel.require(info['state'].get('Running') is True
                        and self.image_id(version['images'][service]) == info['image'],
                        'running service differs from recorded current')
        migrations_now = self.metadata()
        self.smoke(version)
        return {'migrations_sha256': rel.digest(migrations_now)}


class LegacyRuntime(HarnessMixin, rtmod.Runtime):
    pass


class HarnessSlotRuntime(HarnessMixin, slots.SlotRuntime):
    def __init__(self, *args):
        super().__init__(*args)
        self.failed_starts = []

    def start_slot(self, service, slot, *args, **kwargs):
        try:
            return super().start_slot(service, slot, *args, **kwargs)
        except Exception:
            for cid in self.slot_containers(service, slot):
                done = subprocess.run(['docker', 'logs', cid], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
                lines = done.stdout.decode('utf-8', 'replace').splitlines()
                wanted = [line for line in lines if 'ERROR' in line or 'lock timeout' in line]
                info = json.loads(docker(['inspect', cid]))[0]
                self.failed_starts.append({'service': service, 'exit_code': info['State'].get('ExitCode'),
                                           'restarts': info.get('RestartCount', 0),
                                           'log': '\n'.join(wanted[-6:] or lines[-3:])[:900]})
            raise


class ProbeRun:
    def __init__(self, work_dir, probe_root, config):
        self.work_dir = Path(work_dir)
        self.config_path = self.work_dir / ('probe-%s.json' % secrets.token_hex(5))
        self.out_path = self.work_dir / ('probe-%s.out.json' % secrets.token_hex(5))
        self.config_path.write_text(json.dumps(config))
        self.config_path.chmod(0o600)
        self.stderr_path = self.work_dir / ('probe-%s.err' % secrets.token_hex(5))
        self.stderr_file = open(self.stderr_path, 'w')
        self.proc = subprocess.Popen(
            ['bun', str(HERE / 'probe_driver.mjs'), str(Path(probe_root) / 'scripts/deploy/probe'),
             str(self.config_path), str(self.out_path)],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=self.stderr_file, text=True)
        time.sleep(1.2)

    def stop(self, timeout=45):
        if self.proc.poll() is None:
            try:
                self.proc.stdin.write('STOP\n')
                self.proc.stdin.flush()
                self.proc.stdin.close()
            except (OSError, ValueError):
                pass
            try:
                self.proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.stderr_file.close()
        if self.out_path.exists():
            try:
                return json.loads(self.out_path.read_text())
            except ValueError as error:
                return {'probe_error': 'invalid probe output: ' + safe_message(error)}
        detail = ''
        try:
            detail = self.stderr_path.read_text().strip()[-300:]
        except OSError:
            pass
        return {'probe_error': 'probe produced no result: ' + detail}


def summarize_probe(raw):
    if not raw:
        return {'http_requests': 0, 'http_failures': 0, 'longest_failure_ms': 0,
                'sync_gap_ms': None, 'sync_written': None, 'sync_missing': None,
                'probe_error': 'no probe result'}
    if 'probe_error' in raw:
        return {'http_requests': 0, 'http_failures': 0, 'longest_failure_ms': 0,
                'sync_gap_ms': None, 'sync_written': None, 'sync_missing': None,
                'probe_error': raw['probe_error']}
    http = raw.get('http') or {}
    sync = raw.get('sync') or {}
    gaps = sync.get('gaps_ms') if isinstance(sync, dict) else None
    return {
        'http_requests': sum(entry.get('requests', 0) for entry in http.values()),
        'http_failures': sum(entry.get('failures', 0) for entry in http.values()),
        'longest_failure_ms': max([entry.get('longest_failure_ms', 0) for entry in http.values()] or [0]),
        'sync_gap_ms': (max(gaps) if gaps else 0) if gaps is not None else None,
        'sync_gaps_ms': gaps,
        'sync_written': sync.get('written') if isinstance(sync, dict) else None,
        'sync_missing': sync.get('missing') if isinstance(sync, dict) else None,
        'http_error': raw.get('http_error'),
        'sync_error': raw.get('sync_error'),
        'per_url': {url: {k: entry.get(k) for k in ('requests', 'failures', 'longest_failure_ms', 'failed')}
                    for url, entry in http.items()},
    }


class Fixture:
    def __init__(self, label, layout, work_root, catalog, lab, public_config=None):
        self.label = label
        self.layout = layout  # legacy_runtime | legacy_adopt | slots
        self.work_root = Path(work_root)
        self.catalog = catalog
        self.lab = lab
        self.public_config = public_config or PUBLIC_CONFIG
        self.prefix = catalog.prefix
        self.project = 'zd-n8-%s-%s' % (label, secrets.token_hex(3))
        self.network = self.project + '-net'
        self.pgvol = self.project + '-pgdata'
        self.filevol = self.project + '-filedata'
        self.dir = self.work_root / 'fixtures' / self.project
        self.install = self.dir / 'install'
        self.state_dir = self.dir / 'state'
        self.backup_dir = self.dir / 'backups'
        self.docker_config = self.dir / 'docker'
        self.calls_dir = self.dir / 'smoke-calls'
        for path in (self.install / 'deploy', self.state_dir, self.backup_dir, self.docker_config,
                     self.calls_dir):
            path.mkdir(parents=True, exist_ok=True)
        self.web_port, self.api_port, self.sync_port = free_port(), free_port(), free_port()
        self.compose_checked = self._render_compose()
        self.app_env = self.install / 'app.env'
        self.postgres_password = secrets.token_hex(12)
        self.jwt_secret = secrets.token_hex(24)
        self.internal_secret = secrets.token_hex(16)
        self.app_env.write_text('\n'.join([
            'POSTGRES_USER=mossuser',
            'POSTGRES_PASSWORD=' + self.postgres_password,
            'POSTGRES_DB=moss',
            'JWT_SECRET=' + self.jwt_secret,
            'GOOGLE_CLIENT_ID=' + self.public_config['google_client_id'],
            'ALLOWED_ORIGINS=http://127.0.0.1',
            'SYNC_INTERNAL_SECRET=' + self.internal_secret,
            'PUBLIC_BASE_URL=' + self.public_config['api_url'],
            'MOSS_TERMS_VERSION=' + self.public_config['terms_version'],
            'MOSS_ACCOUNT_CAP=100',
        ]) + '\n')
        self.config_path = self.dir / 'config.json'
        self.config = {
            'repository': rel.REPOSITORY,
            'project': self.project,
            'install_dir': str(self.install),
            'state_dir': str(self.state_dir),
            'backup_dir': str(self.backup_dir),
            'app_env': str(self.app_env),
            'docker_config': str(self.docker_config),
            'public_config': self.public_config,
            'topology': None,
            'minimum_free_bytes': 0,
            'file_volume': self.filevol,
        }
        self.github = FakeGitHub()
        self.smoke_ctx = {
            'web_url': self.web_base,
            'api_url': self.api_base,
            'sync_url': self.sync_url,
            'smoke_script': str(HERE / 'smoke.mjs'),
            'package_json': str(self.work_root / 'probe_root/web/package.json'),
            'call_dir': str(self.calls_dir),
            'terms': self.public_config['terms_version'],
        }
        self.store = agent.Store(self.state_dir)
        cls = LegacyRuntime if layout == 'legacy_runtime' else HarnessSlotRuntime
        self.rt = cls(self.config, self.github, catalog.map, self.smoke_ctx)
        self.created = False
        self.account = None
        self.probe = None
        self.probe_raw = None
        self.metrics = None

    @property
    def web_base(self):
        return 'http://127.0.0.1:%d' % self.web_port

    @property
    def api_base(self):
        return 'http://127.0.0.1:%d' % self.api_port

    @property
    def sync_url(self):
        return 'ws://127.0.0.1:%d' % self.sync_port

    def _render_compose(self):
        specs = (
            ('deploy/compose.slots.yml', 'deploy/compose.slots.yml', [
                ('moss_pgdata', self.pgvol), ('moss_filedata', self.filevol), ('moss_default', self.network),
                ('127.0.0.1:3001:3001', '127.0.0.1:%d:3001' % self.web_port),
                ('127.0.0.1:8080:8080', '127.0.0.1:%d:8080' % self.api_port),
                ('127.0.0.1:1234:1234', '127.0.0.1:%d:1234' % self.sync_port),
            ]),
            ('deploy/compose.runtime.yml', 'deploy/compose.runtime.yml', [
                ('moss_pgdata', self.pgvol), ('moss_filedata', self.filevol), ('moss_default', self.network),
                ('127.0.0.1:3001:3000', '127.0.0.1:%d:3000' % self.web_port),
                ('127.0.0.1:8080:8080', '127.0.0.1:%d:8080' % self.api_port),
                ('127.0.0.1:1234:1234', '127.0.0.1:%d:1234' % self.sync_port),
            ]),
        )
        for source, destination, replacements in specs:
            text = (ROOT / source).read_text()
            for old, new in replacements:
                text = text.replace(old, new)
            leftovers = [line.strip() for line in text.splitlines()
                         if 'moss_' in line and not line.strip().startswith('#')]
            if leftovers:
                raise RuntimeError('compose still references external moss_ names: ' + '; '.join(leftovers[:3]))
            (self.install / destination).write_text(text)
        return True

    def write_config_file(self):
        self.config_path.write_text(json.dumps(self.config, sort_keys=True, indent=2) + '\n')
        self.config_path.chmod(0o600)

    def create_resources(self):
        docker(['network', 'create', self.network])
        docker(['volume', 'create', self.pgvol])
        docker(['volume', 'create', self.filevol])
        self.created = True

    def container_id(self, service):
        raw = docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project,
                      '--filter', 'label=com.docker.compose.service=' + service]).decode().split()
        if len(raw) != 1:
            raise RuntimeError('expected one container for %s/%s, got %d' % (self.project, service, len(raw)))
        return raw[0]

    def container_ids(self, service):
        return docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project,
                       '--filter', 'label=com.docker.compose.service=' + service]).decode().split()

    def psql(self, sql):
        return docker(['exec', '-i', self.container_id('postgres'), 'sh', '-c',
                       'exec psql -X -q -A -t -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                      input_bytes=sql.encode()).decode().strip()

    def db_history(self):
        raw = self.psql("SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT version, checksum, success "
                        "FROM flyway_schema_history ORDER BY installed_rank) t;")
        return json.loads(raw)

    def db_scalar(self, sql):
        return self.psql(sql)

    def table_exists(self, name):
        return self.psql("SELECT to_regclass('public.%s') IS NOT NULL;" % name) == 't'

    def column_exists(self, table, column):
        return self.psql("SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = '%s' "
                         "AND column_name = '%s');" % (table, column)) == 't'

    def wait_postgres(self):
        wait_until(lambda: subprocess.run(
            ['docker', 'exec', self.container_id('postgres'), 'pg_isready', '-U', 'mossuser', '-d', 'moss'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0,
            90, 0.3, 'postgres ready')

    def start_base(self, base_release, require_lock=False):
        rt = self.rt
        rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', 'postgres', release=base_release)
        self.wait_postgres()
        if self.layout == 'legacy_runtime':
            rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', '--wait',
                       '--wait-timeout', '120', 'server', 'sync', 'web', release=base_release, timeout=230)
            self.config['topology'] = rt.topology()
            rt.config['topology'] = self.config['topology']
        elif self.layout == 'legacy_adopt':
            rt.legacy_mode = True
            rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', '--wait',
                       '--wait-timeout', '120', 'server', 'sync', 'web', release=base_release, timeout=230)
            self.config['topology'] = rt.topology()
            rt.config['topology'] = self.config['topology']
            rt.legacy_mode = False
        else:
            proxy.initialize(rt.slots_dir, {'web': 'a', 'server': 'a', 'sync': 'a'})
            rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', 'proxy', release=base_release)
            rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', '--wait',
                       '--wait-timeout', '150', 'server-a', 'web-a', 'sync-a', release=base_release, timeout=260)
            self.config['topology'] = rt.topology()
            rt.config['topology'] = self.config['topology']
        self.wait_serving(base_release)
        if require_lock:
            wait_until(lambda: rt.sync_holds_lock(), 30, 0.3, 'sync leader lock')

    def wait_serving(self, version):
        expected = rel.service_shas(version)['web']
        def ready():
            status, body = http_json('GET', self.web_base + '/api/deployment', timeout=3)
            if status != 200 or not isinstance(body, dict):
                return False
            if body.get('status') != 'ready' or body.get('sha') != expected:
                return False
            status, health = http_json('GET', self.api_base + '/health', timeout=3)
            return status == 200 and isinstance(health, dict) and health.get('status') == 'ok'
        wait_until(ready, 120, 0.4, 'base stack serving')

    def save_initial(self, current, paused, previous=None, current_evidence=None, history=None):
        history = history if history is not None else self.db_history()
        self.store.save({
            'current': current,
            'previous': previous,
            'attempts': {},
            'reports': [],
            'active': None,
            'paused': paused,
            'current_migrations_sha256': rel.digest(history),
            'current_evidence': current_evidence,
        })
        return history

    def setup_account(self):
        email = 'zd-n8-%s@example.com' % secrets.token_hex(6)
        password = secrets.token_hex(12)
        board = 'b-zdn8' + secrets.token_hex(5)
        status, body = http_json('POST', self.api_base + '/auth/signup', {
            'email': email, 'password': password, 'name': 'zd n8 rehearsal',
            'termsAccepted': True, 'termsVersion': self.public_config['terms_version'],
        })
        if status != 200 or not isinstance(body, dict) or not body.get('accessToken'):
            raise RuntimeError('signup failed with HTTP %s' % status)
        token = body['accessToken']
        http_json('POST', self.api_base + '/boards/%s/share' % board, {'name': 'zd-n8 rehearsal'}, token=token)
        status, token_body = http_json('POST', self.api_base + '/boards/%s/token' % board, {}, token=token)
        if status != 200 or not token_body or not token_body.get('boardToken'):
            raise RuntimeError('board token failed with HTTP %s' % status)
        self.account = {'email': email, 'password': password, 'board': board,
                        'access_token': token, 'board_token': token_body['boardToken']}
        smoke_config = {
            'dedicated_account': True,
            'email': email,
            'password': password,
            'board_id': board,
            'web_url': self.web_base,
            'public_config': self.public_config,
        }
        path = self.dir / 'smoke.json'
        path.write_text(json.dumps(smoke_config, sort_keys=True))
        path.chmod(0o600)
        self.config['smoke_config'] = str(path)
        self.smoke_ctx.update({
            'email': email,
            'password': password,
            'board': board,
        })

    def start_probe(self, work_root, probe_root):
        assert self.account is not None
        config = {
            'urls': [
                self.web_base + '/about',
                self.web_base + '/api/deployment',
                self.api_base + '/health',
                self.api_base + '/me/boards',
            ],
            'token': self.account['access_token'],
            'syncUrl': self.sync_url,
            'board': self.account['board'],
            'syncToken': self.account['board_token'],
            'intervalMs': 200,
            'writeIntervalMs': 500,
        }
        self.probe = ProbeRun(work_root, probe_root, config)
        return self.probe

    def stop_probe(self):
        if self.probe is not None and self.probe_raw is None:
            self.probe_raw = self.probe.stop()
            self.metrics = summarize_probe(self.probe_raw)
        return self.metrics

    def cleanup(self):
        report = {'containers_removed': 0, 'volumes_removed': 0, 'network_removed': 0, 'errors': []}
        try:
            ids = docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project]).decode().split()
            if ids:
                subprocess.run(['docker', 'rm', '-f', *ids], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                report['containers_removed'] = len(ids)
        except Exception as error:
            report['errors'].append('containers: ' + safe_message(error))
        for volume in (self.pgvol, self.filevol):
            result = subprocess.run(['docker', 'volume', 'rm', '-f', volume],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if result.returncode == 0:
                report['volumes_removed'] += 1
        result = subprocess.run(['docker', 'network', 'rm', self.network],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 0:
            report['network_removed'] += 1
        remaining = self.leftovers()
        if any(remaining.values()):
            report['errors'].append('leftovers: ' + json.dumps(remaining))
        shutil.rmtree(self.dir, ignore_errors=True)
        return report

    def leftovers(self):
        containers = docker(['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project]).decode().split()
        volumes = []
        for volume in (self.pgvol, self.filevol):
            listing = docker(['volume', 'ls', '--format', '{{.Name}}']).decode().split()
            if volume in listing:
                volumes.append(volume)
        networks = docker(['network', 'ls', '--format', '{{.Name}}']).decode().split()
        return {'containers': containers, 'volumes': volumes,
                'networks': [self.network] if self.network in networks else []}


def make_manifest(fixture, sha, spec, baseline_images, baseline_history, config_hash,
                  run_id=1, kind=None, baseline_sha=None, history_tag=None, migration_tag=None):
    catalog = fixture.catalog
    images = catalog.refs(spec)
    service_shas = catalog.service_shas(spec)
    if kind == 'web':
        manifest = {
            'version': 1, 'repository': rel.REPOSITORY, 'environment': 'production',
            'sha': sha, 'platform': 'linux/amd64', 'runtime_contract': 1,
            'config_sha256': config_hash, 'run_id': run_id, 'run_attempt': 1,
            'images': images, 'baseline': baseline_images, 'kind': 'web',
            'baseline_sha': baseline_sha, 'service_shas': service_shas,
        }
        rel.validate(manifest)
        return manifest, None, None
    candidate_history = fixture.lab.history(history_tag or spec['server'])
    migration_dir = fixture.lab.migration_dir(migration_tag or spec['server'])
    numeric = [int(row['version']) for row in baseline_history
               if isinstance(row.get('version'), str) and row['version'].isdigit()]
    after = max(numeric) if numeric else 0
    classification = migrations.classify(migration_dir, after)
    mode = classification['mode'] if classification['mode'] in ('none', 'online', 'offline') else 'offline'
    evidence = {
        'status': 'passed',
        'sha': sha,
        'images': images,
        'baseline': baseline_images,
        'config_sha256': config_hash,
        'checks': {key: True for key in CHECK_KEYS},
        'migrations': {'baseline': baseline_history, 'candidate': candidate_history},
        'migration_mode': mode,
    }
    manifest = {
        'version': 1, 'repository': rel.REPOSITORY, 'environment': 'production',
        'sha': sha, 'platform': 'linux/amd64', 'runtime_contract': 1,
        'config_sha256': config_hash, 'run_id': run_id, 'run_attempt': 1,
        'images': images, 'baseline': baseline_images,
        'evidence_sha256': rel.digest(evidence),
    }
    non_uniform = len(set(service_shas.values())) > 1 or spec['server'] in ('online', 'offline')
    if non_uniform:
        manifest['service_shas'] = service_shas
    rel.validate(manifest)
    fixture.github.evidence[sha] = evidence
    details = {'migration_mode': mode, 'migration_versions': classification['versions'],
               'baseline_version': after, 'candidate_history_length': len(candidate_history)}
    return manifest, evidence, details
