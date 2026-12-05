---
id: gugd-playlist-spotify
title: Playlist Spotify come momento dell'attività (gran galà)
status: in-progress
impact: 2
urgency: 3
effort: L
delivery: deploy
surface: [web, functions, rules]
source: paolo
opened: 2026-12-05
started_at: 2026-12-05
touched: 2026-12-05
due: 2027-01-10
blocked_by: []
branch: task/gugd-playlist-spotify
worktree: /Users/paolocelestini/Developer/giovani-palo/.claude/worktrees/gugd-playlist-spotify
session: f1234309-9864-4298-b6ad-5db07637877a
stopped_at: "Review indipendente (PASS WITH CONCERNS) sistemata, 279 test emulatori e collaudo browser verdi; branch unito in main (33c05cb), niente deploy"
next: "Conferma di Paolo: secret SPOTIFY_TOKEN_KEY, redirect URI https://gugditalia.it/admin/spotify nella dashboard Spotify, deploy rules+indici → functions → hosting (sw v52); poi Collega Spotify con Claudio"
verified: "collaudo browser 390 px con emulatori e finto Spotify, 2026-12-05; non ancora con Spotify vero né Safari iOS"
links: ["docs/PLAYLIST_SPOTIFY.md", "docs/PROGRAMMA_A_MOMENTI.md"]
done_at:
---

## Contesto

Paolo, 5 dicembre: i ragazzi propongono canzoni per il gran galà cercandole su Spotify dentro l'app; le canzoni finiscono in una playlist privata e i ragazzi vedono cosa c'è già. Configurabile da admin, non hardcodata. È il tipo playlist di S5b in docs/PROGRAMMA_A_MOMENTI.md, con ricerca Spotify al posto del titolo libero.

## Fatto quando

- in produzione: un dirigente crea un momento playlist, collega Spotify, lo pubblica; i ragazzi da 14 anni cercano e aggiungono, sotto i 14 scrivono titolo e cantante, il genitore sceglie per chi;
- le canzoni arrivano davvero nella playlist privata dell'account di Claudio; le esplicite aspettano l'approvazione;
- dopo il galà "Apri la playlist ai ragazzi" mostra "Ascolta su Spotify";
- fuori: app iOS/Android, modifiche fatte a mano nell'app Spotify (non tornano nell'app).

## Da fare

- conferma di Paolo: creare il secret `SPOTIFY_TOKEN_KEY` (32 byte casuali);
- deploy con conferma: rules e indici (override collection group su `playlistState.nextSyncAt` e `songReports.uid`) → functions (`playlistAdmin`, `playlistParticipant`, `spotifyConnect`, `onPlaylistMomentChanged`, `playlistSyncSweep`, `momentsAdmin`, `momentsParticipant` e le cleanup) → hosting con bump del service worker;
- "Collega Spotify" con Claudio, playlist di prova, poi quella del galà;
- pagina privacy: Spotify fra i servizi usati per la ricerca dei brani;
- Safari su iPhone: pagina playlist e ricerca.

## Verificato

2026-12-05, emulatori sul Mac mini (copia separata in `~/qa`) e finto Spotify (`tools/qa-playlist`), browser a 390 px:

- ragazzo 16 anni: card nel programma, pagina scura e chiara, ricerca con copertine, esplicite in attesa, Annulla, "Scrivila tu", tetto "5 di 5", "Le tue proposte", Togli;
- ragazzo 12 anni: solo modulo titolo e cantante con l'avviso dei 14 anni;
- genitore con due figli: "Per chi?", aggiunta per la figlia;
- dirigente: Gestisci (rimuovi con annulla, approva, richieste da cercare con ricerca e collegamento, apri ai ragazzi), sync verificata sul finto Spotify;
- OAuth: scollega, ricollega lo stesso account (nessuna playlist doppia), account diverso con conferma e playlist ricreata subito sul nuovo account;
- guasti: 429 QUOTA_EXCEEDED in ricerca (messaggio, testo che resta, "Scrivila tu", pausa di un'ora con copertine a segnaposto), 503 sull'aggiunta (proposta accettata subito, ritentata dal worker);
- test: 270/270 emulatori (`npm run test:moments`), test client, accenti 55/55 sull'Air.

Dopo la review (2026-12-05): trigger `onSpotifyConnected` provato nell'emulatore (cambio account, playlist ricreata con 12 brani dopo la risposta), momento nascosto con card e "Le tue proposte" per chi ha proposto; 279/279 emulatori, 2006 test client (0 falliti), build ok.

Non ancora provato: Spotify vero, Safari iOS, il ritentativo dopo backoff (nell'emulatore lo sweep pianificato non gira; coperto dai test).
