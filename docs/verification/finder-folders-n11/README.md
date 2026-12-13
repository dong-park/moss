# finder-folders N11 · 두 계정 통합 검증

2026-12-13. 줄기 `stem/finder-folders`(3028992)를 로컬 스택에 띄워 두 계정(Alice, Bob)으로 확인했다.
스크린샷은 큐 캡처 폴더(`~/.queue/moss/captures/110-*.png`)에 있다. 리포에는 넣지 않았다.

## 띄우는 법

- Postgres: `docker run -d --name moss-n11-pg -e POSTGRES_USER=moss -e POSTGRES_PASSWORD=moss -e POSTGRES_DB=moss -p 55432:5432 postgres:18-alpine`
- `env.sh` 를 만든다(값은 `openssl rand -hex 32`): `JWT_SECRET`, `SYNC_INTERNAL_SECRET`, `DATABASE_URL=jdbc:postgresql://localhost:55432/moss`, `DATABASE_USER/PASSWORD=moss`, `SYNC_INTERNAL_URL=http://127.0.0.1:1235`, `FILES_DIR`, `ALLOWED_ORIGINS=http://localhost:3000`, `MOSS_TERMS_VERSION=2026-11-08`.
- `server && ./gradlew installDist` 뒤 `bash stack.sh <워크트리>` — server 8080, sync 1234/1235, web 3000.
- 계정마다 헤드리스 Chrome 하나(`--headless=new --remote-debugging-port=934x --user-data-dir=...`). `node drv.mjs <포트> '<단계 JSON>'` 로 누른다.
- 메일 가입으로 Alice, Bob 을 만든다.

## 1. 줄기 전 → 줄기로 올린 뒤 B 가 같은 캔버스를 연다

1. 줄기 전 커밋(origin/main 983e1cf, Flyway V12)으로 띄운다.
2. Alice: 내 벽에 파일함 카드 → 들어가 「공유」(보드 c91b…). 안에 메모와 파일함 카드(보드 5eb4…, 메모 「청첩장 메모」). 서버 `boards.parent_id` 가 5eb4 → c91b 로 남는다.
3. Bob: 초대 링크로 참여. 공유 보드와 그 안 파일함을 연다.
4. 스택을 끄고 같은 DB 로 줄기 커밋을 띄운다. Flyway V13 이 `folders` 에 `f-c91b…` 를 만들고 두 보드를 그 폴더에 넣고, Bob 의 멤버 행을 `folder_members` 로 옮긴다.
5. Bob(같은 기기): 새로고침하면 Dexie v10 으로 올라가고 5eb4 가 「청첩장 메모」와 함께 열린다(공유 연결됨).
6. Bob(새 기기, 빈 프로필): 로그인 → Finder 「공유받은 폴더」에 Alice 의 폴더 → 두 캔버스를 더블클릭하면 서버에서 메모를 받아 연다. 다시 초대받지 않았다.

찾아서 고친 것: 5단계에서 Bob 의 옛 원격 사본 보드를 Dexie 마이그레이션이 감싸 만든 폴더가 remote 표시 없이 생겨 Bob 의 root 트리(위치)에 떴다. `/me/folders` 가 편집자로 알려 준 폴더는 원격 사본으로 바꾸고 서버 이름을 쓴다(`membership.ts applyServerFolders`).

## 2. 폴더 공유 → B 의 Finder

1. Alice: Finder → root 에 새 폴더 「가족여행」 → 「폴더 공유」(초대 링크 복사).
2. Bob: 링크로 참여 → 홈으로 가서 Finder 가 「가족여행」에서 열린다. 맨 위 「공유받은 폴더」에 「가족여행 · Alice」.
3. Alice: 가족여행 안에 새 캔버스 → 메모.
4. Bob: Finder 를 닫았다 다시 열면 가족여행 안에 그 캔버스가 있고, 열면 Alice 의 메모가 보인다.

찾아서 고친 것: 폴더 초대를 수락하면 `/b/<폴더 id>` 로 가서 「이 보드를 볼 수 없어요」가 떴다. 수락 응답의 `kind: "folder"` 를 보고 홈으로 가서 Finder 를 그 폴더에서 연다(`InviteRoute`, `finderStore.openFinderAt`).

## 3. 백업 zip

`MOSS_BACKUP_ZIP=<사본> MOSS_BACKUP_OUT=<json> npx vitest run folderMigrationImport` — 사본 `moss-backup-2026-09-29.moss.zip`: 노트 7(메모 3, 파일함 카드 4) → 불러온 뒤 메모 3, 파일함 카드 0, 연결선 0→0, 폴더 2, 보드 5.

## 남은 것

- 서버에 보드 이름 바꾸기 API 가 없다. Finder 「새 캔버스」는 만들자마자 서버에 「새 캔버스」로 올라가 뒤에 바꾼 이름이 다른 멤버 Finder 에 안 간다(탭은 문서 이름을 써서 맞다).
