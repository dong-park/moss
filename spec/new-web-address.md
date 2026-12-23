# 새 웹 주소 `memo.dooda.space` 열기

웹만 새 주소로 연다. API, 동기화, `/mcp`, 토큰 발급자는 `moss.dongpark.dev`에 그대로 둔다. 데스크톱 앱과 AI 앱 연결은 옛 주소를 계속 쓴다.

```
memo.dooda.space ─┐             ┌ API·동기화·MCP
                   ├─ 같은 웹 ───┤ moss.dongpark.dev
moss.dongpark.dev ─┘             └ 그대로
```

## 순서

앞 단계를 확인한 뒤 다음으로 간다. 3번까지는 사용자에게 보이는 변화가 없다. **5번 머지는 1~4번이 끝난 뒤에만 한다.** 먼저 머지하면 옛 주소의 옮기기 단추가 열리지 않는 주소로 보낸다.

1. **도메인**: `dooda.space`를 `dongpark.dev`와 같은 Cloudflare 계정에 둔다. 터널은 같은 계정의 도메인만 받는다. 확인: `dig +short NS dooda.space`가 Cloudflare 네임서버를 낸다.
2. **서버의 허용 출처**: 운영 환경 파일의 `ALLOWED_ORIGINS`에 `https://memo.dooda.space`를 쉼표로 더한다. 기존 값은 지우지 않는다. `server`만 지금 이미지로 다시 띄운다. `PUBLIC_BASE_URL`, `MCP_RESOURCE_URL`은 바꾸지 않는다. 확인:
   ```sh
   for o in https://moss.dongpark.dev https://memo.dooda.space https://evil.example; do
     curl -s -o /dev/null -D - -X OPTIONS https://moss.dongpark.dev/me/boards \
       -H "Origin: $o" -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: authorization' \
       | grep -i '^access-control-allow-origin' || echo "$o 거절"
   done
   ```
   앞의 둘은 자기 주소가 나오고 셋째는 거절된다.
3. **Google 로그인**: 웹 클라이언트의 승인된 JavaScript 원본에 `https://memo.dooda.space`를 더한다. 옛 원본은 남긴다. 반영에 몇 분에서 몇 시간이 걸린다.
4. **터널과 DNS**: cloudflared ingress에 아래 규칙을 마지막 catch-all 앞에 넣는다. DNS에는 `memo`를 `<터널 id>.cfargotunnel.com`으로 가리키는 프록시 CNAME을 만든다. 인증서는 Cloudflare가 만든다.
   ```yaml
   - hostname: memo.dooda.space
     service: http://localhost:3001
   ```
   확인: `cloudflared tunnel ingress validate` 뒤에 다시 띄운다. `https://memo.dooda.space/about`이 200이고 로그인이 된다. 새 주소에 API 경로는 열지 않는다.
5. **웹 배포**: 이 변경을 `main`에 머지한다.
6. **자료 옮기기**: 기기와 브라우저마다 옛 주소를 열고 「자료 옮기기」를 누른다. 표의 숫자가 모두 같아야 끝난 것이다.
7. **Google 브랜딩**: 앱 이름, 로고, 홈페이지(`https://memo.dooda.space/about`), 약관·개인정보 주소, 승인된 도메인(`dooda.space` 추가)을 한 번에 바꾸고 재인증을 한 번 요청한다. 새 도메인은 Search Console에서 소유 확인을 먼저 한다.

## 약관 버전

- 약관과 개인정보 처리방침은 이름, 주소, 시행일만 바뀌었다. 시행일은 실제 배포일과 맞춘다.
- 서버는 약관 버전을 **새 가입에서만** 확인한다. 기존 사용자에게 다시 묻는 기능은 없다.
- 버전을 올리면 서버 환경값, GitHub 환경 변수, 배포 설정의 `public_config`, 기준 지문을 함께 바꿔야 한다. 이 변경을 넘는 자동 롤백은 지원하지 않는다. `deploy/README.md`의 공개 설정 변경 절차를 따른다.

## 넘기기 규칙

| 옛 주소를 연 곳 | 결과 |
|---|---|
| 옮기기를 빠짐없이 끝낸 브라우저 | 같은 경로의 새 주소로 간다 |
| 끝내지 않은 브라우저 | 지금 화면과 옮기기 안내가 보인다 |
| 데스크톱 앱, `/desktop-auth` | 넘기지 않는다 |
| API, 동기화, `/mcp` | 웹 화면의 스크립트가 넘기므로 영향이 없다 |

옮긴 브라우저에서 옛 자료를 다시 봐야 하면 `https://moss.dongpark.dev/?stay=1`을 연다. 옛 자료는 지우지 않는다.

## 되돌리기

- **웹**: `control.py rollback-previous`로 이전 웹 이미지를 띄운다. 넘기기 스크립트가 사라져 옛 주소가 다시 열린다. 옛 주소의 자료는 옮긴 시점 그대로다. 서버에 저장된 보드는 두 주소에서 같다.
- **새 주소**: DNS의 `memo`와 ingress 규칙을 지운다. 옮긴 사람이 있으면 웹을 먼저 되돌린다. 순서가 바뀌면 옮긴 브라우저가 닫힌 주소로 간다.
- **서버**: `ALLOWED_ORIGINS`에서 새 주소를 뺀다.

## 치울 때

모든 기기가 옮기면 `web/src/state/move`의 옮기기 코드, `components/move`, `/move`를 지운다. 넘기기 스크립트는 옛 웹 주소를 닫을 때까지 둔다.
