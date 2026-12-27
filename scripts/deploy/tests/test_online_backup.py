"""Real-executor integration test: Runtime.backup(online=True) against Postgres 18 and a file volume."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import runtime
from release import Rejected

POSTGRES_IMAGE = 'postgres:18-alpine'
TAR_IMAGE = 'debian:bookworm-slim'  # GNU tar like the Ubuntu-based server image
REQUIRED = os.environ.get('MOSS_DEPLOY_DOCKER_TESTS') == 'required'


def docker_available():
    if shutil.which('docker') is None: return False
    try:
        result = subprocess.run(['docker', 'version', '--format', '{{.Server.Version}}'], capture_output=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and bool(result.stdout.strip())


WRITER = r'''
mkdir -p /files/board_a /files/board_b
(
  n=0
  while true; do
    n=$((n+1))
    id=$(cat /proc/sys/kernel/random/uuid)
    if [ $((n % 2)) -eq 0 ]; then b=board_b; else b=board_a; fi
    size=$(( (n * 37) % 4096 + 1 ))
    tmp=/files/upload-$id.tmp
    head -c "$size" /dev/urandom > "$tmp"
    sleep 0.1
    mkdir -p "/files/$b"
    mv "$tmp" "/files/$b/$id"
    psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -v ON_ERROR_STOP=1 \
      -c "INSERT INTO files VALUES ('$id','$b','n$n',$size,null,1);" >/dev/null
  done
) &
(
  while true; do
    sleep 0.2
    board=board_a
    victim=$(psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -A -t -v ON_ERROR_STOP=1 \
      -c "SELECT id FROM files WHERE board_id='board_a' LIMIT 1;")
    if [ -z "$victim" ]; then
      board=board_b
      victim=$(psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -A -t -v ON_ERROR_STOP=1 \
        -c "SELECT id FROM files WHERE board_id='board_b' LIMIT 1;")
    fi
    if [ -n "$victim" ]; then
      rm -f "/files/$board/$victim"
      sleep 0.5
      psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -v ON_ERROR_STOP=1 \
        -c "DELETE FROM files WHERE id='$victim';" >/dev/null
    fi
  done
) &
(
  j=0
  while true; do
    j=$((j+1))
    board="del_$j"
    psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -v ON_ERROR_STOP=1 \
      -c "INSERT INTO boards VALUES ('$board');" >/dev/null
    k=0
    while [ $k -lt 5 ]; do
      k=$((k+1))
      id=$(cat /proc/sys/kernel/random/uuid)
      size=$(( (j * 100 + k) % 2048 + 1 ))
      mkdir -p "/files/$board"
      head -c "$size" /dev/urandom > "/files/$board/$id"
      psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -v ON_ERROR_STOP=1 \
        -c "INSERT INTO files VALUES ('$id','$board','d$j-$k',$size,null,1);" >/dev/null
    done
    sleep 0.2
    rm -rf "/files/$board"
    sleep 0.5
    psql -h 127.0.0.1 -U fixture_user -d fixture_db -X -q -v ON_ERROR_STOP=1 \
      -c "DELETE FROM boards WHERE id='$board';" >/dev/null
    sleep 0.2
  done
) &
wait
'''


class BackupFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if REQUIRED and not docker_available(): raise AssertionError('Docker is required for deploy executor tests')
        cls.project = 'zd-n4-' + secrets.token_hex(5)
        cls.pg = cls.project + '-postgres'
        cls.volume = cls.project + '-files'
        cls.writer = cls.project + '-writer'
        cls.services = {s: cls.project + '-' + s for s in ('web', 'server', 'sync')}
        cls.containers = [cls.pg, cls.writer, *cls.services.values()]
        cls.config_dir = tempfile.TemporaryDirectory(prefix='zd-n4-config-')
        cls.backup_root = tempfile.TemporaryDirectory(prefix='zd-n4-backups-')
        cls.addClassCleanup(cls.config_dir.cleanup)
        cls.addClassCleanup(cls.backup_root.cleanup)
        cls.addClassCleanup(cls._cleanup)
        subprocess.run(['docker', 'run', '-d', '--name', cls.pg, '--network', 'none',
                        '--label', 'com.docker.compose.project=' + cls.project,
                        '--label', 'com.docker.compose.service=postgres',
                        '--tmpfs', '/var/lib/postgresql:rw,size=256m',
                        '-e', 'POSTGRES_USER=fixture_user', '-e', 'POSTGRES_DB=fixture_db',
                        '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_PASSWORD=' + secrets.token_hex(16),
                        POSTGRES_IMAGE, '-c', 'listen_addresses=*'],
                       check=True, stdout=subprocess.DEVNULL, timeout=600)
        deadline = time.monotonic() + 120
        while True:
            logs = subprocess.run(['docker', 'logs', cls.pg], capture_output=True, timeout=30)
            ready = b'PostgreSQL init process complete' in logs.stdout + logs.stderr and subprocess.run(
                ['docker', 'exec', cls.pg, 'pg_isready', '-U', 'fixture_user', '-d', 'fixture_db'],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30).returncode == 0
            if ready: break
            if time.monotonic() > deadline: raise AssertionError('fixture Postgres did not become ready')
            time.sleep(0.5)
        cls.sql('''
CREATE TABLE boards (id text PRIMARY KEY);
CREATE TABLE files (
    id uuid PRIMARY KEY,
    board_id text NOT NULL REFERENCES boards (id) ON DELETE CASCADE,
    name text NOT NULL,
    size bigint NOT NULL,
    content_type text,
    created_at bigint NOT NULL
);
INSERT INTO boards VALUES ('board_a'), ('board_b');
''')
        subprocess.run(['docker', 'volume', 'create', cls.volume], check=True,
                       stdout=subprocess.DEVNULL, timeout=60)
        for service, name in cls.services.items():
            subprocess.run(['docker', 'run', '-d', '--name', name, '--network', 'none',
                            '--label', 'com.docker.compose.project=' + cls.project,
                            '--label', 'com.docker.compose.service=' + service,
                            '--entrypoint', 'sleep', POSTGRES_IMAGE, '36000'],
                           check=True, stdout=subprocess.DEVNULL, timeout=600)

    @classmethod
    def _cleanup(cls):
        for name in getattr(cls, 'containers', ()):
            subprocess.run(['docker', 'rm', '-f', '-v', name], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=60)
        if getattr(cls, 'volume', None):
            subprocess.run(['docker', 'volume', 'rm', '-f', cls.volume], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=60)

    @classmethod
    def sql(cls, statement, database='fixture_db'):
        subprocess.run(['docker', 'exec', '-i', cls.pg, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1',
                        '-U', 'fixture_user', '-d', database], input=statement.encode(), check=True,
                       stdout=subprocess.DEVNULL, timeout=120)

    @classmethod
    def query_json(cls, statement, database='fixture_db'):
        result = subprocess.run(['docker', 'exec', '-i', cls.pg, 'psql', '-X', '-q', '-A', '-t',
                                 '-v', 'ON_ERROR_STOP=1', '-U', 'fixture_user', '-d', database],
                                input=statement.encode(), check=True, capture_output=True, timeout=120)
        return json.loads(result.stdout)

    @classmethod
    def volume_sh(cls, script):
        subprocess.run(['docker', 'run', '--rm', '--network', 'none', '--entrypoint', 'sh',
                        '--mount', f'type=volume,src={cls.volume},dst=/files',
                        POSTGRES_IMAGE, '-c', script], check=True, timeout=120)

    def runtime_for_backup(self):
        rt = runtime.Runtime({'docker_config': self.config_dir.name, 'project': self.project,
                              'backup_dir': self.backup_root.name, 'file_volume': self.volume}, None)
        rt.current = {'sha': 'a' * 40, 'images': {s: TAR_IMAGE for s in ('web', 'server', 'sync')}}
        rt.before = [{'version': '1', 'checksum': 1, 'success': True}]
        return rt


@unittest.skipIf(not REQUIRED and not docker_available(),
                 'Docker unavailable; CI sets MOSS_DEPLOY_DOCKER_TESTS=required so this cannot be skipped there')
class OnlineBackupTest(BackupFixture):
    def test_offline_backup_rejects_running_services(self):
        rt = self.runtime_for_backup()
        with self.assertRaises(Rejected): rt.backup(999)
        self.assertFalse((Path(self.backup_root.name) / '999').exists())

    def test_online_backups_survive_writes_and_restore(self):
        rt = self.runtime_for_backup()
        before = {s: rt.inspect(s)['state'] for s in ('web', 'server', 'sync')}
        subprocess.run(['docker', 'run', '-d', '--name', self.writer,
                        '--label', 'com.docker.compose.project=' + self.project,
                        '--label', 'com.docker.compose.service=writer',
                        '--network', 'container:' + self.pg,
                        '--mount', f'type=volume,src={self.volume},dst=/files',
                        '--entrypoint', 'sh', POSTGRES_IMAGE, '-c', WRITER],
                       check=True, stdout=subprocess.DEVNULL, timeout=600)
        deadline = time.monotonic() + 120
        while True:
            count = self.query_json("SELECT json_build_object('n', count(*)) FROM files;")['n']
            if count >= 10: break
            if time.monotonic() > deadline: raise AssertionError('writer did not create files')
            time.sleep(0.2)
        try:
            for attempt in range(1, 21):
                rt.backup(attempt, online=True)
                for service in ('web', 'server', 'sync'):
                    self.assertTrue(rt.inspect(service)['state']['Running'])
        finally:
            subprocess.run(['docker', 'rm', '-f', self.writer], stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, timeout=60)
        after = {s: rt.inspect(s)['state'] for s in ('web', 'server', 'sync')}
        for service in ('web', 'server', 'sync'):
            self.assertEqual((after[service]['Running'], after[service]['StartedAt'], after[service]['Pid']),
                             (True, before[service]['StartedAt'], before[service]['Pid']))
        total_deleted = 0
        with tempfile.TemporaryDirectory(prefix='zd-n4-restore-') as restore_root:
            for attempt in range(1, 21):
                backup_dir = Path(self.backup_root.name) / str(attempt)
                metadata = json.loads((backup_dir / 'metadata.json').read_text())
                self.assertEqual(metadata['deployment_id'], attempt)
                self.assertEqual(metadata['baseline'], rt.current)
                self.assertEqual(metadata['migrations'], rt.before)
                self.assertEqual(set(metadata), {'deployment_id', 'baseline', 'migrations', 'created',
                                                 'deleted_during_backup'})
                deleted = metadata['deleted_during_backup']
                self.assertIsInstance(deleted, list)
                self.assertTrue(all(isinstance(value, str) for value in deleted))
                total_deleted += len(deleted)
                self.sql('DROP DATABASE IF EXISTS restore_db;', database='postgres')
                self.sql('CREATE DATABASE restore_db;', database='postgres')
                with (backup_dir / 'database.dump').open('rb') as source:
                    subprocess.run(['docker', 'exec', '-i', self.pg, 'sh', '-c',
                                    'exec pg_restore -U "$POSTGRES_USER" -d restore_db --exit-on-error'],
                                   stdin=source, check=True, stdout=subprocess.DEVNULL, timeout=120)
                folder = Path(restore_root) / str(attempt)
                folder.mkdir()
                with tarfile.open(backup_dir / 'files.tar.gz', 'r:gz') as archive:
                    archive.extractall(folder)
                self.assertFalse(any(p.parent == folder and p.name.startswith('upload-') and p.name.endswith('.tmp')
                                     for p in folder.rglob('*')))
                rows = self.query_json("SELECT coalesce(json_agg(json_build_object('id', id, "
                                       "'board_id', board_id, 'size', size)), '[]'::json) FROM files;",
                                       database='restore_db')
                by_id = {row['id']: row for row in rows}
                self.assertTrue(set(deleted) <= set(by_id))
                checked = 0
                for row in rows:
                    if row['id'] in deleted: continue
                    path = folder / row['board_id'] / row['id']
                    self.assertTrue(path.is_file(), 'restored attachment missing')
                    self.assertEqual(path.stat().st_size, row['size'])
                    checked += 1
                self.assertGreater(checked, 0)
        self.assertGreater(total_deleted, 0)


@unittest.skipIf(not REQUIRED and not docker_available(),
                 'Docker unavailable; CI sets MOSS_DEPLOY_DOCKER_TESTS=required so this cannot be skipped there')
class MissingAttachmentTest(BackupFixture):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.file_id = '11111111-1111-4111-8111-111111111111'
        cls.sql(f"INSERT INTO files VALUES ('{cls.file_id}','board_a','x',123,null,1);")
        cls.volume_sh(f"mkdir -p /files/board_a && head -c 123 /dev/urandom > /files/board_a/{cls.file_id}")

    def test_missing_disk_attachment_fails_backup(self):
        rt = self.runtime_for_backup()
        self.volume_sh(f"rm -f /files/board_a/{self.file_id}")
        with self.assertRaises(Rejected): rt.backup(1, online=True)
        partial = Path(self.backup_root.name) / '1'
        self.assertTrue(partial.is_dir())
        self.assertFalse((partial / 'metadata.json').exists())
        before = sorted(p.name for p in partial.iterdir())
        with self.assertRaises(FileExistsError): rt.backup(1, online=True)
        self.assertEqual(sorted(p.name for p in partial.iterdir()), before)
        self.assertFalse((partial / 'metadata.json').exists())
        for service in ('web', 'server', 'sync'):
            self.assertTrue(rt.inspect(service)['state']['Running'])


@unittest.skipIf(not REQUIRED and not docker_available(),
                 'Docker unavailable; CI sets MOSS_DEPLOY_DOCKER_TESTS=required so this cannot be skipped there')
class BrokenAttachmentTest(BackupFixture):
    def test_size_mismatch_fails_backup(self):
        rt = self.runtime_for_backup()
        file_id = '22222222-2222-4222-8222-222222222222'
        self.addCleanup(self.volume_sh, f'rm -f /files/board_a/{file_id}')
        self.addCleanup(self.sql, f"DELETE FROM files WHERE id='{file_id}';")
        self.volume_sh(f"mkdir -p /files/board_a && head -c 123 /dev/urandom > /files/board_a/{file_id}")
        self.sql(f"INSERT INTO files VALUES ('{file_id}','board_a','x',124,null,1);")
        with self.assertRaises(Rejected): rt.backup(11, online=True)
        self.assertFalse((Path(self.backup_root.name) / '11' / 'metadata.json').exists())

    def test_non_regular_attachment_fails_backup(self):
        rt = self.runtime_for_backup()
        file_id = '33333333-3333-4333-8333-333333333333'
        self.addCleanup(self.volume_sh, f'rm -f /files/board_a/{file_id}')
        self.addCleanup(self.sql, f"DELETE FROM files WHERE id='{file_id}';")
        self.volume_sh(f"mkdir -p /files/board_a && ln -s /dev/null /files/board_a/{file_id}")
        self.sql(f"INSERT INTO files VALUES ('{file_id}','board_a','x',123,null,1);")
        with self.assertRaises(Rejected): rt.backup(12, online=True)
        self.assertFalse((Path(self.backup_root.name) / '12' / 'metadata.json').exists())


if __name__ == '__main__': unittest.main()
