# usage: stack.sh <worktree>
. "$(dirname "$0")/env.sh"
WT=$1
( cd $WT/server && PORT=8080 ./build/install/moss-server/bin/moss-server 2>&1 | sed 's/^/[server] /' ) &
sleep 1
( cd $WT/sync && until curl -s -o /dev/null localhost:8080; do sleep 1; done; echo "[sync] server up"; PORT=1234 INTERNAL_PORT=1235 bun run src/index.ts 2>&1 | sed 's/^/[sync] /' ) &
( cd $WT/web && rm -f .env.local.n11; NEXT_PUBLIC_MOSS_API_URL=http://localhost:8080 NEXT_PUBLIC_MOSS_SYNC_URL=ws://localhost:1234 NEXT_PUBLIC_MOSS_TERMS_VERSION=2026-11-08 npx next dev -p 3000 2>&1 | sed 's/^/[web] /' ) &
wait
