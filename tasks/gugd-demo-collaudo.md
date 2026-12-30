---
id: gugd-demo-collaudo
title: Demo aggiornata per il collaudo a mano di Paolo (Spotify compreso)
status: needs-paolo
impact: 2
urgency: 3
effort: M
delivery: deploy
surface: [web, functions, rules]
source: paolo
opened: 2026-12-05
started_at: 2026-12-05
touched: 2026-12-05
due: 2026-12-12
blocked_by: ["decisione: Paolo fa il collaudo con docs/COLLAUDO_DEMO.md e dice quando ha finito, per richiudere la registrazione"]
branch:
worktree:
session:
stopped_at: "Hosting della demo a 5b35b72 dal 2026-12-30 (service worker v58, tema 2027, registrazione ancora aperta). Demo pronta il 2026-12-05: staging allineato a main (rules, indici, 45 functions, hosting b19e02f), secret Spotify su staging, seed con alias +ruolo e Gran galà con playlist in bozza, registrazione riaperta (solo email)"
next: "Paolo: Spotify (User Management e redirect demo), poi la scaletta di docs/COLLAUDO_DEMO.md; a fine prova richiudere la registrazione (Identity Platform + VITE_DEMO_SIGNUP_OPEN + hosting)"
verified: "2026-12-05: test emulatore demoSeedContent verde e multiStakeIsolation 151/151, seed da CLI con bozza sugli emulatori; su staging da utenti veri (custom token, REST): admin vede la bozza playlist-gala, spotifyConnect status none e start con redirect demo, rules 200 sulle proprie iscrizioni e 403 su quelle altrui, ragazzo12 non vede la bozza; pagina /login della demo nel browser con Crea un account e senza Google. Non provati: login con password, mail reali, Spotify vero (li fa Paolo)"
links: [docs/COLLAUDO_DEMO.md, docs/MULTI_PALO_DEMO.md]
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

- Paolo ha fatto il collaudo sulla demo con la scaletta (docs/COLLAUDO_DEMO.md).
- La registrazione della demo è di nuovo chiusa: `disabledUserSignup` true,
  `VITE_DEMO_SIGNUP_OPEN` tolta da `.env.staging`, hosting ripubblicato e
  verificato senza «Crea un account».
- I problemi trovati nel collaudo sono task a parte.

## Da fare

1. ~~Allineare staging a main~~ (2026-12-05: rules, indici, 45 functions con
   `--force` dopo il confronto, hosting; storage invariato dal 5/11).
2. ~~Secret Spotify su staging~~ (client secret copiato dal prod, token key nuova).
3. ~~Seed con alias, galà e ragazzo di 12 anni, reset + apply~~ (chiave SA
   temporanea creata e cancellata).
4. ~~Backfill publishedMoments~~ (7 attività, 0 da correggere).
5. ~~Scaletta~~: docs/COLLAUDO_DEMO.md.
6. ~~Riaprire la registrazione~~; richiuderla quando Paolo ha finito.

## Verificato

Vedi il campo `verified`. Login con password, mail vere e Spotify vero li
prova Paolo.
