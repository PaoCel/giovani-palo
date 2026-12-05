# Playlist Spotify: momento `playlist` dell'attività

Stato: **bozza del 2026-12-05**, decisioni di Paolo in chat lo stesso giorno.
Task `gugd-playlist-spotify`. Prima attività: gran galà, metà gennaio 2027.
Sostituisce, per il tipo `playlist`, la riga di
[PROGRAMMA_A_MOMENTI.md](PROGRAMMA_A_MOMENTI.md): il titolo libero diventa una
ricerca su Spotify, e la canzone finisce davvero in una playlist.

## Decisioni di Paolo (2026-12-05)

| Tema | Decisione |
| --- | --- |
| Inserimento | la canzone va in playlist **subito** |
| Testi espliciti | le canzoni segnate `explicit` da Spotify vanno **in attesa**: le approvano gli admin del palo |
| Dopo il galà | un tasto apre la playlist a tutti i ragazzi ("Apri in Spotify") |
| Canzoni a testa | default 5, modificabile dall'admin per momento, "Nessun limite" possibile (confermato da Paolo) |
| Account Spotify | Premium del fratello di Paolo, dirigente: è proprietario dell'app Spotify e della playlist |
| Configurabile | è un tipo di momento: ogni admin lo crea, lo apre, lo chiude dall'editor "Programma" |

## Vincoli di Spotify (verificati il 2026-12-05)

- App in **Development Mode** (l'Extended Quota è solo per aziende grandi):
  il proprietario deve avere **Premium**, se scade la funzione si ferma;
  massimo **5 account Spotify** collegati per app. I ragazzi non si collegano
  mai a Spotify: contano solo gli account che fanno "Collega Spotify".
- Ricerca: `GET /v1/search?type=track`, al massimo **10 risultati** per pagina.
- Playlist: `POST /v1/me/playlists`, `POST|DELETE|GET /v1/playlists/{id}/items`
  (i vecchi `/tracks` sono stati tolti a febbraio 2026), `PUT /v1/playlists/{id}`
  per pubblico/privato. Il contenuto si legge solo per playlist proprie.
- Quota di chiamate per account sviluppatore, risposta 429 con `Retry-After`.
- Una playlist privata **non si incorpora** né si apre da link per altri:
  ai ragazzi mostriamo il nostro elenco, non il player di Spotify.
- Redirect URI: HTTPS, oppure `http://127.0.0.1:PORT` in locale (`localhost`
  vietato), corrispondenza esatta.

## Chi vede, chi scrive

| Dato | Dove | Chi legge | Chi scrive |
| --- | --- | --- | --- |
| Collegamento Spotify del palo (refresh token cifrato, nome account, scope) | `stakes/{s}/integrations/spotify` | nessun client | solo server (`spotifyConnect`) |
| Stato OAuth in corso (`state`, uid, scadenza 10 min) | `stakes/{s}/integrations/spotify/states/{state}` | nessun client | solo server |
| Momento `playlist` con `playlist: {spotifyPlaylistId, url, isPublic, maxPerPerson}` | `stakes/{s}/activities/{a}/moments/{m}` | via `momentsParticipant` / `momentsAdmin` | solo server (`momentsAdmin`) |
| Canzone (`trackId`, titolo, artisti, copertina, `explicit`, `status`, `supporters`, `syncState`) | `moments/{m}/songs/{trackId}` | via callable, mai chi l'ha proposta | solo server |
| Proposta di un iscritto (`registrationId`, `ownerUids`, `trackId`, `status`) | `moments/{m}/entries/{registrationId}_{trackId}` | il proprio gestore via callable; admin | solo server |

- Tutto passa dalle callable, come oggi per i momenti (rules: nessuna
  scorciatoia SDK, `allow read, write: if false` esplicito sui path nuovi per
  il gate). Nessun indice composito nuovo previsto: le query sono per
  documento o per `ownerUids array-contains` già indicizzato; si verifica
  nell'emulatore con le query esatte.
- Ai ragazzi non arriva mai il nome di chi ha proposto una canzone; agli admin sì
  (servono per moderare).
- A Spotify non va nessun dato dei ragazzi: solo il testo cercato e gli id dei
  brani, dal nostro server con il token del palo.
- `SPOTIFY_CLIENT_SECRET` e `SPOTIFY_TOKEN_KEY` (cifratura del refresh token)
  sono secret Firebase; il Client ID è un parametro pubblico.
- Cancellazione account: le proposte seguono il ritiro d'ufficio già previsto
  per le entries dei momenti (`account_deleted`); se una canzone resta senza
  sostenitori esce dalla playlist. Scollegare Spotify cancella il token.

## Funzioni (Functions v2, `europe-west1`)

- `spotifyConnect` (admin del palo): `start` crea lo `state` e restituisce
  l'URL di autorizzazione (scope `playlist-modify-private
  playlist-modify-public playlist-read-private`); `finish` riceve
  `code` e `state` dalla pagina `/admin/spotify`, scambia il codice, salva il
  token cifrato e il nome dell'account; `disconnect`.
- `momentsAdmin`, tipo `playlist`: alla prima pubblicazione crea la playlist
  privata con il titolo del momento; azioni nuove `approveSong`,
  `rejectSong`, `removeSong`, `restoreSong`, `setPlaylistPublic`.
- `momentsParticipant`: `searchSongs` (proxy della ricerca, tetto di
  frequenza per uid, cache breve per testo), `proposeSong`, `withdrawSong`.
- Scrittura su Firestore in transazione **prima**, Spotify dopo: se Spotify
  fallisce la canzone resta `syncState: pending` e un job ogni 10 minuti la
  riallinea. La verità è Firestore; l'admin vede "Da sincronizzare con Spotify".
- Modifiche fatte a mano nell'app Spotify non tornano nell'app (versione 1):
  la playlist si gestisce da qui.

## Superfici

Ragazzo (card del momento in `ActivityProgram`, pagina dell'attività):

1. **Card chiusa**: titolo ("Playlist del galà"), "12 canzoni · aperta fino a
   ven 17", azione "Aggiungi una canzone".
2. **Ricerca**: campo "Cerca titolo o artista", risultati con copertina,
   titolo, artisti, pill "E" se esplicita, tasto "Aggiungi"; "Già in
   playlist" diventa "+1".
3. **Dopo l'aggiunta**: toast "Aggiunta alla playlist" con "Annulla";
   per le esplicite "In attesa: la approva un dirigente".
4. **Elenco**: canzoni in playlist (copertina, titolo, artista, "+3"), le
   proprie con "Tua" e "Togli"; in fondo "Le tue in attesa".
5. **Dopo il galà, se aperta a tutti**: "Apri in Spotify".
6. Genitore: stessa card con "Per chi?" se gestisce più iscritti.

Admin (tab "Programma", momento `playlist`):

1. **Modulo**: titolo, giorno e ora, apertura e chiusura proposte,
   "Canzoni a testa" (numero o "Nessun limite"), blocco "Spotify":
   "Collega Spotify" oppure "Collegato come Mario R. · Scollega".
2. **Gestisci**: tab "In playlist" (con chi l'ha proposta, "Rimuovi"),
   "In attesa" (esplicite, "Approva" / "Rifiuta"), "Rimosse" ("Ripristina").
3. **Dopo il galà**: "Apri la playlist ai ragazzi" / "Rendila di nuovo privata".

## Stati e ritorni

Canzone:

| Stato | Ragazzo che l'ha proposta | Altri ragazzi | Admin | Come si annulla |
| --- | --- | --- | --- | --- |
| `in_playlist` | "Tua", "Togli" | in elenco, "+1" | "Rimuovi" | "Togli" del ragazzo ritira solo il suo sostegno; esce da Spotify quando non resta nessuno |
| `pending` (esplicita) | "In attesa", "Ritira" | non la vede | "Approva", "Rifiuta" | "Approva" la mette in Spotify; "Rifiuta" ha "Annulla" e poi resta in "Rifiutate" con "Riporta in attesa" |
| `rejected` | "Non approvata", senza motivo obbligatorio | non la vede | "Riporta in attesa" | torna `pending` con gli stessi sostenitori |
| `removed` (dall'admin) | "Tolta da un dirigente" | sparisce | "Ripristina" | "Ripristina" la rimette in Spotify con i sostenitori di prima |
| `withdrawn` (nessun sostenitore) | sparisce, riproponibile | sparisce | non la vede in playlist | riproporla la rimette |

Proposta del ragazzo: `active` ↔ `withdrawn` ("Togli" e toast "Annulla"
riportano lo stato di prima). Il tetto conta le proposte `active`, comprese
quelle in attesa; una rifiutata o rimossa non conta. Un "+1" conta nel tetto.

Momento: stati e ritorni di
[PROGRAMMA_A_MOMENTI.md](PROGRAMMA_A_MOMENTI.md) (bozza, pubblicato,
nascosto). In più:

| Stato | Ragazzo | Admin | Come si annulla |
| --- | --- | --- | --- |
| Spotify non collegato | il momento non si pubblica | "Collega Spotify per pubblicarla" | collegando |
| Spotify scollegato o Premium scaduto | le proposte restano accettate, "Spotify non risponde: la canzone arriva in playlist appena torna" | banner "Ricollega Spotify", conteggio da sincronizzare | ricollegando lo **stesso** account il job riallinea; un account diverso crea una playlist nuova (con conferma) |
| Proposte chiuse | elenco senza "Aggiungi" | "Riapri" | "Riapri" |
| Playlist aperta a tutti | "Apri in Spotify" | "Rendila di nuovo privata" | stesso tasto |

## Utente che sbaglia

| Caso | Comportamento |
| --- | --- |
| Tocca "Aggiungi" sulla canzone sbagliata | toast "Annulla" per 8 secondi, poi "Togli" dall'elenco |
| Propone una canzone già in playlist | diventa "+1", non un doppione in Spotify |
| Stessa canzone in versioni diverse (live, remix) | sono brani diversi per Spotify: l'admin può rimuovere il doppione |
| Finisce le canzoni | "Hai usato le tue 5 canzoni: togline una per aggiungerne un'altra" |
| Chiusura passata mentre cerca | "Le proposte sono chiuse" |
| Ricerca senza risultati o Spotify lento | "Nessun risultato" / "Spotify non risponde, riprova tra poco"; il testo resta nel campo |
| Iscrizione annullata | proposte ritirate d'ufficio, sostegni tolti; tornano se l'iscrizione torna attiva |
| Admin rimuove per sbaglio | "Ripristina" in "Rimosse" |
| Admin scollega Spotify per sbaglio | conferma con l'avviso; ricollegando lo stesso account non si perde niente |

## Fasi

1. Spec, mockup, review di un altro modello (questa).
2. Server: `spotifyConnect`, tipo `playlist` in `momentsCore`, ricerca,
   proposte, moderazione, sync, rules con `if false` esplicito; test puri e
   nell'emulatore con un utente normale; prova con l'app Spotify vera.
3. Client: card del ragazzo, modulo e gestione admin, pagina `/admin/spotify`,
   copy in `src/copy/momenti.ts`.
4. Collaudo nel browser loggato (ragazzo, genitore, admin) e su Safari iOS;
   deploy rules → functions → hosting con conferma di Paolo; "Collega
   Spotify" con il proprietario dell'account.
