"""Real Docker slot rotation with small fake images: proxy, healthchecks, advisory lock."""
import http.server
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent as deploy_agent
import proxy
import release
import slots
from release import Rejected, require

class Crash(BaseException):
    pass


ROOT = Path(__file__).resolve().parents[3]
REQUIRED = os.environ.get('MOSS_DEPLOY_DOCKER_TESTS') == 'required'
HEAD = [{'version': '1', 'checksum': 1, 'success': True}]
PUBLIC = {'api_url': 'https://moss.test', 'sync_url': 'wss://sync.test',
          'google_client_id': 'id', 'terms_version': 'v1'}
SERVICES = release.SERVICES

WEB_APP = r'''
import http.server, json, os, signal, threading, time
SHA = os.environ.get('RELEASE_SHA', '')
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def do_GET(self):
        code = 200
        if self.path == '/api/deployment':
            body = json.dumps({'status': 'ready', 'sha': SHA})
        elif self.path == '/':
            body = json.dumps({'service': 'web', 'sha': SHA})
        else:
            code = 404; body = '{}'
        payload = body.encode()
        self.send_response(code)
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(payload)
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(('0.0.0.0', 3000), H)
signal.signal(signal.SIGTERM, lambda *a: os._exit(0))
server.serve_forever()
'''

SERVER_APP = r'''
import http.server, json, os, signal
SHA = os.environ.get('RELEASE_SHA', '')
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def do_GET(self):
        code = 200 if self.path in ('/health', '/deployment') else 404
        body = json.dumps({'status': 'ok', 'sha': SHA}).encode()
        self.send_response(code)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a): pass
server = http.server.ThreadingHTTPServer(('0.0.0.0', 8080), H)
signal.signal(signal.SIGTERM, lambda *a: os._exit(0))
server.serve_forever()
'''

SLEEP_APP = r'''
import signal, time
signal.signal(signal.SIGTERM, lambda *a: exit(0))
time.sleep(600)
'''

# 진짜 이미지의 `bun -e <DEPLOYMENT_PROBE>`와 같은 답을 준다. 진짜 bun은 DeploymentProbeTest가 본다.
FAKE_BUN = r'''#!/usr/bin/env python3
import json, os, urllib.error, urllib.request
request = urllib.request.Request('http://127.0.0.1:%s/deployment' % os.environ.get('INTERNAL_PORT', '1235'),
                                 headers={'x-moss-internal': os.environ.get('SYNC_INTERNAL_SECRET', '')})
try:
    response = urllib.request.urlopen(request, timeout=5)
except urllib.error.HTTPError as error:
    response = error
print(json.dumps({'status': response.status if hasattr(response, 'status') else response.code,
                  'body': json.loads(response.read())}))
'''

SYNC_APP = r'''
import http.server, json, os, signal, socket, struct, sys, threading, time

SHA = os.environ.get('RELEASE_SHA', '')
SECRET = os.environ.get('SYNC_INTERNAL_SECRET', '')
INTERNAL_PORT = int(os.environ.get('INTERNAL_PORT', '1235'))
PORT = int(os.environ.get('PORT', '1234'))
SAVEFAIL = os.environ.get('FAKE_SYNC_SAVEFAIL') == '1'
CLASSID = 1836020595
OBJID = 1
state = {'leader': False, 'stopping': False, 'lock': None, 'started': True}

class Pg:
    def __init__(self):
        self.sock = socket.create_connection(('postgres', 5432), timeout=5)
        self.buf = b''
        params = b'user\x00mossuser\x00database\x00moss\x00client_encoding\x00UTF8\x00\x00'
        body = struct.pack('!I', 196608) + params
        self.sock.sendall(struct.pack('!I', len(body) + 4) + body)
        while True:
            kind, data = self.msg()
            if kind == 'E':
                raise OSError('pg startup error')
            if kind == 'Z':
                break

    def readn(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise OSError('pg closed')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def msg(self):
        kind = chr(self.readn(1)[0])
        length = struct.unpack('!I', self.readn(4))[0]
        data = self.readn(length - 4)
        return kind, data

    def query(self, sql):
        payload = sql.encode() + b'\x00'
        self.sock.sendall(b'Q' + struct.pack('!I', len(payload) + 4) + payload)
        rows = []
        error = False
        while True:
            kind, data = self.msg()
            if kind == 'D':
                count = struct.unpack('!H', data[:2])[0]
                pos = 2
                row = []
                for _ in range(count):
                    ln = struct.unpack('!i', data[pos:pos + 4])[0]
                    pos += 4
                    if ln < 0:
                        row.append(None)
                    else:
                        row.append(data[pos:pos + ln].decode())
                        pos += ln
                rows.append(row)
            elif kind == 'E':
                error = True
            elif kind == 'Z':
                break
        return [] if error else rows

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass

def acquire():
    while not state['stopping']:
        try:
            pg = Pg()
            rows = pg.query('SELECT pg_try_advisory_lock(%d, %d)' % (CLASSID, OBJID))
            if rows and rows[0] and rows[0][0] == 't':
                state['lock'] = pg
                state['leader'] = True
                return
            pg.close()
        except Exception:
            pass
        time.sleep(0.1)

class Internal(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def do_GET(self):
        if self.path != '/deployment':
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        if self.headers.get('x-moss-internal', '') != SECRET:
            self.send_response(401); self.send_header('Content-Length', '0'); self.end_headers(); return
        if state['leader']:
            code = 200; body = json.dumps({'status': 'ready', 'sha': SHA})
        else:
            code = 503; body = json.dumps({'status': 'standby', 'sha': SHA})
        payload = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(payload)
    def log_message(self, *a): pass

class Public(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def do_GET(self):
        code = 200 if state['leader'] else 503
        body = b'ok' if state['leader'] else b'standby'
        self.send_response(code)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *a): pass

public = http.server.ThreadingHTTPServer(('0.0.0.0', PORT), Public)
internal = http.server.ThreadingHTTPServer(('0.0.0.0', INTERNAL_PORT), Internal)
threading.Thread(target=public.serve_forever, daemon=True).start()
threading.Thread(target=internal.serve_forever, daemon=True).start()
threading.Thread(target=acquire, daemon=True).start()
signal.signal(signal.SIGTERM, lambda *a: state.__setitem__('stopping', True))
signal.signal(signal.SIGINT, lambda *a: state.__setitem__('stopping', True))
while not state['stopping']:
    time.sleep(0.05)
try:
    public.socket.close()
    internal.socket.close()
except Exception:
    pass
if SAVEFAIL:
    print(json.dumps({'event': 'moss_sync_shutdown_failed', 'sha': SHA}), flush=True)
    os._exit(1)
lock = state['lock']
if lock is not None:
    try:
        lock.query('SELECT pg_advisory_unlock(%d, %d)' % (CLASSID, OBJID))
    except Exception:
        pass
    lock.close()
print(json.dumps({'event': 'moss_sync_shutdown_complete', 'sha': SHA}), flush=True)
os._exit(0)
'''

HEALTH_SYNC = r'''
import json, os, sys, urllib.error, urllib.request
req = urllib.request.Request(
    'http://127.0.0.1:%s/deployment' % os.environ.get('INTERNAL_PORT', '1235'),
    headers={'x-moss-internal': os.environ.get('SYNC_INTERNAL_SECRET', '')})
try:
    response = urllib.request.urlopen(req, timeout=2)
    code = response.status; body = response.read()
except urllib.error.HTTPError as error:
    code = error.code; body = error.read()
except Exception:
    sys.exit(1)
try:
    data = json.loads(body)
except Exception:
    sys.exit(1)
ok = data.get('status') in ('ready', 'standby', 'unversioned') and code in (200, 503)
sys.exit(0 if ok else 1)
'''

WEB_HEALTH = ("python3 -c \"import sys,urllib.request;r=urllib.request.urlopen('http://127.0.0.1:3000/',timeout=2);"
              "sys.exit(0 if r.status==200 else 1)\"")
SERVER_HEALTH = ("python3 -c \"import sys,urllib.request;r=urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=2);"
                 "sys.exit(0 if r.status==200 else 1)\"")


def docker(*args, timeout=180):
    result = subprocess.run(['docker', *args], capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise AssertionError('docker %s failed: %s' % (' '.join(args), result.stderr.strip()[:500]))
    return result.stdout


def docker_available():
    if shutil.which('docker') is None:
        return False
    try:
        result = subprocess.run(['docker', 'version', '--format', '{{.Server.Version}}'],
                                capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and bool(result.stdout.strip())


def free_port():
    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def ref(service, tag):
    digest = release.digest(tag)
    return 'ghcr.io/dong-park/moss-deploy-%s@sha256:%s' % (service, digest)


def manifest(sha, images, baseline):
    return {'version': 1, 'repository': release.REPOSITORY, 'environment': 'production',
            'sha': sha, 'platform': 'linux/amd64', 'runtime_contract': 1,
            'config_sha256': 'b' * 64, 'run_id': 1, 'run_attempt': 1,
            'images': images, 'baseline': baseline, 'evidence_sha256': 'e' * 64}


class HarnessRuntime(slots.SlotRuntime):
    def __init__(self, config, image_map, mode='none'):
        super().__init__(config, None)
        self.image_map = image_map
        self.rotation_mode = mode
        self.main_value = None
        self.smoke_fail_once = set()
        self.smoke_calls = []
        self.backups = []
        self.fail_remove_services = set()
        self.fail_proxy_reload = False
        self.fail_proxy_after_smoke = False
        self.web_port = config.pop('_web_port')
        self.server_port = config.pop('_server_port')
        self.sync_port = config.pop('_sync_port')

    def remap(self, item):
        if item is None:
            return None
        copy = dict(item)
        copy['images'] = {s: self.image_map[item['images'][s]] for s in SERVICES}
        return copy

    def compose(self, *args, release=None, timeout=600):
        return super().compose(*args, release=self.remap(release) if release else release, timeout=timeout)

    def image_id(self, reference):
        return super().image_id(self.image_map.get(reference, reference))

    def start_slot(self, service, slot, release, timeout):
        self.selected = release
        self.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never',
                     '%s-%s' % (service, slot), release=release, timeout=120)
        self.wait_healthy(self.slot_container(service, slot), timeout=15)

    def wait_healthy(self, cid, timeout=15):
        deadline = time.time() + timeout
        while True:
            raw = docker('inspect', '--format', '{{json .State}}', cid)
            state = json.loads(raw)
            health = (state.get('Health') or {}).get('Status')
            if state.get('Running') and health == 'healthy':
                return
            if not state.get('Running') or health == 'unhealthy':
                raise Rejected('service did not become healthy')
            if time.time() >= deadline:
                raise Rejected('service did not become healthy')
            time.sleep(0.2)

    def main_sha(self):
        return self.main_value

    def smoke_credentials(self):
        return {}

    def prepare(self, m, current, pull=True):
        release.validate(m)
        self.current = current
        self.evidence = {'migrations': {'baseline': HEAD, 'candidate': HEAD},
                         'migration_mode': self.rotation_mode}
        self.smoke(current)

    def prepare_web(self, m, current, pull=True):
        release.validate(m)
        require(release.is_web(m), 'not a web release')
        self.current = current
        self.evidence = {'migrations': {'baseline': HEAD, 'candidate': HEAD},
                         'migration_mode': 'none'}
        self.smoke(current)

    def backup(self, attempt, online=False):
        self.backups.append((attempt, online))

    def remove_container(self, cid):
        if self.fail_remove_services:
            try:
                service = docker('inspect', '--format',
                                 '{{index .Config.Labels "com.docker.compose.service"}}', cid).strip()
            except Exception:
                service = ''
            if service in self.fail_remove_services:
                raise RuntimeError('injected remove failure')
        return super().remove_container(cid)

    def proxy_run(self):
        real = super().proxy_run()

        def run(args):
            if self.fail_proxy_reload and (args[0] == 'sh' or 'reload' in args):
                return 1
            return real(args)
        return run

    def smoke(self, version):
        self.smoke_calls.append(version['sha'])
        if version['sha'] in self.smoke_fail_once:
            self.smoke_fail_once.discard(version['sha'])
            if self.fail_proxy_after_smoke:
                self.fail_proxy_reload = True
            raise RuntimeError('smoke failed')
        web = json.loads(urllib.request.urlopen(
            'http://127.0.0.1:%d/' % self.web_port, timeout=5).read().decode())
        require(web.get('sha') == version['sha'], 'web smoke identity mismatch')
        server_sha = release.service_shas(version)['server']
        health = json.loads(urllib.request.urlopen(
            'http://127.0.0.1:%d/health' % self.server_port, timeout=5).read().decode())
        require(health.get('sha') == server_sha, 'server smoke identity mismatch')
        sync_sha = release.service_shas(version)['sync']
        cid = self.slot_container('sync', self.active_slots()['sync'])
        probe = self.deployment_probe(cid)
        require(probe is not None and probe['status'] == 200
                and probe['body'].get('status') == 'ready'
                and probe['body'].get('sha') == sync_sha, 'sync smoke not ready')


class Probe(threading.Thread):
    def __init__(self, urls, interval=0.2):
        super().__init__(daemon=True)
        self.urls = urls
        self.interval = interval
        self.stop_event = threading.Event()
        self.failures = 0
        self.requests = 0
        self.errors = []

    def run(self):
        while not self.stop_event.is_set():
            for url in self.urls:
                self.requests += 1
                try:
                    with urllib.request.urlopen(url, timeout=2) as response:
                        if response.status >= 500:
                            self.failures += 1
                except Exception as error:
                    self.failures += 1
                    if len(self.errors) < 5:
                        self.errors.append(repr(error))
            self.stop_event.wait(self.interval)


@unittest.skipIf(not REQUIRED and not docker_available(), 'Docker unavailable')
class DeploymentProbeTest(unittest.TestCase):
    """sync의 진짜 런타임(bun, node:http)에서 상태를 읽는다. 가짜 앱으로는 못 잡은 고장이다."""

    def test_reads_ready_and_standby_from_the_real_runtime(self):
        base = next(line.split()[1] for line in (ROOT / 'sync/Dockerfile').read_text().splitlines()
                    if line.startswith('FROM '))
        name = 'zd-n7-probe-' + secrets.token_hex(4)
        app = """
            const http = require("node:http");
            http.createServer((q, r) => {
              const ok = q.headers["x-moss-internal"] === "secret" && q.url === "/deployment";
              // 진짜 sync는 DB를 확인한 뒤 답한다. 바로 답하면 응답을 못 기다리는 고장이 안 보인다.
              setTimeout(() => {
                r.writeHead(ok ? +process.env.CODE : 404, {"content-type": "application/json"});
                r.end(JSON.stringify(ok ? {status: process.env.STATE, sha: "a"} : {}));
              }, 200);
            }).listen(1235, "0.0.0.0");"""
        runtime = slots.SlotRuntime({'state_dir': '/nonexistent', 'docker_config': str(Path.home() / '.docker')}, None)
        for code, state in (('200', 'ready'), ('503', 'standby')):
            docker('run', '-d', '--rm', '--name', name, '-e', 'SYNC_INTERNAL_SECRET=secret', '-e', 'CODE=' + code,
                   '-e', 'STATE=' + state, base, 'bun', '-e', app, timeout=300)
            try:
                deadline, probe = time.time() + 20, None
                while probe is None and time.time() < deadline:
                    probe = runtime.deployment_probe(name)
                self.assertEqual(probe, {'status': int(code), 'body': {'status': state, 'sha': 'a'}})
            finally:
                docker('rm', '-f', name)
                time.sleep(1)


@unittest.skipIf(not REQUIRED and not docker_available(),
                 'Docker unavailable; CI sets MOSS_DEPLOY_DOCKER_TESTS=required so this cannot be skipped there')
class SlotDockerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if REQUIRED and not docker_available():
            raise AssertionError('Docker is required for deploy executor tests')
        cls.build = Path(tempfile.mkdtemp(prefix='zd-n7-build-'))
        cls.addClassCleanup(shutil.rmtree, str(cls.build), True)
        for name, text in (('web.py', WEB_APP), ('server.py', SERVER_APP), ('fail.py', SLEEP_APP),
                           ('sync.py', SYNC_APP), ('health_sync.py', HEALTH_SYNC), ('bun', FAKE_BUN)):
            (cls.build / name).write_text(text)
        cls.tags = {}
        cls.tags['web-old'] = cls.image('zd-n7-fake-web:old', 'web.py', WEB_HEALTH)
        cls.tags['web-new'] = cls.image('zd-n7-fake-web:new', 'web.py', WEB_HEALTH, 'ENV FAKE_VARIANT=new')
        cls.tags['web-fail'] = cls.image('zd-n7-fake-web:fail', 'fail.py', WEB_HEALTH)
        cls.tags['server-old'] = cls.image('zd-n7-fake-server:old', 'server.py', SERVER_HEALTH)
        cls.tags['server-new'] = cls.image('zd-n7-fake-server:new', 'server.py', SERVER_HEALTH, 'ENV FAKE_VARIANT=new')
        cls.tags['server-fail'] = cls.image('zd-n7-fake-server:fail', 'fail.py', SERVER_HEALTH)
        cls.tags['sync-old'] = cls.image('zd-n7-fake-sync:old', 'sync.py', 'python3 /app/health_sync.py', 'COPY health_sync.py /app/health_sync.py\nCOPY --chmod=755 bun /usr/local/bin/bun')
        cls.tags['sync-new'] = cls.image('zd-n7-fake-sync:new', 'sync.py', 'python3 /app/health_sync.py',
                                         'COPY health_sync.py /app/health_sync.py\nCOPY --chmod=755 bun /usr/local/bin/bun\nENV FAKE_VARIANT=new')
        cls.tags['sync-savefail'] = cls.image('zd-n7-fake-sync:savefail', 'sync.py', 'python3 /app/health_sync.py',
                                              'COPY health_sync.py /app/health_sync.py\nCOPY --chmod=755 bun /usr/local/bin/bun\nENV FAKE_SYNC_SAVEFAIL=1\nENV FAKE_VARIANT=savefail')
        cls.sequence = 0

    @classmethod
    def image(cls, tag, script, health, extra=''):
        dockerfile = cls.build / ('Dockerfile.' + tag.replace('/', '_').replace(':', '_'))
        lines = ['FROM python:3.9-alpine', 'WORKDIR /app', 'COPY %s /app/app.py' % script]
        if extra:
            lines.append(extra)
        lines.append('EXPOSE 3000 8080 1234 1235')
        lines.append('HEALTHCHECK --interval=1s --timeout=2s --start-period=1s --retries=2 CMD %s' % health)
        lines.append('ENTRYPOINT ["python3", "/app/app.py"]')
        dockerfile.write_text('\n'.join(lines) + '\n')
        docker('build', '-q', '-t', tag, '-f', str(dockerfile), str(cls.build), timeout=600)
        return tag

    def setUp(self):
        type(self).sequence += 1
        self.suffix = '%s-%d' % (secrets.token_hex(3), self.sequence)
        self.project = 'zd-n7-' + self.suffix
        self.network = self.project + '-net'
        self.pgvol = self.project + '-pgdata'
        self.filevol = self.project + '-filedata'
        self.root = Path(tempfile.mkdtemp(prefix='zd-n7-test-'))
        self.addCleanup(shutil.rmtree, str(self.root), True)
        self.web_port, self.server_port, self.sync_port = free_port(), free_port(), free_port()
        self.install = self.root / 'install'
        (self.install / 'deploy').mkdir(parents=True)
        self.state_dir = self.root / 'state'
        self.state_dir.mkdir()
        (self.state_dir / 'proxy')
        self.docker_config = self.root / 'docker'
        self.docker_config.mkdir()
        slots_text = (ROOT / 'deploy/compose.slots.yml').read_text()
        runtime_text = (ROOT / 'deploy/compose.runtime.yml').read_text()
        for text_name in ('slots', 'runtime'):
            text = slots_text if text_name == 'slots' else runtime_text
            text = text.replace('name: moss_pgdata', 'name: ' + self.pgvol)
            text = text.replace('name: moss_filedata', 'name: ' + self.filevol)
            text = text.replace('name: moss_default', 'name: ' + self.network)
            if text_name == 'slots':
                text = text.replace('127.0.0.1:3001:3001', '127.0.0.1:%d:3001' % self.web_port)
                text = text.replace('127.0.0.1:8080:8080', '127.0.0.1:%d:8080' % self.server_port)
                text = text.replace('127.0.0.1:1234:1234', '127.0.0.1:%d:1234' % self.sync_port)
                (self.install / 'deploy/compose.slots.yml').write_text(text)
            else:
                text = text.replace('127.0.0.1:3001:3000', '127.0.0.1:%d:3000' % self.web_port)
                text = text.replace('127.0.0.1:8080:8080', '127.0.0.1:%d:8080' % self.server_port)
                text = text.replace('127.0.0.1:1234:1234', '127.0.0.1:%d:1234' % self.sync_port)
                (self.install / 'deploy/compose.runtime.yml').write_text(text)
        (self.install / 'app.env').write_text(
            'POSTGRES_USER=mossuser\nPOSTGRES_PASSWORD=pw\nPOSTGRES_DB=moss\n'
            'JWT_SECRET=secret\nGOOGLE_CLIENT_ID=id\nALLOWED_ORIGINS=http://127.0.0.1\n'
            'SYNC_INTERNAL_SECRET=internal\nPUBLIC_BASE_URL=https://moss.test\nMOSS_TERMS_VERSION=v1\n')
        docker('network', 'create', self.network)
        docker('volume', 'create', self.pgvol)
        docker('volume', 'create', self.filevol)
        self.addCleanup(self.cleanup_resources)
        self.start_postgres()
        self.config_path = self.root / 'config.json'
        self.config = {'repository': release.REPOSITORY, 'project': self.project,
                       'install_dir': str(self.install), 'state_dir': str(self.state_dir),
                       'backup_dir': str(self.root / 'backups'), 'app_env': str(self.install / 'app.env'),
                       'docker_config': str(self.docker_config), 'public_config': PUBLIC,
                       'topology': None, 'minimum_free_bytes': 0, 'file_volume': self.filevol,
                       'sync_ready_timeout_seconds': 20}
        self.store = slots_agent_store(self.root)
        self.image_map = {}
        self.old_images = self.images('a' * 40, {'web': 'web-old', 'server': 'server-old', 'sync': 'sync-old'})
        self.new_images = self.images('b' * 40, {'web': 'web-new', 'server': 'server-new', 'sync': 'sync-new'})
        self.old = manifest('a' * 40, self.old_images, self.images('9' * 40, {'web': 'web-old', 'server': 'server-old', 'sync': 'sync-old'}))
        self.new = manifest('b' * 40, self.new_images, self.old_images)

    def images(self, sha, spec):
        result = {}
        for service in SERVICES:
            reference = ref(service, '%s-%s' % (spec[service], sha))
            result[service] = reference
            self.image_map[reference] = self.tags[spec[service]]
        return result

    def cleanup_resources(self):
        ids = docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project).split()
        if ids:
            subprocess.run(['docker', 'rm', '-f', '-v', *ids], capture_output=True, timeout=120)
        subprocess.run(['docker', 'volume', 'rm', '-f', self.pgvol, self.filevol],
                       capture_output=True, timeout=60)
        subprocess.run(['docker', 'network', 'rm', self.network], capture_output=True, timeout=60)

    def start_postgres(self):
        docker('run', '-d', '--name', self.project + '-postgres', '--network', self.network,
               '--network-alias', 'postgres',
               '--label', 'com.docker.compose.project=' + self.project,
               '--label', 'com.docker.compose.service=postgres',
               '-v', self.pgvol + ':/var/lib/postgresql',
               '-e', 'POSTGRES_USER=mossuser', '-e', 'POSTGRES_PASSWORD=pw',
               '-e', 'POSTGRES_DB=moss', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
               'postgres:18-alpine')
        deadline = time.time() + 120
        while True:
            logs = subprocess.run(['docker', 'logs', self.project + '-postgres'],
                                  capture_output=True, timeout=30)
            init_done = b'PostgreSQL init process complete' in logs.stdout + logs.stderr
            result = subprocess.run(['docker', 'exec', self.project + '-postgres',
                                     'pg_isready', '-U', 'mossuser', '-d', 'moss'],
                                    capture_output=True, timeout=30)
            if init_done and result.returncode == 0:
                break
            if time.time() > deadline:
                raise AssertionError('fixture postgres not ready')
            time.sleep(0.3)
        sql = ("CREATE TABLE flyway_schema_history (installed_rank integer PRIMARY KEY, "
               "version varchar(50), checksum integer, success boolean NOT NULL);"
               "INSERT INTO flyway_schema_history VALUES (1, '1', 1, true);")
        subprocess.run(['docker', 'exec', '-i', self.project + '-postgres', 'psql', '-X', '-q',
                        '-v', 'ON_ERROR_STOP=1', '-U', 'mossuser', '-d', 'moss'],
                       input=sql.encode(), check=True, timeout=60)

    def save_state(self, current, paused=False):
        self.store.save({'current': current, 'previous': None, 'attempts': {}, 'reports': [],
                         'active': None, 'paused': paused,
                         'current_migrations_sha256': release.digest(HEAD),
                         'current_evidence': {'kept': True}})

    def runtime(self, mode='none', main_sha=None):
        config = dict(self.config)
        config['_web_port'] = self.web_port
        config['_server_port'] = self.server_port
        config['_sync_port'] = self.sync_port
        rt = HarnessRuntime(config, self.image_map, mode)
        rt.main_value = main_sha or self.new['sha']
        return rt

    def start_slot_stack(self, rt, current):
        proxy.initialize(rt.slots_dir, {'web': 'a', 'server': 'a', 'sync': 'a'})
        rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', 'proxy', release=current)
        rt.start_slot('server', 'a', current, 60)
        rt.start_slot('web', 'a', current, 60)
        rt.start_slot('sync', 'a', current, 60)
        rt.wait_sync_state(rt.slot_container('sync', 'a'), current, 'ready')
        self.wait_proxy(current)
        self.config['topology'] = rt.topology()
        rt.config['topology'] = self.config['topology']
        self.save_state(current)

    def wait_proxy(self, version, timeout=20):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                body = json.loads(urllib.request.urlopen(
                    'http://127.0.0.1:%d/' % self.web_port, timeout=2).read().decode())
                if body.get('sha') == version['sha']:
                    return
            except Exception:
                pass
            time.sleep(0.1)
        raise AssertionError('proxy never served ' + version['sha'])

    def apply_with_probe(self, rt, ident, manifest_value):
        probe = Probe(['http://127.0.0.1:%d/' % self.web_port,
                       'http://127.0.0.1:%d/health' % self.server_port])
        probe.start()
        try:
            slots.apply_slots(self.store, rt, ident, manifest_value)
        finally:
            time.sleep(0.3)
            probe.stop_event.set()
            probe.join(timeout=5)
        return probe

    def attempt(self, ident):
        return self.store.read()['attempts'][str(ident)]

    def running_ids(self, labels):
        result = {}
        for label in labels:
            ids = docker('ps', '-q', '--filter', 'label=com.docker.compose.project=' + self.project,
                         '--filter', 'label=com.docker.compose.service=' + label).split()
            result[label] = ids
        return result

    def test_normal_rotation(self):
        rt = self.runtime('none')
        self.start_slot_stack(rt, self.old)
        probe = self.apply_with_probe(rt, 1, self.new)
        attempt = self.attempt(1)
        self.assertEqual(attempt['outcome'], 'success')
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertGreater(probe.requests, 5)
        self.assertEqual(set(attempt['phases']), {'prepare', 'backup', 'candidates', 'switch', 'sync', 'smoke', 'retire'})
        self.assertEqual(self.store.read()['current'], self.new)
        self.assertEqual(rt.active_slots(), {'web': 'b', 'server': 'b', 'sync': 'b'})
        for name in (proxy.CONFIG_NAME, proxy.ACTIVE_NAME):
            self.assertEqual((rt.slots_dir / name).stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.running_ids(['server-a', 'web-a', 'sync-a']),
                         {'server-a': [], 'web-a': [], 'sync-a': []})
        self.assertTrue(self.running_ids(['server-b', 'web-b', 'sync-b']))

    def test_new_server_will_not_start(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        bad = manifest('b' * 40, dict(self.new_images, server=self.images('b' * 40, {
            'web': 'web-new', 'server': 'server-fail', 'sync': 'sync-new'})['server']),
            self.old_images)
        probe = self.apply_with_probe(rt, 2, bad)
        attempt = self.attempt(2)
        self.assertEqual(attempt['outcome'], 'failure')
        self.assertEqual(attempt['failure']['phase'], 'candidates')
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(rt.observe_state(self.old)['state'], 'serving')
        self.assertEqual(self.store.read()['current'], self.old)

    def test_new_web_will_not_start(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        bad = manifest('b' * 40, dict(self.new_images, web=self.images('b' * 40, {
            'web': 'web-fail', 'server': 'server-new', 'sync': 'sync-new'})['web']), self.old_images)
        probe = self.apply_with_probe(rt, 3, bad)
        attempt = self.attempt(3)
        self.assertEqual(attempt['outcome'], 'failure')
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(rt.observe_state(self.old)['state'], 'serving')

    def test_smoke_failure_rolls_back(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        rt.smoke_fail_once.add(self.new['sha'])
        probe = self.apply_with_probe(rt, 4, self.new)
        attempt = self.attempt(4)
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(rt.observe_state(self.old)['state'], 'serving')
        self.assertEqual(self.running_ids(['web-b', 'server-b', 'sync-b']),
                         {'web-b': [], 'server-b': [], 'sync-b': []})
        self.assertTrue(self.running_ids(['web-a', 'server-a', 'sync-a']))

    def test_sync_save_failure_restores_old(self):
        old = manifest('a' * 40, self.images('a' * 40, {
            'web': 'web-old', 'server': 'server-old', 'sync': 'sync-savefail'}),
            self.images('9' * 40, {'web': 'web-old', 'server': 'server-old', 'sync': 'sync-old'}))
        self.old = old
        self.new = manifest('b' * 40, self.new_images, old['images'])
        rt = self.runtime('online')
        self.start_slot_stack(rt, old)
        probe = self.apply_with_probe(rt, 5, self.new)
        attempt = self.attempt(5)
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(rt.observe_state(old)['state'], 'serving')
        self.assertEqual(self.running_ids(['web-b', 'server-b', 'sync-b']),
                         {'web-b': [], 'server-b': [], 'sync-b': []})

    def test_web_only_keeps_server_and_sync(self):
        rt = self.runtime('none', main_sha='c' * 40)
        self.start_slot_stack(rt, self.old)
        before = self.running_ids(['server-a', 'sync-a'])
        web_only = {'version': 1, 'repository': release.REPOSITORY, 'environment': 'production',
                    'sha': 'c' * 40, 'platform': 'linux/amd64', 'runtime_contract': 1,
                    'config_sha256': 'b' * 64, 'run_id': 2, 'run_attempt': 1,
                    'images': dict(self.old_images, web=self.new_images['web']),
                    'baseline': dict(self.old_images), 'kind': 'web',
                    'baseline_sha': self.old['sha'],
                    'service_shas': {'web': 'c' * 40, 'server': 'a' * 40, 'sync': 'a' * 40}}
        probe = self.apply_with_probe(rt, 6, web_only)
        attempt = self.attempt(6)
        self.assertEqual(attempt['outcome'], 'success')
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'b', 'server': 'a', 'sync': 'a'})
        after = self.running_ids(['server-a', 'sync-a'])
        self.assertEqual(before, after)
        self.assertEqual(probe.requests > 0, True)

    def start_legacy(self, rt, current):
        rt.legacy_mode = True
        rt.current = current
        for service in ('server', 'sync', 'web'):
            rt.compose('up', '-d', '--no-build', '--no-deps', '--pull', 'never', service,
                       release=current, timeout=120)
            cid = docker('ps', '-q', '--filter', 'label=com.docker.compose.project=' + self.project,
                         '--filter', 'label=com.docker.compose.service=' + service).strip()
            rt.wait_healthy(cid, timeout=20)
        # Legacy sync cannot be probed through the internal port directly here; it holds the lock.
        deadline = time.time() + 20
        while time.time() < deadline:
            if rt.sync_holds_lock():
                break
            time.sleep(0.2)
        self.config['topology'] = slots.Runtime.topology(rt)
        rt.config['topology'] = self.config['topology']
        rt.legacy_mode = False
        self.wait_legacy(current)
        self.save_state(current, paused=True)

    def wait_legacy(self, current, timeout=20):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                body = json.loads(urllib.request.urlopen(
                    'http://127.0.0.1:%d/' % self.web_port, timeout=2).read().decode())
                if body.get('sha') == current['sha']:
                    return
            except Exception:
                pass
            time.sleep(0.1)
        raise AssertionError('legacy stack did not serve')

    def write_config_file(self):
        self.config_path.write_text(json.dumps({
            'repository': release.REPOSITORY, 'project': self.project,
            'install_dir': str(self.install), 'state_dir': str(self.state_dir),
            'backup_dir': str(self.root / 'backups'), 'app_env': str(self.install / 'app.env'),
            'docker_config': str(self.docker_config), 'public_config': PUBLIC,
            'topology': self.config['topology'], 'minimum_free_bytes': 0,
            'file_volume': self.filevol}))

    def test_adopt_slots_success(self):
        rt = self.runtime('none')
        self.start_legacy(rt, self.old)
        state = self.store.read()
        state['previous'] = {'keep': True}
        self.store.save(state)
        self.write_config_file()
        before = self.running_ids(['web', 'server', 'sync'])
        self.assertTrue(all(before.values()))
        slots.adopt(self.store, rt, str(self.config_path))
        self.assertEqual(self.running_ids(['web', 'server', 'sync']),
                         {'web': [], 'server': [], 'sync': []})
        self.assertTrue(all(self.running_ids(['web-a', 'server-a', 'sync-a']).values()))
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        config = json.loads(self.config_path.read_text())
        self.assertEqual(config['layout'], 'slots')
        self.assertEqual(config['topology'], rt.topology())
        final = self.store.read()
        self.assertIsNone(final['active'])
        self.assertIsNone(final['previous'])
        self.assertTrue(final['paused'])
        body = json.loads(urllib.request.urlopen(
            'http://127.0.0.1:%d/' % self.web_port, timeout=5).read().decode())
        self.assertEqual(body.get('sha'), self.old['sha'])

    def test_adopt_slots_refuses_without_leader_lock(self):
        rt = self.runtime('none')
        self.start_legacy(rt, self.old)
        self.write_config_file()
        sync_id = self.running_ids(['sync'])['sync'][0]
        subprocess.run(['docker', 'stop', '-t', '90', sync_id], capture_output=True, timeout=120)
        deadline = time.time() + 20
        while time.time() < deadline and rt.sync_holds_lock():
            time.sleep(0.2)
        self.assertFalse(rt.sync_holds_lock())
        with self.assertRaises(Rejected):
            slots.adopt(self.store, rt, str(self.config_path))
        self.assertFalse((self.state_dir / 'proxy' / proxy.ACTIVE_NAME).exists())
        config = json.loads(self.config_path.read_text())
        self.assertNotIn('layout', config)
        self.assertTrue(self.running_ids(['web'])['web'])
        self.assertTrue(self.running_ids(['server'])['server'])
        self.assertEqual(self.store.read()['active'], None)

    def test_smoke_rollback_remove_web_b_failure_keeps_service(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        rt.smoke_fail_once.add(self.new['sha'])
        rt.fail_remove_services = {'web-b'}
        probe = self.apply_with_probe(rt, 7, self.new)
        attempt = self.attempt(7)
        self.assertEqual((attempt['outcome'], attempt['rollback']), ('failure', 'succeeded'))
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(rt.observe_state(self.old)['state'], 'serving')
        existing = docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + self.project,
                          '--filter', 'label=com.docker.compose.service=web-b').split()
        self.assertTrue(existing)

    def test_proxy_rollback_reload_failure_keeps_every_container(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        rt.smoke_fail_once.add(self.new['sha'])
        rt.fail_proxy_after_smoke = True
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.5):
            probe = self.apply_with_probe(rt, 8, self.new)
        attempt = self.attempt(8)
        self.assertEqual(attempt['outcome'], 'error')
        self.assertTrue(self.store.read()['paused'])
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertTrue(all(self.running_ids(['web-a', 'server-a', 'web-b', 'server-b', 'sync-b']).values()))
        self.assertEqual(self.running_ids(['sync-a'])['sync-a'], [])

    def test_nginx_conf_replace_crash_recover_and_proxy_restart(self):
        rt = self.runtime('online')
        self.start_slot_stack(rt, self.old)
        (rt.slots_dir / proxy.CONFIG_NAME).write_text(
            proxy.render({'web': 'b', 'server': 'b', 'sync': 'b'}))
        state = self.store.read()
        state['active'] = {'id': 42, 'phase': 'candidates', 'kind': 'full', 'manifest': self.new,
                           'requested': self.new['sha'], 'phases': {},
                           'evidence_migrations': {'baseline': release.digest(HEAD),
                                                   'candidate': release.digest(HEAD)},
                           'slots': {'web': 'a', 'server': 'a', 'sync': 'a'}}
        self.store.save(state)
        probe = Probe(['http://127.0.0.1:%d/' % self.web_port,
                       'http://127.0.0.1:%d/health' % self.server_port])
        probe.start()
        try:
            slots.recover_slots(self.store, rt)
            time.sleep(0.3)
        finally:
            probe.stop_event.set()
            probe.join(timeout=5)
        self.assertEqual(probe.failures, 0, probe.errors)
        self.assertEqual(self.attempt(42)['outcome'], 'failure')
        self.assertEqual(rt.active_slots(), {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual((rt.slots_dir / proxy.CONFIG_NAME).read_text(),
                         proxy.render({'web': 'a', 'server': 'a', 'sync': 'a'}))
        docker('restart', rt.proxy_container_id())
        deadline = time.time() + 20
        served = False
        while time.time() < deadline:
            try:
                body = json.loads(urllib.request.urlopen(
                    'http://127.0.0.1:%d/' % self.web_port, timeout=2).read().decode())
                health = json.loads(urllib.request.urlopen(
                    'http://127.0.0.1:%d/health' % self.server_port, timeout=2).read().decode())
                if body.get('sha') == self.old['sha'] and health.get('sha') == self.old['sha']:
                    served = True
                    break
            except Exception:
                pass
            time.sleep(0.2)
        self.assertTrue(served)
        after = Probe(['http://127.0.0.1:%d/' % self.web_port,
                       'http://127.0.0.1:%d/health' % self.server_port])
        after.start()
        time.sleep(0.8)
        after.stop_event.set()
        after.join(timeout=5)
        self.assertEqual(after.failures, 0, after.errors)

    def test_adopt_slots_resumes_after_crash_before_config(self):
        rt = self.runtime('none')
        self.start_legacy(rt, self.old)
        self.write_config_file()
        with mock.patch.object(slots, '_update_config', side_effect=Crash('power loss')):
            with self.assertRaises(Crash):
                slots.adopt(self.store, rt, str(self.config_path))
        self.assertNotIn('layout', json.loads(self.config_path.read_text()))
        deploy_agent.recover(self.store, object())
        state = self.store.read()
        self.assertIsNone(state['active'])
        self.assertTrue(state['paused'])
        attempt = state['attempts'][str(max(int(k) for k in state['attempts']))]
        self.assertEqual(attempt['failure']['code'], 'interrupted')
        body = json.loads(urllib.request.urlopen(
            'http://127.0.0.1:%d/' % self.web_port, timeout=5).read().decode())
        self.assertEqual(body.get('sha'), self.old['sha'])
        identity = slots.adopt(self.store, rt, str(self.config_path))
        self.assertTrue(identity)
        self.assertEqual(json.loads(self.config_path.read_text())['layout'], 'slots')
        final = self.store.read()
        self.assertIsNone(final['active'])
        self.assertIsNone(final['previous'])
        self.assertTrue(final['paused'])
        body = json.loads(urllib.request.urlopen(
            'http://127.0.0.1:%d/' % self.web_port, timeout=5).read().decode())
        self.assertEqual(body.get('sha'), self.old['sha'])

    def test_adopt_slots_failure_restores_legacy(self):
        rt = self.runtime('none')
        self.start_legacy(rt, self.old)
        self.write_config_file()
        rt.smoke_fail_once.add(self.old['sha'])
        with self.assertRaises(RuntimeError):
            slots.adopt(self.store, rt, str(self.config_path))
        self.assertFalse((self.state_dir / 'proxy' / proxy.ACTIVE_NAME).exists())
        config = json.loads(self.config_path.read_text())
        self.assertNotIn('layout', config)
        self.assertTrue(all(self.running_ids(['web', 'server', 'sync']).values()))
        self.assertEqual(self.running_ids(['web-a', 'server-a', 'sync-a']),
                         {'web-a': [], 'server-a': [], 'sync-a': []})
        self.assertIsNone(self.store.read()['active'])
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                body = json.loads(urllib.request.urlopen(
                    'http://127.0.0.1:%d/' % self.web_port, timeout=2).read().decode())
                if body.get('sha') == self.old['sha']:
                    break
            except Exception:
                pass
            time.sleep(0.1)
        self.assertEqual(body.get('sha'), self.old['sha'])


def slots_agent_store(root):
    spec = __import__('importlib.util').util.spec_from_file_location(
        'agent_slots_docker', Path(__file__).resolve().parents[1] / 'agent.py')
    module = __import__('importlib.util').util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Store(root / 'state')


if __name__ == '__main__':
    unittest.main()
