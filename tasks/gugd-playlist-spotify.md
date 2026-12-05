---
id: gugd-playlist-spotify
title: Playlist Spotify come momento dell'attività (gran galà)
status: needs-paolo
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
blocked_by: ["decisione: Paolo collega la playlist del galà e fa la prova"]
branch:
worktree:
session: f1234309-9864-4298-b6ad-5db07637877a
stopped_at: "Skeleton di programma e playlist in produzione il 2026-12-05 da 9f525d1: momentsAdmin e spotifyConnect, publishedMoments del Gran Galà 0->1 (ricontrollo 0 differenze), hosting sw v54, bundle live uguale alla build, callable 401, log senza errori"
next: "Paolo: guarda lo skeleton dall'attività Gran Galà e dalla playlist, collega e prova; poi condivide"
verified: "test 2006 client e 307 emulatore, build, QA browser 390 px con Spotify finto rallentato, review indipendente; deploy verificato 2026-12-05; non ancora con Spotify vero né Safari iOS"
links: [docs/PLAYLIST_SPOTIFY.md, docs/PROGRAMMA_A_MOMENTI.md]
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

- "Collega Spotify" con Claudio, playlist di prova, poi quella del galà;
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

Produzione, 2026-12-05 (copia isolata di `d8a82da`): secret `SPOTIFY_TOKEN_KEY` versione 1; rules e indici (ruleset live uguale a `main`, override `playlistState.nextSyncAt` e `songReports.uid` presenti); 11 functions per nome (`playlistAdmin`, `playlistParticipant`, `spotifyConnect`, `onSpotifyConnected`, `onPlaylistMomentChanged`, `playlistSyncSweep`, `momentsAdmin`, `momentsParticipant`, `onMomentRegistrationChanged`, `onMomentsActivityDeleted`, `onMomentsUserDeleted`), callable senza login a 401 strutturato; hosting con service worker v52 e bundle servito uguale alla build, privacy con Spotify visibile su gugditalia.it/privacy.

Playlist esistente, 2026-12-05: spec nella sezione "Playlist esistente" di `docs/PLAYLIST_SPOTIFY.md`; review indipendente BLOCKED due volte (useNewPlaylist interrotta, cache remota usata come verità, tetto aggirabile, caricamento infinito, voti dei brani del link invisibili), poi PASS; 302/302 emulatori, client verdi (accenti sull'Air), build ok. Collaudo browser 390 px con finto Spotify: link sbagliato e inesistente con errore sotto il campo, collegamento con nome e playlist non rinominata, 4 + 12 brani senza doppioni, vista ragazzi con i brani del link e "Ascolta su Spotify", "È già in playlist." senza scalare il tetto, togli e riproponi di un brano del sito che scala il tetto, "Aggiunta col link: si toglie da Spotify." in Gestisci.

Ricerca con la tastiera aperta, 2026-12-05 (segnalazione di Paolo: i risultati non scorrevano finché non si chiudeva la tastiera): ogni `AppModal` segue il visual viewport mentre la tastiera è su (`useVisualViewportBox`, `data-keyboard`), il foglio sta sopra la tastiera e il corpo scorre; nella ricerca il campo resta fisso in cima, trascinare la lista o premere "Cerca" chiude la tastiera, una ricerca nuova riparte dal primo risultato. Più fluidità: fogli della playlist che salgono dal basso, "+" che diventa spunta con un piccolo rimbalzo, e alla chiusura della ricerca la pagina scende sull'ultima canzone aggiunta e la illumina. Provato in Chrome a 375 px con il componente vero e una ricerca finta (tastiera simulata a 470 px: foglio 12-470, corpo scorrevole, campo fisso; trascinamento di 30 px chiude la tastiera, 5 px no); 2007/2007 test client, tsc ok. Non provato: tastiera vera di Safari iOS e lo scorrimento sulla canzone (serve login e Spotify vero).

In produzione il 2026-12-05 (conferma di Paolo): solo hosting da una copia pulita di `9cf6e6a` sul mini, service worker v55, `index-BwkBvZy2.js` e `index-Bp7WUP57.css` su gugditalia.it e web.app, sha del bundle servito uguale alla build. Nello stesso deploy escono `76ed4ee` e `b19e02f`, che in produzione non cambiano niente (rami solo staging).

Link corto, 2026-12-05 (conferma di Paolo): `/activities/<slug>` apre l'attività pubblica con quello slug (`src/utils/activitySlug.ts`, 12 test) e passa all'indirizzo con l'id. In produzione solo hosting da una copia pulita di `7d105cf` sul mini: service worker v56, `index-8aCw4r_5.js` su gugditalia.it e web.app con sha uguale alla build; gugditalia.it/activities/gran-gala apre il Gran Galà. Il tasto "Condividi" usa ancora il link con l'id.
