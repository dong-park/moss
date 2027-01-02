#!/usr/bin/env bash
# 배포용 빌드. 서버 주소는 아무도 듣지 않는 로컬 포트로 묶어 운영 서버에 닿지 않게 한다.
set -euo pipefail
cd "${1:-$(cd "$(dirname "$0")/../.." && pwd)}"
export NEXT_TELEMETRY_DISABLED=1
export NEXT_PUBLIC_MOSS_API_URL=http://127.0.0.1:3390
export NEXT_PUBLIC_MOSS_SYNC_URL=ws://127.0.0.1:3390
bun run build
