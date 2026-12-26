# N8 실제 이미지 자리 배포 시험 인계

## 만든 것
- `run.py`: `python3 deploy/rehearsal/slots/run.py --images zd-n8 --output 결과.json`.
  기본 2회 연속 실행, 시험 15개 구현, 시험별 요청·실패·최장 실패·동기화 끊김·쓴 글·유실 수 기록.
  SIGKILL 시험용 `--worker` 모드 포함.
- `harness.py`: 격리 fixture(모든 이름 `zd-n8-`, compose의 `moss_` 잔존 검사), 실제 Flyway 기록을 만드는 MigrationLab,
  FakeGitHub, 로컬 이미지 매핑, 실제 계정·보드·첨부, 스모크·프로브 구동, 정리·볼륨 CreatedAt 검증.
- `probe_driver.mjs`: `scripts/deploy/probe`의 `probeHttp`/`probeSync`를 시험 시작부터 끝까지 돌리고 STOP으로 요약.
- `smoke.mjs`: 프록시 경유 web `/api/deployment` sha, server `/health`, 실제 로그인, 두 클라이언트 쓰기, 새 클라이언트 읽기.
- 실제로 부른 것: `SlotRuntime`, `apply_slots`, `adopt`, `recover_slots`, `rollback_slots`, `restore_current`,
  `agent.reconcile`, `agent.apply`, compose/healthcheck/백업/프록시/Flyway.
- 바꿔 끼운 것: GitHub 통신, 이미지 pull·서명 확인, smoke. 하네스 한정으로 `sync_ready_timeout_seconds=8`,
  `recovery_wait_seconds=20`을 썼다.

## 실제로 확인한 결과
- 시험 6 PASS (1회): `--images zd-n8 --output /tmp/zdn8-one.json --rounds 1 --only 6`.
  요청 760, 실패 0, 최장 실패 0ms, 동기화 끊김 0ms, 쓴 글 38, 유실 0, server/sync 컨테이너 id 유지.
- 시험 1 PASS (1회): `--images zd-n8 --output /tmp/zdn8-t1.json --rounds 1 --only 1`.
  요청 1448, 실패 376, 최장 실패 15310ms(멈춘 시간), 동기화 끊김 10479ms, 쓴 글 73, 유실 0, 배포 성공.
- 시험 2~5, 7~15는 구현만 했고 아직 통과를 확인하지 않았다. 전체 15개 2회 연속 결과 JSON은 아직 없다.
- 시험 2·7의 이전 1회 실행은 하네스 결함(각각 legacy 판정, 백업 이미지 매핑) 때문에 무효다. 시험 7은 잘못된
  이유(백업 실패)로 PASS가 찍혔다. 백업 매핑은 고쳤고 시험 1로 확인했다.
- 마지막 확인 기준으로 `zd-n8-` 컨테이너·볼륨·네트워크는 없고 `moss_pgdata`/`moss_filedata` CreatedAt은 같다.

## 찾은 문제 (고치지 않음, 범위 밖)
- `scripts/deploy/slots.py`의 `deployment_probe`가 실제 sync 이미지에서 항상 None을 낸다.
  busybox `nc`가 stdin EOF에서 응답을 읽기 전에 끝나고 `node:http` 기반 내부 `/deployment`가 응답하지 않는다.
  재현: sync 컨테이너에서
  `printf 'GET /deployment HTTP/1.0\r\nHost: x\r\nx-moss-internal: %s\r\nConnection: close\r\n\r\n' "$SYNC_INTERNAL_SECRET" | nc -w 5 127.0.0.1 "${INTERNAL_PORT:-1235}"`
  는 빈 출력으로 0 종료. EOF 전에 `; sleep 0.3`을 넣으면 200 ready JSON이 나온다.
  그래서 `wait_sync_state`가 항상 시간 초과한다. 시험 5·8·9·10·11·14와 시험 12·13의 switch·sync·smoke 단계,
  시험 3·4 adopt는 이 문제로 실패할 가능성이 높다.
- `release.validate`는 full manifest에 `service_shas`를 금지하지만 브리프는 release마다 `service_shas`를 맞추라고 한다.
  하네스에서만 `service_shas`를 허용하도록 validate를 패치했다.

## 다음 할 일
- 고친 하네스로 시험 2~5, 7~15를 먼저 1회씩 돌려 하네스 결함과 배포 프로그램 FAIL을 가른다.
- `deployment_probe` 문제를 N7 범위에서 고칠지 결정한다. 고치지 않으면 FAIL과 재현 절차를 결과에 남긴다.
- 전체 시험을 두 번 연속 돌려 결과 JSON과 정리·볼륨 불변 증거를 확인하고 `deploy/rehearsal/README.md`에 사용법을 적는다.
