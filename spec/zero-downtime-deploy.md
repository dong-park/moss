# 무중단 배포 약속

2026-12-26 합의. 배포할 때 웹과 API 요청은 하나도 실패하지 않는다. 동기화는 10초 안에 다시 붙고 쓴 글은 남는다.
기기가 한 대라서 기기 장애는 막지 못한다. 근거 사례: Figma는 연결을 닫고 저장을 기다린다. Hocuspocus를 겹쳐 띄우면 사용자가 두 서버로 갈린다(hocuspocus#148).

## 1. 자리

- 서비스 이름은 `web-a` `web-b` `server-a` `server-b` `sync-a` `sync-b` `proxy` `postgres`다. 한 서비스에서 평소에는 한 자리만 돈다.
- 자리마다 이미지와 SHA를 따로 받는다: `WEB_A_IMAGE` `WEB_A_RELEASE_SHA`, 나머지도 같은 꼴이다.
- 자리 컨테이너는 호스트 포트를 열지 않는다. `restart: unless-stopped`다. 내린 자리는 `docker stop` 뒤 지운다. 그래야 재부팅 때 되살아나지 않는다.
- `postgres`에도 `restart: unless-stopped`를 둔다. 2026-12-25 장애 원인이 이 설정의 빈자리였다.

## 2. 프록시

- `proxy`는 버전과 digest를 고정한 nginx 컨테이너다. 호스트 포트를 물려받는다: `127.0.0.1:3001`→web 3000, `127.0.0.1:8080`→server 8080, `127.0.0.1:1234`→sync 1234. Cloudflare Tunnel 설정은 바꾸지 않는다.
- 도커 네트워크 별칭 `web` `server` `sync`를 프록시가 갖는다. 그래서 `http://server:8080`, `http://sync:1235`, `http://web:3000`이 그대로 통한다. 1235는 호스트에 열지 않는다.
- 지금 켜진 자리는 `active.json` 하나가 정한다: `{"web":"a","server":"a","sync":"a"}`. nginx 설정은 여기서 만든다.
- 이름은 요청 때마다 `resolver 127.0.0.11 valid=1s`와 변수로 푼다. 컨테이너가 재시작해 IP가 바뀌어도 이어진다.
- `X-Forwarded-*`와 `Host`는 받은 그대로 넘긴다. 덧붙이지 않는다. `TRUSTED_PROXY_HOPS=1`이 그대로 맞아야 한다.
- WebSocket과 SSE를 넘긴다. 본문 크기는 제한하지 않는다. 요청과 응답을 버퍼에 모으지 않는다. 긴 연결은 1시간까지 둔다.
- `worker_shutdown_timeout`을 두지 않는다. 웹만 바꿀 때 동기화 연결이 끊기면 안 된다.
- 실패한 요청을 다른 자리로 다시 보내지 않는다.

`scripts/deploy/proxy.py`의 함수(N5가 만들고 N7이 쓴다):

```python
SLOTS=('a','b'); SLOTTED=('web','server','sync')
def other(slot): ...                         # 'a'→'b'
def read_active(directory): ...              # active.json. 없거나 틀리면 Rejected
def render(active): ...                      # nginx 설정 글자열
def switch(directory, changes, run): ...     # changes={'web':'b'}. run(args)는 프록시 컨테이너 안에서 명령을 돈다
```

설정 폴더는 `MOSS_PROXY_DIR`이다. 배포 파일을 새로 깔아도 지워지지 않는 자리에 두고 `initialize(directory, active)`로 처음 한 번 만든다.
`switch`는 새 설정이 실제로 받기 시작한 것을 지문으로 확인하고 돌아온다. `switch`는 새 설정을 옆 파일에 쓰고 fsync한다. `nginx -t`가 통과하면 이름을 바꿔 끼우고 `nginx -s reload`를 한다. 실패하면 옛 설정과 `active.json`이 그대로 남고 `Rejected`를 던진다.

## 3. DB 변경

- V15부터 마이그레이션 첫 줄에 `-- moss:online` 또는 `-- moss:offline`을 쓴다. 옛 파일(V14까지)은 고치지 않는다. 고치면 Flyway 체크섬이 깨진다.
- online은 옛 server·sync가 새 스키마에서 그대로 도는 변경이다. 표 추가, 기본값이 있거나 null인 칸 추가, 인덱스 추가가 여기에 든다. 한 트랜잭션으로 돈다.
- 칸·표 삭제, 이름 변경, 형 변경, `SET NOT NULL`, 기존 표에 제약 추가, `CONCURRENTLY`, 기존 행 갱신·삭제는 offline이다. 모르는 문장도 offline이다.
- Flyway는 `lock_timeout` 2초, `statement_timeout` 60초로 돈다. offline은 시간 제한을 두지 않는다.

`scripts/deploy/migrations.py`(N3이 만들고 N7이 쓴다):

```python
def classify(directory, after): ...   # after=지금 운영 버전(정수). {'mode':'none'|'online'|'offline','versions':[15,16]}
```

V15부터 표시가 없거나, online 표시인데 내용이 online이 아니면 `Rejected`다. offline 표시는 내용이 online이어도 받고 offline으로 다룬다. CI에서도 돈다.
online 여러 개는 한 트랜잭션으로 묶는다(`group`). 하나가 실패하면 모두 남지 않는다.

## 4. 백업

`Runtime.backup(attempt, online=False)`. `online=True`는 서비스를 멈추지 않는다. DB를 먼저, 첨부를 나중에 뜬다.
뜬 뒤 DB 덤프의 `files` 행마다 첨부가 있는지 본다. 없으면 지금 DB에서도 지워진 행일 때만 통과하고, 그 id를 `metadata.json`의 `deleted_during_backup`에 적는다. 아니면 백업 실패다.
sync 메모리에 있던 마지막 몇 초는 덤프에 없을 수 있다. 브라우저가 다시 보낸다.

## 5. 동기화 교대

- sync는 준비를 모두 마친 뒤 Postgres 세션 advisory lock 하나를 잡고서야 접속을 받는다. 잠금은 업무용 풀이 아니라 전용 연결이 쥔다.
- 잠금을 기다리는 동안 내부 `/deployment`는 `{"status":"standby","sha":…}`를 준다. 컨테이너 healthcheck는 standby도 정상으로 본다. 1234의 요청은 503이다.
- 종료할 때는 저장을 모두 마친 뒤 잠금을 푼다. 저장에 실패하면 지금처럼 exit 1이다.
- 잠금 연결을 잃으면 곧바로 새 입력을 막고 저장을 시도한 뒤 exit 1로 끝난다. 컨테이너가 다시 떠서 잠금을 기다린다.
- 그래서 켜고 끄는 신호가 따로 없다. 새 것은 옛 것이 끝나는 순간 스스로 시작한다. 두 개가 함께 보드를 열 수 없다.

## 6. 배포 순서 (N7)

migration이 none·online이면:

1. 받기와 검증 → 지금 버전 smoke → 켠 채 백업
2. 새 server(Flyway) → 새 web → 새 sync(standby)를 빈 자리에 띄운다. 하나라도 준비가 안 되면 새 자리를 지우고 `failure`로 끝낸다. 옛 것은 계속 돈다.
3. 프록시를 server, web 순서로 돌린다.
4. 옛 sync를 멈춘다. 저장 완료 표시를 확인한다. 새 sync가 ready가 되면 프록시를 돌린다.
5. 공개 주소로 smoke. 실패하면 프록시를 옛 자리로 돌리고 옛 sync를 다시 켠다.
6. 성공하면 옛 자리를 멈추고 지운다. 처리 중이던 요청은 90초까지 기다린다.

offline이면 지금 순서대로 모두 멈추고 백업한 뒤 바꾼다. web만 바뀐 배포는 web 자리만 바꾼다.
중간에 죽으면 journal과 `active.json`으로 어느 자리가 켜져 있는지 판단한다. 모르면 자동으로 고치지 않고 멈춘다.

### 지금 방식과 함께 두기

- 운영 설정 `config.json`의 `layout`이 `slots`일 때만 6절대로 한다. 없으면 지금 코드가 그대로 돈다. 지금 코드의 동작과 테스트는 바꾸지 않는다.
- 새 코드는 `scripts/deploy/slots.py`에 둔다. `agent.py`와 `control.py`는 layout을 보고 갈라 주기만 한다.
- `control.py adopt-slots`가 지금 배치를 자리 배치로 옮긴다. 한 번만 쓰고 잠깐 멈춘다. 모두 멈춤 → 백업 → 프록시와 `a` 자리로 켬 → smoke. 실패하면 옛 배치로 되돌린다. 돌던 sync 이미지가 잠금을 쓰지 않으면 옮기지 않는다.
- DB 변경의 online·offline은 리허설 증거의 `migration_mode`로 안다. 리허설이 baseline의 마지막 버전으로 `migrations.py`를 돌려 넣는다. 없으면 offline이다.
- 교대하기 전에 돌고 있는 sync가 advisory lock을 쥐고 있는지 `pg_locks`에서 확인한다. 아니면 교대하지 않고 offline 순서로 간다.
- 자리 배치에서는 실패해도 돌고 있는 옛 자리를 멈추지 않는다. 멈춰야 하는 것은 offline 순서뿐이다.

## 7. 클라이언트

재접속은 1초에서 시작해 최대 3초다. 무작위 지연을 섞는다. 인증 거절(4403 등)은 지금처럼 다시 붙지 않는다.

## 8. 나누기

| 노드 | 고치는 곳 | 고치지 않는 곳 |
|---|---|---|
| N1 재접속 | `web/src/state/collab/**` | 나머지 |
| N2 측정 | `scripts/deploy/probe/**` | 나머지 |
| N3 DB | `server/**/Database.kt`와 그 테스트, `scripts/deploy/migrations.py`, `scripts/deploy/tests/test_migrations.py`, `.github/workflows/ci.yml` | `runtime.py` `agent.py` |
| N4 백업 | `runtime.py`의 `backup`, `scripts/deploy/tests/test_online_backup.py` | `agent.py`, `runtime.py`의 다른 함수 |
| N5 프록시 | `deploy/compose.slots.yml`, `scripts/deploy/proxy.py`, `scripts/deploy/tests/test_proxy.py`, `deploy/proxy/**` | `deploy/compose.runtime.yml` |
| N6 동기화 | `sync/**` | 나머지 |
| N7 배포 | `scripts/deploy/**`, `.github/workflows/release.yml`, `deploy/compose.runtime.yml` | 앱 코드 |
| N8 시험 | `deploy/rehearsal/**` | |

운영 기기, Cloudflare, 공개 주소는 N9 전까지 아무도 건드리지 않는다.
