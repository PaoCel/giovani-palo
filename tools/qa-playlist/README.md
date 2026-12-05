# Collaudo playlist Spotify (emulatori + finto Spotify)

Solo QA. Password, chiave AES e secret sono **inventati** e valgono solo sugli
emulatori (progetto `demo-room-planner`, palo `palo-demo`): nessun Firebase
vero, nessuna rete verso Spotify.

## Avvio (dall'Air, radice del repo o del worktree)

```
tools/qa-playlist/run-on-mini.sh          # copia in ~/qa, emulatori, finto Spotify, seed, vite, tunnel
tools/qa-playlist/run-on-mini.sh sync     # ricopia il codice (vite e functions ricaricano da soli)
tools/qa-playlist/run-on-mini.sh seed     # rifà solo i dati (attività "Gran galà" da zero)
tools/qa-playlist/run-on-mini.sh stop     # ferma il job (mini kill) e chiude i tunnel
tools/qa-playlist/run-on-mini.sh status
tools/qa-playlist/run-on-mini.sh clean    # cancella la copia ~/qa/gugd-playlist-spotify sul mini
```

Gira in una copia separata (`~/qa/gugd-playlist-spotify/app`), non nel mirror
di `mini`: da un worktree ogni `mini` risincronizza il mirror e cancella i
`node_modules` sotto emulatori e vite accesi (le functions smettono di caricarsi
e le callable restano appese). Per questo ogni comando dello script usa
`mini --no-sync`, e `mini` sullo stesso worktree (test, build) non tocca il
collaudo. Un solo job sul mini (`mini kill <id>` ferma tutto). I log stanno sul mini in
`~/qa/gugd-playlist-spotify/logs` (`emulators.log`, `fake-spotify.log`, `seed.log`,
`vite.log`). La prima volta fa `npm ci` (minuti).

## Indirizzi sull'Air (dopo il tunnel)

| Cosa | URL |
| --- | --- |
| App (vite, emulatori) | http://127.0.0.1:5173 (**127.0.0.1**, non `localhost`: il redirect di Spotify è su loopback IP) |
| Emulator UI | http://127.0.0.1:4000 |
| Stato del finto Spotify | http://127.0.0.1:8790/__qa/state |
| Porte emulatori | auth 9199, firestore 8180, functions 5101 (regione `europe-west1`) |

Config emulatori: `firebase.qa-playlist.json` (auth, firestore, functions).
Le functions leggono `functions/.env.local` (override `SPOTIFY_API_BASE`,
`SPOTIFY_TOKEN_URL`, `SPOTIFY_AUTHORIZE_URL`, valgono solo nell'emulatore e solo
su `http://127.0.0.1:<porta>`) e `functions/.secret.local` (chiave e secret finti):
li scrive `start.sh` sul mini, sono ignorati da git.

## Login (password per tutti: `QaPlaylist-2026!`)

| Utente | Email | Ruolo | Note |
| --- | --- | --- | --- |
| admin | admin@qa.example.invalid | admin del palo | Elena Marchetti, gestisce programma e playlist |
| ragazzo16 | ragazzo16@qa.example.invalid | partecipante, 16 anni | iscritto, cerca e propone (3 canzoni su 5) |
| ragazzo12 | ragazzo12@qa.example.invalid | partecipante, 12 anni | iscritto, non cerca: solo "scrivila tu" (1 richiesta) |
| genitore | genitore@qa.example.invalid | genitore adulto | figli iscritti: Sara 15 (2 canzoni su 5) e Pietro 13 (1 richiesta scritta) |
| giovane01..giovane08 | giovaneNN@qa.example.invalid | partecipanti 14-17 anni | iscritti, sostenitori delle canzoni |

## Dati seminati

Attività "Gran galà" (pubblicata, 16 gennaio 2027) con momento `playlist-gala`
"Playlist del galà": tetto 5, aperto da ieri, chiude fra 10 giorni, playlist
non ancora aperta ai ragazzi (`openToParticipants: false`). Integrazione
Spotify collegata a "Claudio C." (`claudio.c`), token cifrato con la chiave QA.

- 12 canzoni in playlist (1-5 sostenitori ciascuna), allineate sul finto Spotify.
- 2 esplicite in attesa (Fragole e Temporali, Diavolo Gentile), 1 rifiutata
  (Vertigine), 1 tolta (Pioggia sui Tetti).
- 2 richieste scritte a mano (Luca e Pietro), 1 segnalazione (Estate Infinita).
- Una playlist che Claudio ha già, "Galà Giovani Palo Demo 2027" (pubblica, 4
  brani, uno anche nella playlist del sito): il seed ne stampa il link, da
  incollare nell'editor del momento in "Una che hai già".

## Finto Spotify (`fake-spotify-server.mjs`, porta 8790)

60 canzoni e 15 artisti inventati (8 esplicite), copertine SVG astratte generate
dal server (64/300/640, una per album). Guasti e ritardi dal terminale:

```
curl -s -XPOST 127.0.0.1:8790/__qa/fail -d '{"method":"search","status":429,"retryAfter":30}'
curl -s -XPOST 127.0.0.1:8790/__qa/fail -d '{"method":"items.add","status":429,"reason":"QUOTA_EXCEEDED"}'
curl -s -XPOST 127.0.0.1:8790/__qa/fail -d '{"method":"token","status":400,"reason":"invalid_grant"}'
curl -s -XPOST 127.0.0.1:8790/__qa/fail -d '{"method":"*","status":500,"times":3}'
curl -s -XPOST 127.0.0.1:8790/__qa/fail -d '{"clear":true}'
curl -s -XPOST 127.0.0.1:8790/__qa/slow -d '{"ms":3000}'
curl -s -XPOST 127.0.0.1:8790/__qa/account -d '{"id":"altro.account","displayName":"Altro Account"}'   # prossimo "Collega" = account diverso
curl -s -XPOST 127.0.0.1:8790/__qa/authorize -d '{"mode":"deny"}'                                  # o {"scopes":["playlist-read-private"]}
curl -s -XPOST 127.0.0.1:8790/__qa/reset
# playlist esistente e collaboratori col link (corpo JSON: serve l'header)
curl -s -XPOST 127.0.0.1:8790/__qa/seedPlaylist -H 'content-type: application/json' -d '{"name":"Altra","owner":"claudio.c","titles":["Vendemmia"]}'
curl -s -XPOST 127.0.0.1:8790/__qa/externalAdd -H 'content-type: application/json' -d '{"playlistId":"FkEx000000000000000001","title":"Bussola"}'
curl -s -XPOST 127.0.0.1:8790/__qa/externalRemove -H 'content-type: application/json' -d '{"playlistId":"FkEx000000000000000001","title":"Bussola"}'
```

Metodi: `token me search track playlists.list playlists.create playlists.get
playlists.update items.get items.add items.remove *`. Una playlist pubblica di
un altro account si legge (`GET`) ma non si modifica (403). Il comando `/authorize` rimanda subito
all'app con `code` e `state`.
