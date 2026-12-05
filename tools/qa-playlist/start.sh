#!/usr/bin/env bash
# Gira SUL MINI (lanciato da run-on-mini.sh): finto Spotify, emulatori Firebase
# (auth, firestore, functions), seed e vite, tutto in un solo job. Resta in
# primo piano: `mini kill <id>` ferma ogni figlio. Solo dati e chiavi inventati.
set -u
cd "$(dirname "$0")/../.."
ROOT=$PWD
PROJECT=demo-room-planner
LOGS="${MINI_CACHE:-$HOME/.cache/gugd-qa}/qa-playlist-logs"
mkdir -p "$LOGS" "${TMPDIR:-/tmp}"

case "$PROJECT" in demo-*) ;; *) echo "Progetto non demo: stop"; exit 1;; esac

# 1. Env delle functions per l'emulatore (file ignorati da git, QA only).
KEY=$(node -e 'import("./tools/qa-playlist/qa-config.mjs").then(c=>console.log(c.QA_TOKEN_KEY+" "+c.QA_CLIENT_SECRET))')
printf 'SPOTIFY_TOKEN_KEY=%s\nSPOTIFY_CLIENT_SECRET=%s\n' "${KEY%% *}" "${KEY##* }" > functions/.secret.local
cat > functions/.env.local <<ENVEOF
APP_PUBLIC_URL=http://127.0.0.1:5173
SPOTIFY_API_BASE=http://127.0.0.1:8790/v1
SPOTIFY_TOKEN_URL=http://127.0.0.1:8790/api/token
SPOTIFY_AUTHORIZE_URL=http://127.0.0.1:8790/authorize
ENVEOF

# 2. Dipendenze, se mancano (node_modules non viaggia con la sync).
[ -d functions/node_modules ] || (cd functions && npm ci --no-audit --no-fund) || exit 1
[ -d node_modules ] || npm ci --no-audit --no-fund || exit 1

PIDS=()
cleanup() { rc=$?; trap - INT TERM EXIT; for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; pkill -P $$ 2>/dev/null; exit $rc; }
trap cleanup INT TERM EXIT
waitport() { for _ in $(seq 1 120); do curl -s -o /dev/null "http://127.0.0.1:$1/" && return 0; sleep 1; done; echo "porta $1 non risponde"; return 1; }

# 3. Finto Spotify.
FAKE_SPOTIFY_STATE="$LOGS/fake-spotify-state.json" node tools/qa-playlist/fake-spotify-server.mjs > "$LOGS/fake-spotify.log" 2>&1 &
PIDS+=($!)
waitport 8790 || exit 1

# 4. Emulatori.
firebase emulators:start --config firebase.qa-playlist.json --project "$PROJECT" --only auth,firestore,functions > "$LOGS/emulators.log" 2>&1 &
PIDS+=($!)
waitport 9199 && waitport 8180 && waitport 5101 && waitport 4000 || { tail -30 "$LOGS/emulators.log"; exit 1; }

# 5. Seed (aspetta da solo che le functions si carichino).
GCLOUD_PROJECT=$PROJECT FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 \
  FUNCTIONS_EMULATOR_HOST=127.0.0.1:5101 node tools/qa-playlist/seed.mjs 2>&1 | tee "$LOGS/seed.log"
SEED_RC=${PIPESTATUS[0]}

# 6. Vite con gli emulatori.
VITE_USE_EMULATORS=true VITE_EMULATOR_PROJECT_ID=$PROJECT VITE_DEFAULT_STAKE_ID=palo-demo VITE_DEFAULT_STAKE_NAME="Palo Demo" \
  npm run dev -- --host 127.0.0.1 --port 5173 --strictPort > "$LOGS/vite.log" 2>&1 &
PIDS+=($!)
waitport 5173 || { tail -20 "$LOGS/vite.log"; exit 1; }

echo
echo "=== QA PRONTO (seed rc=$SEED_RC) ==="
echo "App:          http://127.0.0.1:5173   (usa 127.0.0.1, non localhost: Spotify)"
echo "Emulator UI:  http://127.0.0.1:4000"
echo "Finto Spotify http://127.0.0.1:8790/__qa/state"
echo "Log sul mini: $LOGS"
wait
