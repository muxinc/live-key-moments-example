#!/bin/sh
# The backend check from docs/plan.md, end to end, on port 4110 and game test-backend.
#   backend/check/run-check.sh
# Starts the backend and a webhook forwarder, creates the game, pushes the test source for 120 s,
# posts one candidate after 60 s, runs moments-check.ts, then calls POST /end, checks its reply and
# that the stream ended with no clips left, and deletes the stream. It never prints a stream key
# and stops everything it started, whatever happens.
set -u
cd "$(dirname "$0")/../.."
GAME=test-backend
PORT=4110
BACKEND=http://localhost:$PORT
STATE=backend/state/$PORT
mkdir -p .secrets
rm -rf "$STATE"
pids=""
ended=no

end_game() {
  code=$(curl -s -o .secrets/end-reply.json -w '%{http_code}' -X POST "$BACKEND/games/$GAME/end")
  echo "POST /games/$GAME/end answered $code"
  [ "$code" = 200 ] && ended=yes
  [ "$code" = 200 ]
}

cleanup() {
  [ "$ended" = yes ] || end_game >/dev/null 2>&1
  for pid in $pids; do kill "$pid" 2>/dev/null; done
  pkill -f "forward-to $BACKEND" 2>/dev/null
  scripts/mux-env.sh node scripts/mux-test-stream.mjs delete "$GAME" >/dev/null 2>&1
  scripts/mux-env.sh node scripts/mux-cleanup.mjs --game "$GAME" --purge >/dev/null 2>&1
  rm -rf "$STATE"
}
trap cleanup EXIT INT TERM

scripts/mux-env.sh scripts/keychain-env.sh node backend/src/server.ts --port $PORT >.secrets/backend-check.log 2>&1 &
pids="$pids $!"
mux webhooks listen --forward-to "$BACKEND/webhooks/mux" >.secrets/webhooks-check.log 2>&1 &
pids="$pids $!"
for _ in $(seq 1 30); do curl -s "$BACKEND/games/none" >/dev/null 2>&1 && break; sleep 1; done

curl -s -X POST "$BACKEND/games" -d "{\"gameId\":\"$GAME\",\"home\":\"Home\",\"away\":\"Away\",\"players\":[\"Test Player\"]}" >/dev/null || exit 1
node backend/check/push-source.ts --game "$GAME" --seconds 120 &
pids="$pids $!"
echo "pushing for 120 s, candidate after 60 s"
sleep 60
curl -s -X POST "$BACKEND/games/$GAME/candidates" \
  -d '{"moment":true,"type":"three_pointer","start":20,"end":32,"importance":4,"summary":"Test three","scoreboard":null,"evidence":"check"}'
echo
scripts/mux-env.sh scripts/keychain-env.sh node backend/check/moments-check.ts --game "$GAME" --backend "$BACKEND"
status=$?

echo "--- step 5"
end_game || status=1
listing=$(scripts/mux-env.sh node scripts/mux-cleanup.mjs --game "$GAME" --check 2>&1)
echo "$listing" | grep -v "^asset .* clip " | sed 's/^/  /'
clips=$(echo "$listing" | grep -c "^asset .* clip ")
echo "clips left for $GAME: $clips"
[ "$clips" = 0 ] || status=1
echo "$listing" | grep -q "no live streams" && echo "the stream is no longer live" || { echo "the stream is still live"; status=1; }
echo "--- backend log"
grep -v "caprid" .secrets/backend-check.log | tail -20
exit $status
