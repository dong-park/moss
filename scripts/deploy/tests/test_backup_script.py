"""매일 도는 scripts/backup.sh가 옛 배치와 자리 배치에서 모두 첨부를 묶는지 본다."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / 'backup.sh'

# compose 파일은 server만 안다. 자리 배치의 server-a, server-b는 compose exec로 닿지 않는다.
FAKE_DOCKER = r"""#!/bin/sh
echo "$*" >> "$CALLS"
case "$*" in
  *"exec -T postgres"*) echo dump ;;
  *"ps -q postgres"*) echo pgid ;;
  "inspect "*pgid) echo moss ;;
  *"exec -T server"*)
    case " $RUNNING " in *" server "*) echo tar-server ;; *) echo 'service "server" is not running' >&2; exit 1 ;; esac ;;
  "ps "*com.docker.compose.project=moss*)
    for name in $RUNNING; do echo "id-$name $name"; done ;;
  "exec id-server"*) echo "tar-$2" ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
"""


class BackupScriptTest(unittest.TestCase):
    def run_backup(self, running):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        root = Path(root.name)
        (root / 'bin').mkdir()
        fake = root / 'bin/docker'
        fake.write_text(FAKE_DOCKER)
        fake.chmod(0o755)
        out = root / 'out'
        env = dict(os.environ, PATH='%s:%s' % (root / 'bin', os.environ['PATH']), CALLS=str(root / 'calls'),
                   RUNNING=running, BACKUP_DIR=str(out))
        result = subprocess.run(['sh', str(SCRIPT)], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        files = {path.name.split('-')[0]: path.read_text().strip() for path in out.iterdir()} if out.exists() else {}
        return result, files

    def test_every_layout_archives_attachments(self):
        for running, expected in (('postgres web server sync', 'tar-id-server'),
                                  ('postgres proxy web-a server-a sync-a', 'tar-id-server-a'),
                                  ('postgres proxy web-b server-b sync-b', 'tar-id-server-b')):
            with self.subTest(running=running):
                result, files = self.run_backup(running)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(files, {'moss': 'dump', 'files': expected})

    def test_no_server_fails(self):
        result, files = self.run_backup('postgres proxy web-a')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('server', result.stderr)


if __name__ == '__main__':
    unittest.main()
