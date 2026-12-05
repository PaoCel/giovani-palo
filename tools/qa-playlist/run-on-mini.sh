#!/usr/bin/env bash
# Collaudo playlist: un solo comando dall'Air.
#   tools/qa-playlist/run-on-mini.sh            avvia sul mini e apre i tunnel
#   tools/qa-playlist/run-on-mini.sh stop       ferma il job e chiude i tunnel
#   tools/qa-playlist/run-on-mini.sh status     job vivi e tunnel
#   tools/qa-playlist/run-on-mini.sh seed       rilancia solo il seed (sul mini)
# Va lanciato dalla radice del repo (o del worktree). Mai verso Firebase vero:
# progetto demo-room-planner, emulatori sul mini, finto Spotify.
set -u
cd "$(git rev-parse --show-toplevel)" || exit 1
PORTS="5173 9199 8180 5101 8790 4000"
JOBFILE="${TMPDIR:-/tmp}/qa-playlist.job"

case "${1:-start}" in
  stop)
    [ -f "$JOBFILE" ] && mini kill "$(cat "$JOBFILE")"; rm -f "$JOBFILE"
    mini tunnel --close
    exit 0;;
  status) mini jobs; mini tunnel; exit 0;;
  seed)
    exec mini --no-lock 'GCLOUD_PROJECT=demo-room-planner FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 FUNCTIONS_EMULATOR_HOST=127.0.0.1:5101 node tools/qa-playlist/seed.mjs';;
esac

mini ping || { echo "Il mini non risponde."; exit 1; }
OUT=$(mini --bg --no-lock --env 'TMPDIR=$MINI_CACHE/tmp' 'mkdir -p $TMPDIR && bash tools/qa-playlist/start.sh' 2>&1) || { echo "$OUT"; exit 1; }
echo "$OUT"
JOB=$(echo "$OUT" | grep -Eo '[A-Za-z0-9_-]*[0-9]{4,}[A-Za-z0-9_-]*' | tail -1)
echo "$JOB" > "$JOBFILE"
# Tunnel già aperto (run precedente) = ok; altrimenti lo apre.
if mini tunnel 2>/dev/null | grep -q 5173; then echo "Tunnel già aperti."; else mini tunnel $PORTS || echo "ATTENZIONE: tunnel non aperto."; fi
echo "Job $JOB. Attendo che sia pronto (npm ci e seed possono volerci minuti)..."
for _ in $(seq 1 240); do
  LOG=$(mini logs "$JOB" 60 2>/dev/null)
  echo "$LOG" | grep -q "QA PRONTO" && { echo "$LOG" | sed -n '/QA PRONTO/,$p'; break; }
  echo "$LOG" | grep -q "__mini_exit_" && { echo "$LOG" | tail -25; echo "Il job è terminato prima di essere pronto."; exit 1; }
  sleep 5
done
echo "Stop: tools/qa-playlist/run-on-mini.sh stop   (oppure: mini kill $JOB)"
