#!/usr/bin/env bash
# 실험 스위치를 넣은 앱을 임시 폴더에 빌드한다. 이 리포의 앱 코드는 바꾸지 않는다.
# 마지막 줄에 measure.mjs --app 에 넘길 경로가 나온다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
dir="${1:-${TMPDIR:-/tmp}/moss-perf-exp}"
rm -rf "$dir"
mkdir -p "$dir"
git -C "$root" archive HEAD web shared | tar -x -C "$dir"
cd "$dir"
patch -p1 --no-backup-if-mismatch < "$here/experiments.patch"
cd web
bun install --frozen-lockfile
bash "$here/build.sh" "$dir/web"
echo "$dir/web"
