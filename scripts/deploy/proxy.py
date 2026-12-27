#!/usr/bin/env python3
"""Slot proxy config and switch. No dependencies."""
import errno
import hashlib
import json
import os
import posixpath
import time
from pathlib import Path

try:
    from release import Rejected
except ImportError:
    import importlib.util
    _spec = importlib.util.spec_from_file_location(
        'release', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'release.py'))
    _release = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_release)
    Rejected = _release.Rejected

class ProxyUnverified(Rejected):
    """The rollback reload could not be confirmed by the live fingerprint."""


SLOTS = ('a', 'b')
SLOTTED = ('web', 'server', 'sync')
ACTIVE_NAME = 'active.json'
CONFIG_NAME = 'nginx.conf'
SIDE_NAME = CONFIG_NAME + '.new'
ACTIVE_SIDE_NAME = ACTIVE_NAME + '.new'
FINGERPRINT_PORT = 8099
HEALTH_PATH = '/health'
RELOAD_TIMEOUT = 10.0
# run() takes paths inside the proxy container; the same folder is mounted read-only there.
CONTAINER_DIR = '/etc/nginx/moss'
# (service, listen port, upstream port). 3000 and 1235 stay out of the host: http://web:3000 and http://sync:1235.
ROUTES = (
    ('web', 3001, 3000),
    ('web', 3000, 3000),
    ('server', 8080, 8080),
    ('sync', 1234, 1234),
    ('sync', 1235, 1235),
)

_HEAD = '''worker_processes auto;
error_log /var/log/nginx/error.log crit;
pid /var/run/nginx.pid;

events {
    worker_connections 4096;
}

http {
    access_log off;
    resolver 127.0.0.11 valid=1s ipv6=off;
    map $http_upgrade $moss_connection {
        default upgrade;
        ''      '';
    }
'''

_HEALTH = '''    server {
        listen 127.0.0.1:%(port)d;
        server_name _;
        location = %(path)s {
            default_type text/plain;
            return 200 "%(fingerprint)s";
        }
    }
'''

_SERVER = '''    server {
        listen %(port)d;
        server_name _;
        set $moss_target %(host)s;
        client_max_body_size 0;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $moss_connection;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_connect_timeout 10s;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        proxy_next_upstream off;
        location / {
            proxy_pass http://$moss_target;
        }
    }
'''


def other(slot):
    if slot not in SLOTS:
        raise Rejected('unknown slot')
    return 'b' if slot == 'a' else 'a'


def read_active(directory):
    try:
        raw = (Path(directory) / ACTIVE_NAME).read_text(encoding='utf-8')
    except OSError:
        raise Rejected('active.json is missing')
    try:
        value = json.loads(raw)
    except ValueError:
        raise Rejected('active.json is not json')
    return _active(value)


def render(active):
    active = _active(active)
    parts = [_HEAD]
    parts.append(_HEALTH % {'port': FINGERPRINT_PORT, 'path': HEALTH_PATH,
                            'fingerprint': _fingerprint(active)})
    for service, port, upstream in ROUTES:
        host = '%s-%s:%d' % (service, active[service], upstream)
        parts.append(_SERVER % {'port': port, 'host': host})
    parts.append('}\n')
    return ''.join(parts)


def initialize(directory, active):
    directory = Path(directory)
    active = _active(active)
    if (directory / ACTIVE_NAME).exists() or (directory / CONFIG_NAME).exists():
        raise Rejected('proxy state already exists')
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    _write(directory / CONFIG_NAME, render(active))
    _write_active(directory, active)
    _sync(directory)
    return active


def _fingerprint(active):
    canonical = json.dumps(_active(active), sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(canonical.encode('utf-8')).hexdigest()


# run(args)는 프록시 컨테이너 안에서 args 를 실행한다. 0 이 아니거나 예외면 실패로 본다.
def switch(directory, changes, run):
    directory = Path(directory)
    active = read_active(directory)
    target = _apply(active, changes)
    if _live(directory) != render(active):
        # 지난 switch 가 중간에 죽었다. active.json 을 기준으로 설정을 먼저 맞춘다.
        _commit(directory, active, run, active)
    _commit(directory, target, run, active)
    return target


def _active(value):
    if not isinstance(value, dict) or set(value) != set(SLOTTED):
        raise Rejected('active slots must name web, server and sync')
    result = {}
    for service in SLOTTED:
        slot = value[service]
        if not isinstance(slot, str) or slot not in SLOTS:
            raise Rejected('unknown slot')
        result[service] = slot
    return result


def _apply(active, changes):
    if not isinstance(changes, dict):
        raise Rejected('changes must be a mapping')
    target = dict(active)
    for service, slot in changes.items():
        if service not in SLOTTED:
            raise Rejected('unknown service')
        if not isinstance(slot, str) or slot not in SLOTS:
            raise Rejected('unknown slot')
        target[service] = slot
    return target


def _live(directory):
    try:
        return (Path(directory) / CONFIG_NAME).read_text(encoding='utf-8')
    except OSError:
        return None


def _commit(directory, active, run, previous):
    text = render(active)
    side = directory / SIDE_NAME
    _write(side, text)
    if not _passes(run, ['nginx', '-t', '-c', posixpath.join(CONTAINER_DIR, SIDE_NAME)]):
        _drop(side)
        raise Rejected('nginx rejected the config')
    os.replace(str(side), str(directory / CONFIG_NAME))
    _sync(directory)
    _write_active(directory, active)
    if not _passes(run, ['nginx', '-s', 'reload', '-c', posixpath.join(CONTAINER_DIR, CONFIG_NAME)]):
        _rollback(directory, previous, run)
        raise Rejected('nginx reload failed')
    if not _wait_loaded(active, run):
        _rollback(directory, previous, run)
        raise Rejected('nginx did not load the new config')


def _probe_fingerprint(active, run):
    command = 'wget -q -O - http://127.0.0.1:%d%s | grep -q %s' % (
        FINGERPRINT_PORT, HEALTH_PATH, _fingerprint(active))
    return _passes(run, ['sh', '-c', command])


def _wait_loaded(active, run):
    deadline = time.monotonic() + RELOAD_TIMEOUT
    while True:
        if _probe_fingerprint(active, run):
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.05)


def repair(directory, run):
    """Make both files and the live fingerprint match active.json, or raise ProxyUnverified."""
    directory = Path(directory)
    active = read_active(directory)
    expected = render(active)
    if _live(directory) != expected:
        _commit(directory, active, run, active)
    else:
        _write_active(directory, active)
        if not _probe_fingerprint(active, run):
            _passes(run, ['nginx', '-s', 'reload', '-c', posixpath.join(CONTAINER_DIR, CONFIG_NAME)])
            if not _wait_loaded(active, run):
                raise ProxyUnverified('nginx repair not verified')
    if not _wait_loaded(active, run):
        raise ProxyUnverified('nginx repair not verified')
    return active


def _rollback(directory, previous, run):
    side = directory / SIDE_NAME
    _write(side, render(previous))
    os.replace(str(side), str(directory / CONFIG_NAME))
    _sync(directory)
    _write_active(directory, previous)
    reloaded = _passes(run, ['nginx', '-s', 'reload', '-c', posixpath.join(CONTAINER_DIR, CONFIG_NAME)])
    if not reloaded or not _wait_loaded(previous, run):
        raise ProxyUnverified('nginx rollback not verified')


def _drop(path):
    try:
        path.unlink()
    except OSError:
        pass


def _write_active(directory, active):
    text = json.dumps(active, sort_keys=True, separators=(',', ':')) + '\n'
    side = directory / ACTIVE_SIDE_NAME
    _write(side, text)
    os.replace(str(side), str(directory / ACTIVE_NAME))
    _sync(directory)


def _write(path, text):
    with open(path, 'wb') as handle:
        os.fchmod(handle.fileno(), 0o600)
        handle.write(text.encode('utf-8'))
        handle.flush()
        os.fsync(handle.fileno())


def _sync(directory):
    flags = os.O_RDONLY
    if hasattr(os, 'O_DIRECTORY'):
        flags |= os.O_DIRECTORY
    try:
        fd = os.open(str(directory), flags)
    except OSError:
        return
    try:
        try:
            os.fsync(fd)
        except OSError as error:
            if error.errno not in (errno.EINVAL, errno.EBADF, errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP):
                raise
    finally:
        os.close(fd)


def _passes(run, args):
    try:
        result = run(args)
    except Exception:
        return False
    if hasattr(result, 'returncode'):
        result = result.returncode
    elif isinstance(result, tuple) and result:
        result = result[0]
    if result is None or result is True:
        return True
    if result is False:
        return False
    if isinstance(result, int):
        return result == 0
    return True
