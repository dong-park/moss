import base64
from http.client import HTTPConnection, HTTPException
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1]
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(SCRIPTS))
import proxy
from release import Rejected

REQUIRED = os.environ.get('MOSS_DEPLOY_DOCKER_TESTS') == 'required'
SLOTS_COMPOSE = ROOT / 'deploy/compose.slots.yml'
RUNTIME_COMPOSE = ROOT / 'deploy/compose.runtime.yml'
CHECKED_IN = ROOT / 'deploy/proxy'
FAKE_APP = r'''
import base64, hashlib, json, os, signal, socket, threading, time

NAME = os.environ['NAME']
ROLE = os.environ['ROLE']
PORTS = [int(p) for p in os.environ['PORTS'].split(',')]
POST_LOG = os.environ.get('POST_LOG', '')
LOCK = threading.Lock()
IDLE = threading.Condition(LOCK)
LISTENERS = []
ACTIVE = 0
STOPPING = False


def log_post(value):
    if not POST_LOG:
        return
    with LOCK:
        with open(POST_LOG, 'a') as handle:
            handle.write(value + '\n')
            handle.flush()


def on_term(signum, frame):
    global STOPPING
    STOPPING = True
    for listener in LISTENERS:
        try:
            listener.close()
        except OSError:
            pass


def read_until(sock, marker):
    data = b''
    while marker not in data:
        chunk = sock.recv(65536)
        if not chunk:
            raise OSError('closed')
        data += chunk
        if len(data) > 1 << 20:
            raise OSError('header too large')
    return data


def respond(sock, status, body):
    payload = body.encode() if isinstance(body, str) else body
    head = ('HTTP/1.1 %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n'
            'Connection: close\r\n\r\n' % (status, len(payload))).encode()
    sock.sendall(head + payload)


def read_exact(sock, count):
    data = b''
    while len(data) < count:
        chunk = sock.recv(count - len(data))
        if not chunk:
            return None
        data += chunk
    return data


def read_frame(sock):
    head = read_exact(sock, 2)
    if head is None:
        return None
    opcode = head[0] & 0x0F
    masked = head[1] & 0x80
    length = head[1] & 0x7F
    if length == 126:
        extra = read_exact(sock, 2)
        if extra is None:
            return None
        length = int.from_bytes(extra, 'big')
    elif length == 127:
        extra = read_exact(sock, 8)
        if extra is None:
            return None
        length = int.from_bytes(extra, 'big')
    mask = read_exact(sock, 4) if masked else b'\x00\x00\x00\x00'
    if mask is None:
        return None
    payload = read_exact(sock, length) if length else b''
    if payload is None:
        return None
    if masked:
        payload = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
    return opcode, payload


def send_frame(sock, opcode, payload):
    head = bytearray([0x80 | opcode])
    size = len(payload)
    if size < 126:
        head.append(size)
    elif size < 65536:
        head.append(126)
        head += size.to_bytes(2, 'big')
    else:
        head.append(127)
        head += size.to_bytes(8, 'big')
    sock.sendall(bytes(head) + payload)


def websocket(sock, headers):
    key = headers.get('sec-websocket-key', '')
    accept = base64.b64encode(hashlib.sha1(
        (key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
    sock.sendall(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n'
                  'Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' % accept).encode())
    while True:
        frame = read_frame(sock)
        if frame is None:
            return
        opcode, payload = frame
        if opcode == 8:
            send_frame(sock, 8, payload)
            return
        if opcode == 9:
            send_frame(sock, 10, payload)
        elif opcode == 1:
            send_frame(sock, 1, payload)


def handle(conn):
    global ACTIVE
    with IDLE:
        ACTIVE += 1
    try:
        conn.settimeout(60)
        data = read_until(conn, b'\r\n\r\n')
        head, rest = data.split(b'\r\n\r\n', 1)
        lines = head.decode('latin-1').split('\r\n')
        method, target, _ = lines[0].split(' ', 2)
        headers = {}
        for line in lines[1:]:
            if ':' in line:
                key, value = line.split(':', 1)
                headers[key.strip().lower()] = value.strip()
        path = target.split('?', 1)[0]
        query = target.split('?', 1)[1] if '?' in target else ''
        if path == '/ws' and headers.get('upgrade', '').lower() == 'websocket':
            websocket(conn, headers)
            return
        length = int(headers.get('content-length', '0') or '0')
        if path == '/upload':
            got = len(rest)
            while got < length:
                chunk = conn.recv(min(65536, length - got))
                if not chunk:
                    break
                got += len(chunk)
            respond(conn, '200 OK', json.dumps({'slot': NAME, 'bytes': got}))
            return
        body = rest
        while len(body) < length:
            chunk = conn.recv(min(65536, length - len(body)))
            if not chunk:
                break
            body += chunk
        if path in ('/whoami', '/ready'):
            respond(conn, '200 OK', json.dumps({'slot': NAME, 'role': ROLE}))
        elif path == '/headers':
            respond(conn, '200 OK', json.dumps({'slot': NAME, 'headers': headers}))
        elif path == '/slow':
            ms = 2000
            for part in query.split('&'):
                if part.startswith('ms='):
                    ms = int(part[3:])
            time.sleep(ms / 1000.0)
            respond(conn, '200 OK', json.dumps({'slot': NAME, 'ms': ms}))
        elif path == '/echo':
            value = body.decode('utf-8', 'replace')
            log_post(value)
            respond(conn, '200 OK', json.dumps({'slot': NAME, 'id': value}))
        elif path == '/sse':
            conn.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n'
                         b'Cache-Control: no-cache\r\nTransfer-Encoding: chunked\r\n'
                         b'Connection: close\r\n\r\n')
            index = 0
            while not STOPPING and index < 4000:
                event = ('data: {"slot":"%s","n":%d}\n\n' % (NAME, index)).encode()
                try:
                    conn.sendall(b'%x\r\n' % len(event) + event + b'\r\n')
                except OSError:
                    break
                index += 1
                time.sleep(0.25)
        else:
            respond(conn, '404 Not Found', json.dumps({'slot': NAME}))
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass
        with IDLE:
            ACTIVE -= 1
            IDLE.notify_all()


def serve(listener):
    while not STOPPING:
        try:
            conn, _ = listener.accept()
        except OSError:
            return
        threading.Thread(target=handle, args=(conn,), daemon=True).start()


for port in PORTS:
    listener = socket.socket()
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(('0.0.0.0', port))
    listener.listen(256)
    LISTENERS.append(listener)

signal.signal(signal.SIGTERM, on_term)
signal.signal(signal.SIGINT, on_term)
for listener in LISTENERS:
    threading.Thread(target=serve, args=(listener,), daemon=True).start()
while not STOPPING:
    time.sleep(0.1)
deadline = time.time() + 80
with IDLE:
    while ACTIVE > 0 and time.time() < deadline:
        IDLE.wait(0.05)
'''


def docker_available():
    if shutil.which('docker') is None:
        return False
    try:
        result = subprocess.run(['docker', 'version', '--format', '{{.Server.Version}}'],
                                capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and bool(result.stdout.strip())


def write_initial_state(directory, active):
    (directory / proxy.ACTIVE_NAME).write_text(
        json.dumps(active, sort_keys=True, separators=(',', ':')) + '\n')
    (directory / proxy.CONFIG_NAME).write_text(proxy.render(active))


def proxy_image():
    match = re.search(r'^\s+image: (nginx:\S+@sha256:[0-9a-f]{64})\s*$',
                      SLOTS_COMPOSE.read_text(), re.M)
    if match is None:
        raise AssertionError('pinned nginx image missing from compose.slots.yml')
    return match.group(1)


def http(port, method, path, headers=None, body=None, timeout=20):
    conn = HTTPConnection('127.0.0.1', port, timeout=timeout)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        return response.status, response.read()
    finally:
        conn.close()


def http_json(port, path, timeout=20):
    status, data = http(port, 'GET', path, timeout=timeout)
    return status, json.loads(data.decode())


def wait_http(port, path, predicate, timeout=15.0, interval=0.05):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            status, body = http_json(port, path, timeout=5)
            last = (status, body)
            if predicate(status, body):
                return body
        except (OSError, ValueError, HTTPException):
            pass
        time.sleep(interval)
    raise AssertionError('port %d %s never matched: %r' % (port, path, last))


class OtherSlotsTest(unittest.TestCase):
    def test_other(self):
        self.assertEqual(proxy.other('a'), 'b')
        self.assertEqual(proxy.other('b'), 'a')
        for bad in ('c', '', None, 'A'):
            with self.assertRaises(Rejected):
                proxy.other(bad)


class ReadActiveTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix='zd-n5-active-'))
        self.addCleanup(shutil.rmtree, str(self.dir), True)

    def write(self, text):
        (self.dir / proxy.ACTIVE_NAME).write_text(text)

    def test_valid(self):
        self.write('{"web":"b","server":"a","sync":"b"}')
        self.assertEqual(proxy.read_active(self.dir), {'web': 'b', 'server': 'a', 'sync': 'b'})

    def test_rejects_missing_and_wrong(self):
        with self.assertRaises(Rejected):
            proxy.read_active(self.dir)
        bad = ['', 'not json', '[]', '{}', '{"web":"a","server":"a"}',
               '{"web":"a","server":"a","sync":"a","x":"a"}',
               '{"web":"c","server":"a","sync":"a"}',
               '{"web":1,"server":"a","sync":"a"}',
               '{"web":"a","server":"a","sync":null}']
        for text in bad:
            with self.subTest(text=text):
                self.write(text)
                with self.assertRaises(Rejected):
                    proxy.read_active(self.dir)


class RenderTest(unittest.TestCase):
    def test_routes_follow_active(self):
        config = proxy.render({'web': 'b', 'server': 'a', 'sync': 'b'})
        self.assertIn('set $moss_target web-b:3000;', config)
        self.assertIn('set $moss_target server-a:8080;', config)
        self.assertIn('set $moss_target sync-b:1234;', config)
        self.assertIn('set $moss_target sync-b:1235;', config)
        for service in ('web', 'server', 'sync'):
            for slot in proxy.SLOTS:
                name = '%s-%s:' % (service, slot)
                if (service, slot) not in (('web', 'b'), ('server', 'a'), ('sync', 'b')):
                    self.assertNotIn(name, config)
        for port in (3001, 3000, 8080, 1234, 1235):
            self.assertIn('listen %d;' % port, config)

    def test_dynamic_resolution_and_streaming(self):
        config = proxy.render({'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertIn('resolver 127.0.0.11 valid=1s', config)
        self.assertIn('proxy_pass http://$moss_target;', config)
        self.assertIn('proxy_http_version 1.1;', config)
        self.assertIn('proxy_set_header Upgrade $http_upgrade;', config)
        self.assertIn('proxy_set_header Connection $moss_connection;', config)
        self.assertIn('proxy_buffering off;', config)
        self.assertIn('proxy_request_buffering off;', config)
        self.assertIn('client_max_body_size 0;', config)
        self.assertIn('proxy_read_timeout 1h;', config)
        self.assertIn('proxy_send_timeout 1h;', config)
        self.assertIn('proxy_next_upstream off;', config)
        self.assertNotIn('worker_shutdown_timeout', config)
        self.assertEqual(config.count('proxy_pass '), len(proxy.ROUTES))
        self.assertIsNone(re.search(r'^\s*upstream\s', config, re.M))

    def test_forwards_client_headers_untouched(self):
        config = proxy.render({'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertIn('proxy_set_header Host $http_host;', config)
        lowered = config.lower()
        self.assertNotIn('x-forwarded', lowered)
        self.assertNotIn('x-real-ip', lowered)
        self.assertNotIn('real_ip', lowered)

    def test_logs_hide_request_paths(self):
        config = proxy.render({'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertIn('access_log off;', config)
        self.assertIn('error_log /var/log/nginx/error.log crit;', config)
        self.assertNotIn('notice', config)
        self.assertNotIn('access_log /var/log/nginx/access.log', config)

    def test_fingerprint_endpoint_is_loopback_only(self):
        active = {'web': 'b', 'server': 'a', 'sync': 'a'}
        config = proxy.render(active)
        fingerprint = proxy._fingerprint(active)
        self.assertRegex(fingerprint, r'^[0-9a-f]{32,}$')
        self.assertIn('listen 127.0.0.1:%d;' % proxy.FINGERPRINT_PORT, config)
        self.assertIn('location = %s {' % proxy.HEALTH_PATH, config)
        self.assertIn('return 200 "%s";' % fingerprint, config)
        self.assertNotEqual(fingerprint, proxy._fingerprint({'web': 'a', 'server': 'a', 'sync': 'a'}))
        self.assertNotIn('listen %d;' % proxy.FINGERPRINT_PORT, config)

    def test_rejects_bad_active(self):
        for bad in (None, [], {}, {'web': 'a'}, {'web': 'a', 'server': 'a', 'sync': 'c'}):
            with self.assertRaises(Rejected):
                proxy.render(bad)


def config_fingerprint(text):
    match = re.search(r'return 200 "([0-9a-f]+)";', text)
    if match is None:
        raise AssertionError('fingerprint missing from rendered config')
    return match.group(1)


class FakeNginx:
    """Simulates nginx: -t checks, reload loads the live file, probe answers the loaded fingerprint."""

    def __init__(self, directory, active):
        self.directory = directory
        self.loaded = proxy._fingerprint(active)
        self.calls = []
        self.fail_test = False
        self.fail_reload = False
        self.stale_reload = False
        self.probe_delay = 0
        self.probe_calls = 0

    def run(self, args):
        self.calls.append(list(args))
        if args[0] == 'sh':
            self.probe_calls += 1
            if self.probe_calls < self.probe_delay:
                return 1
            expected = args[2].rstrip().split()[-1]
            return 0 if self.loaded == expected else 1
        if '-t' in args:
            return 1 if self.fail_test else 0
        if 'reload' in args:
            if self.fail_reload:
                return 1
            if not self.stale_reload:
                self.loaded = config_fingerprint((self.directory / proxy.CONFIG_NAME).read_text())
            return 0
        raise AssertionError('unexpected command %r' % (args,))

    def probes(self):
        return [call for call in self.calls if call[0] == 'sh']

    def reloads(self):
        return [call for call in self.calls if 'reload' in call]


class SwitchTest(unittest.TestCase):
    OLD = {'web': 'a', 'server': 'a', 'sync': 'a'}

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix='zd-n5-switch-'))
        self.addCleanup(shutil.rmtree, str(self.dir), True)
        proxy.initialize(self.dir, self.OLD)
        self.nginx = FakeNginx(self.dir, self.OLD)

    def test_success_installs_and_reloads(self):
        target = proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        new = {'web': 'b', 'server': 'a', 'sync': 'a'}
        self.assertEqual(target, new)
        self.assertEqual(proxy.read_active(self.dir), new)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(new))
        self.assertFalse(self.dir.joinpath(proxy.SIDE_NAME).exists())
        self.assertEqual(self.nginx.calls, [
            ['nginx', '-t', '-c', '/etc/nginx/moss/nginx.conf.new'],
            ['nginx', '-s', 'reload', '-c', '/etc/nginx/moss/nginx.conf'],
            ['sh', '-c', 'wget -q -O - http://127.0.0.1:%d%s | grep -q %s' % (
                proxy.FINGERPRINT_PORT, proxy.HEALTH_PATH, proxy._fingerprint(new))],
        ])
        self.assertEqual(self.nginx.loaded, proxy._fingerprint(new))

    def test_waits_for_new_fingerprint_before_returning(self):
        self.nginx.probe_delay = 3
        target = proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        self.assertEqual(self.nginx.probe_calls, 3)
        self.assertEqual(self.nginx.loaded, proxy._fingerprint(target))

    def test_fsyncs_side_file_and_directory(self):
        real = os.fsync
        seen = []

        def spy(fd):
            seen.append(fd)
            return real(fd)
        with mock.patch.object(proxy.os, 'fsync', side_effect=spy):
            proxy.switch(self.dir, {'server': 'b'}, self.nginx.run)
        self.assertGreaterEqual(len(seen), 4)

    def test_rejected_config_leaves_old_state(self):
        old_config = self.dir.joinpath(proxy.CONFIG_NAME).read_text()
        self.nginx.fail_test = True
        with self.assertRaises(Rejected):
            proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), old_config)
        self.assertFalse(self.dir.joinpath(proxy.SIDE_NAME).exists())
        self.assertEqual(self.nginx.calls, [['nginx', '-t', '-c', '/etc/nginx/moss/nginx.conf.new']])

    def test_rejected_when_run_raises(self):
        def run(args):
            raise RuntimeError('docker exec failed')
        with self.assertRaises(Rejected):
            proxy.switch(self.dir, {'web': 'b'}, run)
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(self.OLD))

    def test_rejected_changes_touch_nothing(self):
        for bad in ('web-b', {'web': 'c'}, {'sync': 'c'}, {'db': 'a'}, {'web': None}, [('web', 'b')]):
            with self.subTest(changes=bad):
                with self.assertRaises(Rejected):
                    proxy.switch(self.dir, bad, self.nginx.run)
        self.assertEqual(self.nginx.calls, [])
        self.assertEqual(proxy.read_active(self.dir), self.OLD)

    def test_failed_reload_restores_old_config_and_active(self):
        self.nginx.fail_reload = True
        with self.assertRaises(Rejected):
            proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(self.OLD))
        self.assertFalse(self.dir.joinpath(proxy.SIDE_NAME).exists())
        self.assertEqual(self.nginx.probe_calls, 0)
        self.assertEqual(len(self.nginx.reloads()), 2)

    def test_rollback_failure_leaves_old_files_that_next_call_repairs(self):
        self.nginx.fail_reload = True
        with self.assertRaises(Rejected):
            proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        # reload 두 번이 모두 실패해도 파일은 옛 상태로 돌아가고 nginx 는 옛 설정으로 돈다.
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(self.OLD))
        fixed = FakeNginx(self.dir, self.OLD)
        target = proxy.switch(self.dir, {'web': 'b'}, fixed.run)
        self.assertEqual(target, {'web': 'b', 'server': 'a', 'sync': 'a'})
        self.assertEqual(fixed.loaded, proxy._fingerprint(target))

    def test_fails_and_restores_when_fingerprint_never_matches(self):
        self.nginx.stale_reload = True
        with mock.patch.object(proxy, 'RELOAD_TIMEOUT', 0.2):
            with self.assertRaises(Rejected):
                proxy.switch(self.dir, {'web': 'b'}, self.nginx.run)
        self.assertGreater(self.nginx.probe_calls, 1)
        self.assertEqual(proxy.read_active(self.dir), self.OLD)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(self.OLD))
        self.assertEqual(len(self.nginx.reloads()), 2)

    def test_repairs_config_that_lost_the_active_json_race(self):
        # died after renaming the config and before writing active.json
        self.dir.joinpath(proxy.CONFIG_NAME).write_text(
            proxy.render({'web': 'b', 'server': 'a', 'sync': 'a'}))
        target = proxy.switch(self.dir, {'server': 'b'}, self.nginx.run)
        self.assertEqual(target, {'web': 'a', 'server': 'b', 'sync': 'a'})
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(target))
        self.assertEqual(proxy.read_active(self.dir), target)
        self.assertEqual(self.nginx.calls[0], ['nginx', '-t', '-c', '/etc/nginx/moss/nginx.conf.new'])
        self.assertEqual(len(self.nginx.reloads()), 2)
        self.assertEqual(len(self.nginx.probes()), 2)
        self.assertEqual(self.nginx.loaded, proxy._fingerprint(target))

    def test_same_target_still_reloads(self):
        proxy.switch(self.dir, {}, self.nginx.run)
        self.assertEqual(self.nginx.calls[0], ['nginx', '-t', '-c', '/etc/nginx/moss/nginx.conf.new'])
        self.assertEqual(self.nginx.calls[1], ['nginx', '-s', 'reload', '-c', '/etc/nginx/moss/nginx.conf'])
        self.assertEqual(len(self.nginx.probes()), 1)

    def test_accepts_completed_process_and_tuple_results(self):
        class Done:
            def __init__(self, code):
                self.returncode = code

        def wrapped(kind):
            def run(args):
                code = self.nginx.run(args)
                if kind == 'done':
                    return Done(code)
                if kind == 'tuple':
                    return (code, 'ok')
                if kind == 'none':
                    return None if code == 0 else 1
                return code
            return run
        proxy.switch(self.dir, {'web': 'b'}, wrapped('done'))
        proxy.switch(self.dir, {'web': 'a'}, wrapped('tuple'))
        proxy.switch(self.dir, {'web': 'b'}, wrapped('none'))
        self.assertEqual(proxy.read_active(self.dir)['web'], 'b')
        self.assertEqual(self.nginx.loaded,
                         proxy._fingerprint({'web': 'b', 'server': 'a', 'sync': 'a'}))
        for failure in (Done(1), (2, 'bad'), False, 3):
            with self.subTest(failure=failure):
                with self.assertRaises(Rejected):
                    proxy.switch(self.dir, {'web': 'a'}, lambda args, f=failure: f)
        self.assertEqual(proxy.read_active(self.dir)['web'], 'b')


class InitializeTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix='zd-n5-init-'))
        self.addCleanup(shutil.rmtree, str(self.root), True)
        self.dir = self.root / 'state'

    def test_creates_state_once(self):
        active = {'web': 'b', 'server': 'a', 'sync': 'a'}
        proxy.initialize(self.dir, active)
        self.assertEqual(proxy.read_active(self.dir), active)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), proxy.render(active))

    def test_refuses_existing_state(self):
        active = {'web': 'a', 'server': 'a', 'sync': 'a'}
        proxy.initialize(self.dir, active)
        config = self.dir.joinpath(proxy.CONFIG_NAME).read_text()
        with self.assertRaises(Rejected):
            proxy.initialize(self.dir, {'web': 'b', 'server': 'a', 'sync': 'a'})
        self.assertEqual(proxy.read_active(self.dir), active)
        self.assertEqual(self.dir.joinpath(proxy.CONFIG_NAME).read_text(), config)

    def test_refuses_when_either_file_exists(self):
        for name in (proxy.ACTIVE_NAME, proxy.CONFIG_NAME):
            with self.subTest(name=name):
                directory = self.root / ('one-' + name)
                directory.mkdir()
                (directory / name).write_text('{}')
                with self.assertRaises(Rejected):
                    proxy.initialize(directory, {'web': 'a', 'server': 'a', 'sync': 'a'})
                self.assertEqual(sorted(entry.name for entry in directory.iterdir()), [name])

    def test_rejects_bad_active(self):
        with self.assertRaises(Rejected):
            proxy.initialize(self.dir, {'web': 'c', 'server': 'a', 'sync': 'a'})
        self.assertFalse(self.dir.joinpath(proxy.ACTIVE_NAME).exists())

    def test_repository_holds_no_proxy_state(self):
        for name in (proxy.ACTIVE_NAME, proxy.CONFIG_NAME):
            self.assertFalse((CHECKED_IN / name).exists())


SLOT_VARS = {
    '%s_%s_IMAGE' % (service, slot)
    for service in ('WEB', 'SERVER', 'SYNC') for slot in ('A', 'B')
} | {
    '%s_%s_RELEASE_SHA' % (service, slot)
    for service in ('WEB', 'SERVER', 'SYNC') for slot in ('A', 'B')
}
RUNTIME_ONLY_VARS = {
    'SERVER_IMAGE', 'SERVER_RELEASE_SHA', 'SYNC_IMAGE', 'SYNC_RELEASE_SHA',
    'WEB_IMAGE', 'WEB_RELEASE_SHA',
}
PROXY_STATE_DIR = '/srv/moss/proxy'


def compose_env(*texts):
    names = set()
    for text in texts:
        names.update(re.findall(r'\$\{([A-Za-z_][A-Za-z0-9_]*)', text))
    soup = {name: 'value-' + name for name in names}
    soup['MOSS_PROXY_DIR'] = PROXY_STATE_DIR
    for service in ('WEB', 'SERVER', 'SYNC'):
        for slot in ('A', 'B'):
            soup['%s_%s_IMAGE' % (service, slot)] = soup.get('%s_IMAGE' % service, 'value')
            soup['%s_%s_RELEASE_SHA' % (service, slot)] = soup.get('%s_RELEASE_SHA' % service, 'value')
    return soup


@unittest.skipIf(shutil.which('docker') is None, 'docker CLI unavailable')
class ComposeTest(unittest.TestCase):
    def run_config(self, env, path=SLOTS_COMPOSE):
        return subprocess.run(
            ['docker', 'compose', '-f', str(path), 'config', '--format', 'json'],
            capture_output=True, text=True, timeout=120,
            env={'PATH': os.environ['PATH'], 'HOME': os.environ.get('HOME', '/root'), **env})

    def config(self, path, env):
        result = self.run_config(env, path)
        if result.returncode != 0:
            raise AssertionError(result.stderr)
        return json.loads(result.stdout)

    def test_slots_config_passes_with_slot_vars_empty(self):
        texts = (SLOTS_COMPOSE.read_text(), RUNTIME_COMPOSE.read_text())
        env = compose_env(*texts)
        for name in SLOT_VARS | RUNTIME_ONLY_VARS:
            env.pop(name, None)
        result = self.run_config(env)
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in sorted(SLOT_VARS):
            with self.subTest(name=name):
                env = compose_env(*texts)
                for other in SLOT_VARS | RUNTIME_ONLY_VARS:
                    env.pop(other, None)
                env[name] = ''
                result = self.run_config(env)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_each_required_variable_blocks_config(self):
        required = set(re.findall(r'\$\{([A-Za-z_][A-Za-z0-9_]*):\?', RUNTIME_COMPOSE.read_text()))
        required -= RUNTIME_ONLY_VARS
        required.add('MOSS_PROXY_DIR')
        self.assertIn('JWT_SECRET', required)
        env = compose_env(SLOTS_COMPOSE.read_text(), RUNTIME_COMPOSE.read_text())
        for name in sorted(required):
            with self.subTest(missing=name):
                missing = dict(env)
                missing.pop(name, None)
                result = self.run_config(missing)
                self.assertNotEqual(result.returncode, 0, name + ' must be required')

    def test_slots_env_matches_runtime(self):
        soup = compose_env(SLOTS_COMPOSE.read_text(), RUNTIME_COMPOSE.read_text())
        runtime = self.config(RUNTIME_COMPOSE, soup)['services']
        slots = self.config(SLOTS_COMPOSE, soup)['services']
        self.assertEqual(set(slots), {'postgres', 'proxy', 'server-a', 'server-b',
                                      'sync-a', 'sync-b', 'web-a', 'web-b'})
        self.assertEqual(slots['postgres']['environment'], runtime['postgres']['environment'])
        for service in ('server', 'sync', 'web'):
            for slot in proxy.SLOTS:
                name = '%s-%s' % (service, slot)
                self.assertEqual(slots[name]['environment'], runtime[service]['environment'],
                                 name)

    def test_slot_topology(self):
        soup = compose_env(SLOTS_COMPOSE.read_text(), RUNTIME_COMPOSE.read_text())
        slots = self.config(SLOTS_COMPOSE, soup)['services']
        runtime = self.config(RUNTIME_COMPOSE, soup)['services']
        for service in ('server', 'sync', 'web'):
            for slot in proxy.SLOTS:
                config = slots['%s-%s' % (service, slot)]
                self.assertNotIn('ports', config)
                self.assertEqual(config['restart'], 'unless-stopped')
        self.assertEqual(slots['postgres']['restart'], 'unless-stopped')
        for service in ('server', 'sync', 'web'):
            self.assertEqual(slots['%s-a' % service].get('volumes'), runtime[service].get('volumes'))
        self.assertEqual(slots['server-a']['volumes'], slots['server-b']['volumes'])
        proxy_config = slots['proxy']
        self.assertEqual(proxy_config['restart'], 'unless-stopped')
        published = sorted((port['host_ip'], port['published'], port['target'])
                           for port in proxy_config['ports'])
        self.assertEqual(published, [('127.0.0.1', '1234', 1234),
                                     ('127.0.0.1', '3001', 3001),
                                     ('127.0.0.1', '8080', 8080)])
        self.assertEqual(sorted(proxy_config['networks']['default']['aliases']),
                         ['server', 'sync', 'web'])
        self.assertRegex(proxy_config['image'], r'^nginx:[0-9][^@]*@sha256:[0-9a-f]{64}$')
        bind = proxy_config['volumes'][0]
        self.assertEqual(bind['type'], 'bind')
        self.assertEqual(bind['target'], '/etc/nginx/moss')
        self.assertTrue(bind['read_only'])
        self.assertEqual(Path(bind['source']), Path(PROXY_STATE_DIR))
        self.assertEqual(slots['proxy']['command'][-1], '/etc/nginx/moss/nginx.conf')
        text = SLOTS_COMPOSE.read_text()
        self.assertIn('&', text)
        self.assertIn('<<: *', text)
        self.assertIn('${MOSS_PROXY_DIR:?required}', text)
        self.assertNotIn('deploy/proxy', text)
        self.assertNotIn(str(CHECKED_IN), text)
        self.assertNotIn('8099', [port for port in [p['published'] for p in proxy_config['ports']]])

    def test_external_resources_kept(self):
        env = compose_env(SLOTS_COMPOSE.read_text(), RUNTIME_COMPOSE.read_text())
        slots = self.config(SLOTS_COMPOSE, env)['volumes']
        self.assertEqual(slots['pgdata']['name'], 'moss_pgdata')
        self.assertTrue(slots['pgdata']['external'])
        self.assertEqual(slots['filedata']['name'], 'moss_filedata')
        self.assertTrue(slots['filedata']['external'])
        config = self.config(SLOTS_COMPOSE, env)
        self.assertEqual(config['networks']['default']['name'], 'moss_default')
        self.assertTrue(config['networks']['default']['external'])


class Stack:
    NETWORK = 'zd-n5-net'
    SUBNET = '172.31.250.0/24'
    PROXY_IP = '172.31.250.10'
    # 리눅스가 나가는 연결에 쓰는 32768~60999 밖에서 고른다. 안에 있으면 가끔 이미 쓰는 포트가 된다.
    PROXY_PORTS = ((3001, 21101), (8080, 21102), (1234, 21103), (1235, 21104))
    SPECS = {
        'web-a': ('web', (3000,), '172.31.250.11'),
        'web-b': ('web', (3000,), '172.31.250.12'),
        'server-a': ('server', (8080,), '172.31.250.13'),
        'server-b': ('server', (8080,), '172.31.250.14'),
        'sync-a': ('sync', (1234, 1235), '172.31.250.15'),
        'sync-b': ('sync', (1234, 1235), '172.31.250.16'),
    }
    ROUTE = {'web': 21101, 'server': 21102, 'sync': 21103}
    NAMES = ('postgres-none',) + tuple(SPECS) + ('proxy',)

    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix='zd-n5-stack-'))
        self.app = self.root / 'app'
        self.app.mkdir()
        (self.app / 'app.py').write_text(FAKE_APP)
        self.state = self.root / 'proxy'
        self.state.mkdir()
        self.out = self.root / 'out'
        self.out.mkdir()
        self.active = {'web': 'a', 'server': 'a', 'sync': 'a'}
        write_initial_state(self.state, self.active)
        self.remove_leftovers()
        docker('network', 'create', '--driver', 'bridge', '--subnet', self.SUBNET, self.NETWORK)
        for name in self.SPECS:
            self.run_slot(name)

    def write_state(self, active):
        write_initial_state(self.state, active)

    def remove_leftovers(self):
        for name in self.NAMES:
            subprocess.run(['docker', 'rm', '-f', 'zd-n5-' + name],
                           capture_output=True, timeout=60)
        subprocess.run(['docker', 'network', 'rm', self.NETWORK], capture_output=True, timeout=60)

    def run_slot(self, name, ip=None):
        role, ports, default_ip = self.SPECS[name]
        docker('run', '-d', '--name', 'zd-n5-' + name, '--network', self.NETWORK,
               '--ip', ip or default_ip, '--network-alias', name,
               '-v', '%s:/app:ro' % self.app, '-v', '%s:/out' % self.out,
               '-e', 'NAME=%s' % name, '-e', 'ROLE=%s' % role,
               '-e', 'PORTS=%s' % ','.join(str(p) for p in ports),
               '-e', 'POST_LOG=/out/%s.posts' % name,
               'python:3.9-alpine', 'python3', '/app/app.py')

    def start_proxy(self):
        args = ['run', '-d', '--name', 'zd-n5-proxy', '--network', self.NETWORK,
                '--ip', self.PROXY_IP, '--network-alias', 'web', '--network-alias', 'server',
                '--network-alias', 'sync', '-v', '%s:/etc/nginx/moss:ro' % self.state]
        for container_port, host_port in self.PROXY_PORTS:
            args += ['-p', '127.0.0.1:%d:%d' % (host_port, container_port)]
        args += [proxy_image(), 'nginx', '-g', 'daemon off;',
                 '-c', '/etc/nginx/moss/nginx.conf']
        docker(*args)
        wait_http(self.ROUTE['web'], '/whoami', lambda status, body: status == 200)

    def running(self, name):
        result = subprocess.run(['docker', 'inspect', '--format', '{{.State.Running}}',
                                 'zd-n5-' + name], capture_output=True, text=True, timeout=30)
        return result.returncode == 0 and result.stdout.strip() == 'true'

    def ensure_running(self, name):
        if not self.running(name):
            docker('start', 'zd-n5-' + name)
        self.wait_ready(name)

    def wait_ready(self, name, timeout=20.0):
        role, ports, _ = self.SPECS[name]
        probe = ('import socket;socket.create_connection(("127.0.0.1",%d),timeout=1)' % ports[0])
        deadline = time.time() + timeout
        while time.time() < deadline:
            result = subprocess.run(['docker', 'exec', 'zd-n5-' + name, 'python3', '-c', probe],
                                    capture_output=True, timeout=30)
            if result.returncode == 0:
                return
            time.sleep(0.05)
        raise AssertionError('%s never became ready' % name)

    def stop(self, name):
        if self.running(name):
            docker('stop', '-t', '90', 'zd-n5-' + name, timeout=120)

    def proxy_run(self, args):
        return subprocess.run(['docker', 'exec', 'zd-n5-proxy'] + list(args),
                              capture_output=True, text=True, timeout=60)

    def switch(self, changes):
        target = proxy.switch(self.state, changes, self.proxy_run)
        self.active = target
        return target

    def wait_serving(self, service, slot, timeout=5.0):
        want = '%s-%s' % (service, slot)
        body = wait_http(self.ROUTE[service], '/whoami',
                         lambda status, data: status == 200 and data.get('slot') == want,
                         timeout=timeout)
        return body

    def destroy(self):
        for name in self.NAMES:
            subprocess.run(['docker', 'rm', '-f', 'zd-n5-' + name],
                           capture_output=True, timeout=90)
        subprocess.run(['docker', 'network', 'rm', self.NETWORK], capture_output=True, timeout=60)
        shutil.rmtree(str(self.root), ignore_errors=True)


def docker(*args, timeout=120):
    result = subprocess.run(['docker'] + list(args), capture_output=True, text=True, timeout=timeout)
    if result.returncode != 0:
        raise AssertionError('docker %s failed: %s' % (' '.join(args), result.stderr.strip()))
    return result


class WsClient:
    def __init__(self, port, path='/ws'):
        self.sock = socket.create_connection(('127.0.0.1', port), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode()
        request = ('GET %s HTTP/1.1\r\nHost: moss.test\r\nUpgrade: websocket\r\n'
                   'Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n'
                   'Sec-WebSocket-Version: 13\r\n\r\n' % (path, key))
        self.sock.sendall(request.encode())
        data = b''
        while b'\r\n\r\n' not in data:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise AssertionError('websocket handshake closed')
            data += chunk
        self.head, self.buffer = data.split(b'\r\n\r\n', 1)
        if not self.head.startswith(b'HTTP/1.1 101'):
            raise AssertionError('websocket handshake failed: %r' % self.head)
        self.sock.settimeout(10)

    def send_text(self, text):
        payload = text.encode()
        mask = os.urandom(4)
        head = bytearray([0x81])
        size = len(payload)
        if size < 126:
            head.append(0x80 | size)
        elif size < 65536:
            head.append(0x80 | 126)
            head += size.to_bytes(2, 'big')
        else:
            head.append(0x80 | 127)
            head += size.to_bytes(8, 'big')
        masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(payload))
        self.sock.sendall(bytes(head) + mask + masked)

    def read_exact(self, count):
        while len(self.buffer) < count:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise AssertionError('websocket closed')
            self.buffer += chunk
        data, self.buffer = self.buffer[:count], self.buffer[count:]
        return data

    def recv_text(self, timeout=10):
        self.sock.settimeout(timeout)
        head = self.read_exact(2)
        length = head[1] & 0x7F
        if length == 126:
            length = int.from_bytes(self.read_exact(2), 'big')
        elif length == 127:
            length = int.from_bytes(self.read_exact(8), 'big')
        return self.read_exact(length).decode()

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


class SocketReader:
    def __init__(self, port, path):
        self.sock = socket.create_connection(('127.0.0.1', port), timeout=10)
        self.sock.sendall(('GET %s HTTP/1.1\r\nHost: moss.test\r\n'
                           'Connection: close\r\n\r\n' % path).encode())
        self.buffer = b''

    def read_until_data(self, timeout):
        deadline = time.time() + timeout
        while b'data: ' not in self.buffer:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise AssertionError('no data event within %.1fs' % timeout)
            self.sock.settimeout(remaining)
            chunk = self.sock.recv(65536)
            if not chunk:
                raise AssertionError('stream closed')
            self.buffer += chunk
        line, self.buffer = self.buffer.split(b'data: ', 1)[0], b'data: ' + self.buffer.split(b'data: ', 1)[1]
        return line, self.buffer

    def next_event(self, timeout):
        deadline = time.time() + timeout
        while b'\n\n' not in self.buffer:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise AssertionError('no complete event within %.1fs' % timeout)
            self.sock.settimeout(remaining)
            chunk = self.sock.recv(65536)
            if not chunk:
                raise AssertionError('stream closed')
            self.buffer += chunk
        item, self.buffer = self.buffer.split(b'\n\n', 1)
        return item

    def close(self):
        try:
            self.sock.close()
        except OSError:
            pass


@unittest.skipIf(not REQUIRED and not docker_available(),
                 'Docker unavailable; CI sets MOSS_DEPLOY_DOCKER_TESTS=required so this cannot be skipped there')
class DockerProxyTest(unittest.TestCase):
    def setUp(self):
        self.stack = Stack()
        self.addCleanup(self.stack.destroy)
        self.stack.start_proxy()

    def test_upload_headers_sse_and_internal_aliases(self):
        status, data = http(21102, 'GET', '/headers',
                            headers={'Host': 'moss.example:9999',
                                     'X-Forwarded-For': '203.0.113.9',
                                     'X-Forwarded-Proto': 'https'})
        self.assertEqual(status, 200)
        received = json.loads(data.decode())['headers']
        self.assertEqual(received.get('host'), 'moss.example:9999')
        self.assertEqual(received.get('x-forwarded-for'), '203.0.113.9')
        self.assertEqual(received.get('x-forwarded-proto'), 'https')
        status, data = http(21102, 'GET', '/headers', headers={'X-Other': 'kept'})
        received = json.loads(data.decode())['headers']
        self.assertEqual(status, 200)
        self.assertNotIn('x-forwarded-for', received)
        self.assertNotIn('x-forwarded-proto', received)
        self.assertNotIn('x-real-ip', received)
        self.assertEqual(received.get('x-other'), 'kept')

        payload = b'u' * (5 * 1024 * 1024)
        status, data = http(21102, 'POST', '/upload', body=payload,
                            headers={'Content-Type': 'application/octet-stream'})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data.decode())['bytes'], len(payload))

        stream = SocketReader(21102, '/sse')
        self.addCleanup(stream.close)
        first = stream.next_event(3.0)
        self.assertIn(b'server-a', first)
        self.stack.switch({'web': 'b'})
        self.stack.wait_serving('web', 'b')
        second = stream.next_event(3.0)
        self.assertIn(b'server-a', second)

        probe = ('import urllib.request;print(urllib.request.urlopen('
                 '"http://server:8080/whoami",timeout=2).read().decode())')
        result = docker('exec', 'zd-n5-web-a', 'python3', '-c', probe)
        self.assertIn('server-a', result.stdout)
        probe = ('import urllib.request;print(urllib.request.urlopen('
                 '"http://sync:1235/whoami",timeout=2).read().decode())')
        result = docker('exec', 'zd-n5-web-a', 'python3', '-c', probe)
        self.assertIn('sync-a', result.stdout)
        probe = ('import urllib.request;print(urllib.request.urlopen('
                 '"http://web:3000/whoami",timeout=2).read().decode())')
        result = docker('exec', 'zd-n5-server-a', 'python3', '-c', probe)
        self.assertIn('web-b', result.stdout)
        status, data = http(21104, 'GET', '/whoami')
        self.assertEqual(json.loads(data.decode())['slot'], 'sync-a')

        self.stack.switch({'server': 'b', 'sync': 'b'})
        self.stack.wait_serving('server', 'b')
        self.stack.wait_serving('sync', 'b')
        probe = ('import urllib.request;print(urllib.request.urlopen('
                 '"http://server:8080/whoami",timeout=2).read().decode(),'
                 'urllib.request.urlopen("http://sync:1235/whoami",timeout=2).read().decode())')
        result = docker('exec', 'zd-n5-web-a', 'python3', '-c', probe)
        self.assertIn('server-b', result.stdout)
        self.assertIn('sync-b', result.stdout)

        docker('restart', 'zd-n5-proxy')
        wait_http(21101, '/whoami',
                  lambda code, body: code == 200 and body.get('slot') == 'web-b', timeout=20)
        status, data = http(21102, 'GET', '/whoami')
        self.assertEqual(json.loads(data.decode())['slot'], 'server-b')

    def test_websocket_survives_web_switch(self):
        client = WsClient(21103)
        self.addCleanup(client.close)
        client.send_text('ping-0')
        self.assertEqual(client.recv_text(), 'ping-0')

        errors = []
        stop = threading.Event()
        echoed = []

        def pinger():
            index = 1
            while not stop.is_set():
                try:
                    message = 'ping-%d' % index
                    client.send_text(message)
                    reply = client.recv_text(timeout=5)
                    if reply != message:
                        errors.append((message, reply))
                    echoed.append(reply)
                except Exception as error:
                    errors.append(error)
                    return
                index += 1
                time.sleep(0.05)

        thread = threading.Thread(target=pinger)
        thread.start()
        try:
            for index in range(6):
                service = 'web'
                target = 'a' if self.stack.active[service] == 'b' else 'b'
                old = self.stack.active[service]
                self.stack.ensure_running('%s-%s' % (service, target))
                self.stack.switch({service: target})
                self.stack.wait_serving(service, target)
                self.stack.stop('%s-%s' % (service, old))
                time.sleep(0.3)
        finally:
            stop.set()
            thread.join(timeout=10)
        client.send_text('after')
        self.assertEqual(client.recv_text(timeout=5), 'after')
        self.assertEqual(errors, [])
        self.assertGreaterEqual(len(echoed), 20)
        self.assertEqual(self.stack.active['sync'], 'a')

    def test_ip_change_recovers_within_5s(self):
        before = self.wait_whoami(21101, 'web-a')
        self.assertEqual(before['slot'], 'web-a')
        docker('stop', '-t', '90', 'zd-n5-web-a')
        docker('rm', 'zd-n5-web-a')
        self.stack.run_slot('web-a', ip='172.31.250.21')
        self.stack.wait_ready('web-a')
        ip = docker('inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
                    'zd-n5-web-a').stdout.strip()
        self.assertEqual(ip, '172.31.250.21')
        started = time.time()
        body = wait_http(21101, '/whoami',
                         lambda code, data: code == 200 and data.get('slot') == 'web-a',
                         timeout=5.0, interval=0.05)
        elapsed = time.time() - started
        self.assertEqual(body['slot'], 'web-a')
        self.assertLessEqual(elapsed, 5.0)

    def wait_whoami(self, port, want):
        return wait_http(port, '/whoami',
                         lambda code, body: code == 200 and body.get('slot') == want, timeout=5)

    def test_rejected_config_keeps_old_and_crash_is_repaired(self):
        old_config = (self.stack.state / proxy.CONFIG_NAME).read_text()
        broken = 'worker_processes auto;\nevents { worker_connections 16; }\nhttp { server { listen 99999; } \n'
        with mock.patch.object(proxy, 'render', return_value=broken):
            with self.assertRaises(Rejected):
                self.stack.switch({'web': 'b'})
        self.assertEqual((self.stack.state / proxy.CONFIG_NAME).read_text(), old_config)
        self.assertEqual(proxy.read_active(self.stack.state),
                         {'web': 'a', 'server': 'a', 'sync': 'a'})
        self.assertEqual(self.wait_whoami(21101, 'web-a')['slot'], 'web-a')

        # reload failure rolls the files back to the old slot
        real_run = self.stack.proxy_run

        def fail_reload(args):
            if 'reload' in args:
                class Done:
                    returncode = 1
                    stdout = ''
                    stderr = ''
                return Done()
            return real_run(args)
        with self.assertRaises(Rejected):
            proxy.switch(self.stack.state, {'web': 'b'}, fail_reload)
        self.assertEqual((self.stack.state / proxy.CONFIG_NAME).read_text(), old_config)
        self.assertEqual(proxy.read_active(self.stack.state), self.stack.active)
        self.assertEqual(self.wait_whoami(21101, 'web-a')['slot'], 'web-a')

        # crash after renaming the config, before active.json was replaced
        (self.stack.state / proxy.CONFIG_NAME).write_text(
            proxy.render({'web': 'b', 'server': 'a', 'sync': 'a'}))
        self.stack.switch({})
        self.assertEqual((self.stack.state / proxy.CONFIG_NAME).read_text(),
                         proxy.render({'web': 'a', 'server': 'a', 'sync': 'a'}))
        self.assertEqual(self.wait_whoami(21101, 'web-a')['slot'], 'web-a')

        # crash after active.json and config were both replaced, before reload
        active_b = {'web': 'b', 'server': 'a', 'sync': 'a'}
        self.stack.write_state(active_b)
        self.stack.active = dict(active_b)
        self.assertEqual(self.wait_whoami(21101, 'web-a')['slot'], 'web-a')
        self.stack.switch({})
        self.assertEqual(self.wait_whoami(21101, 'web-b')['slot'], 'web-b')

    def test_logs_hide_request_paths(self):
        token = 'secret-invite-token-9f3a'
        status, _ = http(21102, 'GET', '/j/' + token)
        self.assertEqual(status, 404)
        self.stack.stop('server-a')
        status, _ = http(21102, 'GET', '/j/second-' + token)
        self.assertEqual(status, 502)
        logs = docker('logs', 'zd-n5-proxy')
        combined = logs.stdout + logs.stderr
        self.assertNotIn(token, combined)
        self.assertNotIn('/j/', combined)

    def test_switch_returns_after_new_config_is_serving(self):
        for index in range(6):
            service = 'web' if index % 2 == 0 else 'server'
            target = proxy.other(self.stack.active[service])
            self.stack.ensure_running('%s-%s' % (service, target))
            self.stack.switch({service: target})
            status, body = http_json(self.stack.ROUTE[service], '/whoami')
            self.assertEqual(status, 200)
            self.assertEqual(body.get('slot'), '%s-%s' % (service, target))

    def test_100_switches_with_stops(self):
        errors = []
        lock = threading.Lock()
        stop = threading.Event()
        sent = []
        counters = {'fast': 0, 'slow': 0, 'post': 0}

        def fail(message):
            with lock:
                errors.append(message)

        def fast_loop(port, role):
            while not stop.is_set():
                try:
                    status, body = http_json(port, '/whoami', timeout=10)
                    if status != 200 or body.get('role') != role:
                        fail('fast %s: %r %r' % (role, status, body))
                    else:
                        with lock:
                            counters['fast'] += 1
                except Exception as error:
                    fail('fast %s: %r' % (role, error))
                time.sleep(0.01)

        def post_loop():
            index = 0
            while not stop.is_set():
                value = 'post-%06d' % index
                index += 1
                with lock:
                    sent.append(value)
                try:
                    status, data = http(21102, 'POST', '/echo', body=value,
                                        headers={'Content-Type': 'text/plain'}, timeout=15)
                    body = json.loads(data.decode())
                    if status != 200 or body.get('id') != value:
                        fail('post %s: %r %r' % (value, status, body))
                    else:
                        with lock:
                            counters['post'] += 1
                except Exception as error:
                    fail('post %s: %r' % (value, error))
                time.sleep(0.02)

        def slow_loop():
            index = 0
            while not stop.is_set():
                port = 21101 if index % 3 == 0 else 21102
                index += 1
                started = time.time()
                try:
                    status, data = http(port, 'GET', '/slow?ms=2000', timeout=25)
                    elapsed = time.time() - started
                    body = json.loads(data.decode())
                    if status != 200 or elapsed < 1.9:
                        fail('slow %d: %r %r %.2fs' % (port, status, body, elapsed))
                    else:
                        with lock:
                            counters['slow'] += 1
                except Exception as error:
                    fail('slow %d: %r' % (port, error))

        threads = [
            threading.Thread(target=fast_loop, args=(21101, 'web'), daemon=True),
            threading.Thread(target=fast_loop, args=(21102, 'server'), daemon=True),
            threading.Thread(target=post_loop, daemon=True),
            threading.Thread(target=slow_loop, daemon=True),
        ]
        for thread in threads:
            thread.start()
        started = time.time()
        try:
            for index in range(100):
                service = 'web' if index % 2 == 0 else 'server'
                old = self.stack.active[service]
                target = proxy.other(old)
                self.stack.ensure_running('%s-%s' % (service, target))
                self.stack.switch({service: target})
                self.stack.wait_serving(service, target)
                self.stack.stop('%s-%s' % (service, old))
        finally:
            stop.set()
            for thread in threads:
                thread.join(timeout=30)
        elapsed = time.time() - started
        self.assertEqual(errors[:10], [])
        self.assertEqual(errors, [])
        self.assertGreater(counters['fast'], 200)
        self.assertGreater(counters['post'], 200)
        self.assertGreater(counters['slow'], 5)
        self.assertEqual(self.stack.active, {'web': 'a', 'server': 'a', 'sync': 'a'})

        logged = []
        for path in sorted(self.stack.out.glob('*.posts')):
            logged.extend(path.read_text().split())
        self.assertEqual(len(logged), len(set(logged)), 'duplicate POST reached a slot')
        self.assertEqual(set(logged), set(sent), 'POST lost or unknown')
        self.assertEqual(len(sent), counters['post'])
        print('100 switches in %.1fs, fast=%d post=%d slow=%d' % (
            elapsed, counters['fast'], counters['post'], counters['slow']))


if __name__ == '__main__':
    unittest.main()
