---
id: gugd-demo-collaudo
title: Demo aggiornata per il collaudo a mano di Paolo (Spotify compreso)
status: backlog
impact: 2
urgency: 3
effort: M
delivery: deploy
surface: [web, functions, rules]
source: paolo
opened: 2026-12-05
started_at:
touched: 2026-12-05
due: 2026-12-12
blocked_by: []
branch:
worktree:
session:
stopped_at: ""
next: ""
verified: ""
links: []
done_at:
---

## Contesto

Paolo vuole provare a mano sulla demo (giovani-palo-staging, demo.gugditalia.it) tutte le situazioni, senza toccare la produzione: playlist Spotify del galà, genitore che iscrive il figlio, password dimenticata, iscrizione nuova, ecc.

Decisioni di Paolo (2026-12-05):
- Spotify sulla demo: il SUO account Spotify, con una sua playlist di prova (mai quella di Claudio). Lui si aggiunge in User Management dell'app su developer.spotify.com e aggiunge il redirect https://demo.gugditalia.it/admin/spotify.
- Email degli account demo: alias della sua Gmail per ruolo (+admin, +dirigente, +ragazzo, +ragazzo12, +genitore…), così reset password e mail arrivano; allowlist EMAIL_ALLOWLIST di staging da aggiornare.
- Registrazione sulla demo: riaperta solo per la prova (disabledUserSignup false), richiusa quando Paolo dice che ha finito.

Da fare:
1. Allineare staging a main (ultimo deploy 2026-11-11): rules, indici, storage, functions (per nome o --force come da docs/MULTI_PALO_DEMO.md, account paolo.celestini97), hosting dallo specchio pulito di main sul mini.
2. Secret Spotify su staging: SPOTIFY_CLIENT_SECRET copiato dal prod senza stamparlo, SPOTIFY_TOKEN_KEY nuovo (casuale); SPOTIFY_CLIENT_ID se serve in functions/.env.giovani-palo-staging.
3. seed-demo: email ad alias per ruolo, attività Gran galà demo con momento playlist in bozza (Paolo collega Spotify e pubblica), ragazzi sopra e sotto i 14 anni, genitore con due figli; reset + apply su staging (chiave SA temporanea poi cancellata).
4. Backfill publishedMoments su staging.
5. Scaletta di prova per Paolo (doc nel repo o artifact) con tutte le situazioni e cosa aspettarsi.
6. Riaprire la registrazione; richiuderla a fine prova.

## Fatto quando

- criteri di accettazione: cosa deve essere vero, osservabile, perché il task
  sia chiuso (e cosa resta fuori, se serve dirlo)

## Da fare

- passi concreti, nell'ordine in cui vanno fatti

## Verificato

Cosa è stato provato davvero e come (configurazione, account, data). Vuoto
finché non c'è niente di provato: "dedotto dal codice" si scrive così.
