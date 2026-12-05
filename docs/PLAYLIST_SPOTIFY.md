# Playlist Spotify: momento `playlist` dell'attività

Stato: **v2 del 2026-12-05**, dopo la review di Codex (BLOCKED, 12 punti) e le
regole Spotify verificate lo stesso giorno. Task `gugd-playlist-spotify`.
Prima attività: gran galà, metà gennaio 2027.
Sostituisce, per il tipo `playlist`, la riga di
[PROGRAMMA_A_MOMENTI.md](PROGRAMMA_A_MOMENTI.md). Base di codice reale:
[PROGRAMMA_PRIMO_INCREMENTO.md](PROGRAMMA_PRIMO_INCREMENTO.md) (esistono solo
`info` e `turni`, entries `approved`/`withdrawn`, pubblico `registered`).

## Decisioni

| Tema | Decisione | Chi |
| --- | --- | --- |
| Inserimento | la canzone va in playlist **subito** | Paolo |
| Testi espliciti | le canzoni `explicit` vanno **in attesa**, le approvano gli admin del palo | Paolo |
| Dopo il galà | un tasto mostra ai ragazzi "Apri in Spotify" | Paolo |
| Canzoni a testa | default 5, modificabile dall'admin per momento, "Nessun limite" possibile | Paolo |
| Account | Premium di Claudio (dirigente): proprietario dell'app Spotify e delle playlist. Client ID `2640d69c80e645efae20e3d9f0cba856`, secret `SPOTIFY_CLIENT_SECRET` v1 | Paolo |
| Sotto i 14 anni | chi usa l'app con meno di 14 anni non cerca su Spotify: scrive titolo e cantante, un dirigente trova il brano, con l'avviso "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante, la cerca un dirigente." Un genitore adulto cerca per il figlio | Paolo, 2026-12-05 |
| Contenuti non `explicit` ma volgari | rischio accettato con "Segnala" dei ragazzi | Paolo, 2026-12-05 |
| Canzone rimossa o non approvata riproposta | torna **in attesa** (non in playlist): la rivede un dirigente | Paolo, 2026-12-05 |
| Vista playlist | stile playlist di Spotify (copertina a mosaico, tracklist numerata, azioni nel menu "⋯", "Le tue proposte" in un foglio); **scura di default**, tasto per passare alla chiara, scelta salvata sul dispositivo | Paolo, 2026-12-05 |
| Configurabile | tipo di momento creato e gestito dall'admin nell'editor "Programma" | Paolo |

## Vincoli Spotify (verificati il 2026-12-05)

- **Development Mode**: proprietario con Premium (se scade si ferma tutto),
  massimo 5 account collegati. I ragazzi non si collegano mai.
- **Refresh token valido 6 mesi** dalla prima autorizzazione, poi
  `400 invalid_grant`: serve un nuovo "Collega Spotify". Salviamo
  `authorizedAt` e avvisiamo l'admin dal quinto mese.
- Ricerca `GET /v1/search?type=track`, al massimo 10 risultati per pagina.
  Playlist: `POST /v1/me/playlists`, `GET|POST|DELETE /v1/playlists/{id}/items`
  (corpo DELETE `{items:[{uri}]}`), `PUT /v1/playlists/{id}`. Brano singolo:
  `GET /v1/tracks/{id}` (il lookup multiplo non c'è più in Development Mode).
- `public: false` **non è un controllo d'accesso**: toglie la playlist da
  profilo e ricerca, ma chi ha il link la apre. Per questo il link non esce
  mai dall'app finché l'admin non la apre ai ragazzi. Mai `collaborative`.
- Policy: attribuzione con il marchio Spotify e link a Spotify vicino a ogni
  copertina e metadato; copertine come le dà Spotify (solo ridimensionate) e
  non conservate oltre il necessario (gli URL scadono). Clausola III.8:
  niente prodotti rivolti a bambini, blocco per chi si sa essere bambino
  (da qui la soglia dei 14 anni, età del consenso digitale in Italia).
- **Marchio** (design guidelines Spotify): logo completo (icona + scritta)
  ufficiale, SVG in `src/assets/spotify/` scaricati da developer.spotify.com il
  2026-12-05, mai ridisegnato; verde solo su bianco o nero, altrimenti nero su
  chiaro e bianco su scuro; almeno 70 px il logo completo, 21 px l'icona;
  spazio libero metà altezza dell'icona. Link: "Ascolta su Spotify".
- **Copertine**: obbligatorie ovunque mostriamo una canzone (ricerca, elenco,
  gestione), come le dà Spotify, mai ritagliate né coperte da testo o marchi,
  angoli 4 px (8 px su schermi grandi). Al posto di una copertina mancante
  (richiesta scritta a mano) un segnaposto nostro, non un'immagine finta.
- Quota per account sviluppatore: `429` con `Retry-After` (rate limit) oppure
  `reason: QUOTA_EXCEEDED` (quota), da trattare in modo diverso.

## Modello dati (solo server; client solo tramite callable)

Tutti i path nuovi hanno nelle rules un `match` con `allow read, write: if
false` esplicito (gate pre-commit). Le callable Admin SDK fanno loro i
controlli: le rules non proteggono niente lì.

`stakes/{s}/integrations/spotify`:
`status` (`connected` | `expired` | `disconnected`), `epoch` (intero, cresce a
ogni collegamento e scollegamento), `accountId`, `accountName`, `scopes`,
`authorizedAt`, `refreshTokenEnc` (AES-GCM con `SPOTIFY_TOKEN_KEY`),
`candidate` (account diverso in attesa di conferma, scade in 15 minuti),
`connectedBy`, `updatedAt`.
`.../spotify/oauthStates/{state}`: `uid`, `stakeId`, `epoch`, `returnTo`,
`expiresAt` (10 minuti), cancellato al primo uso in transazione.

Momento `type: "playlist"`, campo `playlist`:
`{maxPerPerson: number|null, spotifyPlaylistId, spotifyUrl,
creationRequestId, accountId, openToParticipants: bool, desiredRevision,
syncedRevision, syncState: 'ok'|'pending'|'retry'|'blocked', syncError,
nextSyncAt}`.

`moments/{m}/songs/{trackId}`: metadati presi **dal server** con
`GET /v1/tracks/{id}` (`title`, `artists`, `albumId`, `explicit`, `uri`,
`durationMs`; copertina non conservata), `decision` (`auto` | `pending` |
`approved` | `rejected` | `removed`), `decisionPrevious`, `decidedBy`,
`decidedAt`, `supporters` (entries attive), `reportCount`, `revision`.
In playlist ⇔ `decision ∈ {auto, approved}` e `supporters > 0` e momento
non nascosto né eliminato.

`moments/{m}/entries/{registrationId}__{trackId}` (id deterministico: due
tocchi sono lo stesso documento): `registrationId`, `ownerUids`, `trackId`,
`kind` (`track` | `request` per i sotto i 14), `request: {title, artist}`,
`status` (`active` | `withdrawn`), `withdrawnReason` (`participant` |
`registration_inactive` | `account_deleted`), `lastRequestId`, `revision`,
`createdAt`, `reportedTrack: bool`.
Le richieste dei sotto i 14 hanno id `{registrationId}__req_{n}`.

`moments/{m}/syncLocks/playlist`: lease del worker (`holder`, `expiresAt`).
`moments/{m}/managedUris/{trackId}`: brani che l'app ha aggiunto (le
rimozioni toccano solo questi: ciò che Claudio aggiunge a mano resta).

Adattamenti al codice esistente, in scope:
- il contesto partecipante (`activityMoments.js:410`) oggi confronta
  `entry.id` con l'id dell'iscrizione: per `playlist` legge le entries per
  `registrationId` e `trackId`;
- il riconciliatore delle iscrizioni (ritiro/ripristino d'ufficio) e il
  cleanup account trattano anche le entries `playlist` (stato `active`) e
  aggiornano `supporters` nella stessa transazione;
- l'eliminazione dell'attività elimina anche `songs`, `syncLocks`,
  `managedUris`; la playlist su Spotify non viene cancellata (la tiene Claudio);
- `momentsCore` impara il tipo `playlist`, i campi e la validazione; le risposte
  partecipante ne espongono solo la vista pubblica.

## Funzioni (v2, `europe-west1`)

**`spotifyConnect`** (admin del palo, ricontrollato a ogni passo):
- `start`: `state` casuale da 32 byte legato a uid, palo, `epoch`; restituisce
  l'URL di autorizzazione (scope `playlist-modify-private
  playlist-modify-public playlist-read-private`, `show_dialog=true`).
- `finish({code, state})` dalla pagina `/admin/spotify`: consuma lo `state` in
  transazione (monouso, scaduto ⇒ errore), ricontrolla ruolo ed `epoch`,
  scambia il codice, verifica gli scope ottenuti, legge `GET /v1/me`. Stesso
  account o nessun collegamento ⇒ salva. Account diverso ⇒ `candidate`:
  l'admin vede "Collegato come X. Vuoi sostituire Y?" con "Sostituisci" e
  "Annulla"; finché non conferma resta il collegamento di prima.
- `disconnect`: conferma con l'avviso "Tutte le playlist del palo smettono di
  aggiornarsi"; cancella il token, `status: disconnected`, `epoch + 1`; i
  worker in corso si fermano al controllo dell'`epoch`.
- `invalid_grant` ⇒ `status: expired`, nessun nuovo tentativo, banner
  "Ricollega Spotify". Token e codici mai nei log.

**`momentsAdmin`**, tipo `playlist`:
- `publish` la prima volta crea la playlist privata in modo idempotente:
  `creationRequestId` salvato prima della chiamata, descrizione con
  `gugd:<momentId>`; a un nuovo tentativo cerca prima tra le playlist
  dell'account quella con il marcatore. Ripubblicare non la ricrea mai.
- azioni sulle canzoni, ognuna con `expectedRevision` e il suo inverso:
  `approve` (pending→approved), `backToPending` (approved/rejected→pending),
  `reject` (pending→rejected), `remove` (auto/approved→removed),
  `restore` (removed→`decisionPrevious`), `matchRequest` (richiesta di un
  sotto i 14 → entry `track` sul brano scelto, decisione `approved`),
  `dismissRequest`, `setOpenToParticipants(bool)`.
  Le azioni dei dirigenti non sono soggette al tetto.
- vista "Gestisci": canzoni per decisione, sostenitori con nome, segnalazioni,
  richieste da cercare, stato della sync e del collegamento.

**`momentsParticipant`**:
- `searchSongs({momentId, q, page})`: solo per iscritti con il momento aperto
  e chi usa l'app ha almeno 14 anni; token client credentials (non quello di
  Claudio); `q` normalizzato, 2-80 caratteri, cache per testo 10 minuti,
  richieste uguali accorpate, al massimo 2 pagine; limite per uid 15
  ricerche al minuto; il testo cercato non va nei log.
- `proposeSong({momentId, registrationId, trackId, requestId})`: rilegge
  l'appartenenza dell'iscrizione come oggi (non si fida di `ownerUids`
  copiato), controlla apertura e tetto nella stessa transazione che crea
  l'entry e incrementa `supporters`. Canzone `removed` o `rejected` ⇒ entry creata e
  `decision: pending` (`decisionPrevious` conserva quella di prima), toast
  "In attesa: la approva un dirigente"; se è già `pending` vale come +1. `explicit` ⇒
  `decision: pending` se nuova. Stessa `requestId` ⇒ stessa risposta, nessun
  secondo +1.
- `requestSong({momentId, registrationId, title, artist, requestId})`: per chi
  ha meno di 14 anni, e per tutti come ripiego **sempre disponibile** ("Non la
  trovi? Scrivila tu"): canzone non trovata, Spotify giù, quota esaurita o
  Spotify non collegato. Conta nel tetto; va in "Richieste da cercare".
- `withdrawSong` / `undoWithdraw` / `undoPropose` (con la `revision` letta;
  se nel frattempo è cambiata: "Non si può più annullare: è cambiata nel
  frattempo"), `reportSong` (una volta per iscrizione, `reportCount + 1`).
- risposta: canzoni in playlist con titolo, artisti, conteggio sostenitori,
  link Spotify, `mine` e `reportedByMe`; le proprie in attesa, rifiutate o
  rimosse solo al gestore dell'iscrizione; mai i nomi degli altri.
  Copertine: dalla lettura della playlist (`GET items`, cache server 10
  minuti) e per i brani fuori playlist da `GET /v1/tracks/{id}`.

**Sync** (verità in Firestore, Spotify allineato):
- ogni cambiamento che tocca l'insieme desiderato incrementa
  `desiredRevision`; un trigger sul momento e un job ogni 5 minuti
  riallineano.
- worker per playlist con lease (`syncLocks/playlist`, 2 minuti): legge gli
  item remoti, calcola l'insieme desiderato, aggiunge i mancanti, toglie solo
  quelli in `managedUris` non più desiderati, poi scrive `syncedRevision` se
  `desiredRevision` non è cambiato nel frattempo, altrimenti ripete. Il diff
  rende sicuri i tentativi ripetuti (niente doppioni se una risposta si perde)
  e le aggiunte tardive dopo un ritiro.
- `429` con `Retry-After` ⇒ `nextSyncAt` di conseguenza; `QUOTA_EXCEEDED` ⇒
  `retry` con attesa di un'ora e banner; `invalid_grant` ⇒ collegamento
  `expired`; `404` della playlist ⇒ `blocked` e "La playlist non esiste più
  su Spotify: creane una nuova" (azione esplicita). Le rimozioni hanno la
  precedenza sulle aggiunte.
- Momento nascosto: la sync si ferma (la playlist resta com'è su Spotify, il
  link non è mai uscito); i ragazzi non vedono più la card; le proposte restano
  e "Rendi visibile" riprende da dove era. Non si elimina un momento con
  proposte (regola esistente).

## Superfici

Ragazzo e genitore (card del momento in `ActivityProgram`):

1. **Card**: marchio proprio, "Playlist del galà", "12 canzoni · aperta fino a
   ven 17", "Aggiungi una canzone". Marchio Spotify ("Con Spotify") nel blocco.
2. **Per chi?** se l'account gestisce più iscritti, prima di cercare.
3. **Ricerca** (dai 14 anni, o genitore): risultati con copertina, titolo,
   artisti, pill "E", "Aggiungi", "Già in playlist" → "+1", link "Apri in
   Spotify" su ogni riga. Contatore "2 delle tue 5 canzoni".
4. **Sotto i 14 anni**: avviso "Spotify permette la ricerca da 14 anni in
   su: scrivi titolo e cantante, la cerca un dirigente.", campi "Titolo" e
   "Cantante", "Invia".
5. **Toast** 8 secondi: "Aggiunta alla playlist" / "In attesa: la approva un
   dirigente" / "Richiesta inviata", con "Annulla" legato a quella proposta.
6. **Elenco**: canzoni in playlist con "+N" (N conta tutti i sostenitori,
   compreso il proprio), "Tua" e "Togli" sulle proprie, "Segnala" nel menu
   della riga; sezione "Le tue in attesa", "Non approvate" e "Tolte da un
   dirigente" (solo le proprie, con "Ritira").
7. **Tetto raggiunto**: "Hai usato le tue 5 canzoni: togline una per
   aggiungerne un'altra".
8. **Chiusa**: "Le proposte sono chiuse", elenco senza azioni.
9. **Aperta ai ragazzi**: "Apri in Spotify".
10. **Errore**: "Spotify non risponde, riprova tra poco", testo nel campo.

Admin (tab "Programma"):

1. **Modulo**: titolo, giorno e ora, apertura e chiusura proposte, "Canzoni a
   testa" (numero, "Nessun limite"), blocco Spotify: "Collega Spotify" /
   "Collegato come Claudio C. · Scollega" / "Collegamento scaduto: ricollega".
2. **Conferma account diverso**: "Sostituisci" / "Annulla".
3. **Gestisci**, quattro schede: "In playlist" (sostenitori, segnalazioni,
   "Rimuovi"), "In attesa" (esplicite e richieste da cercare: "Approva",
   "Rifiuta", "Cerca su Spotify"), "Non approvate" ("Riporta in attesa"),
   "Rimosse" ("Ripristina"). Ogni azione ha il toast "Annulla".
4. **Banner**: "Ricollega Spotify" / "Spotify ha raggiunto il limite di
   richieste: riprova tra un'ora" / "4 canzoni da sincronizzare".
5. **Dopo il galà**: "Apri la playlist ai ragazzi" / "Nascondi il link ai
   ragazzi" (testo: "Chi ha già aperto il link può continuare ad aprirla").

## Stati e ritorni

Canzone (decisione dei dirigenti, separata dai sostegni):

| Decisione | Chi l'ha proposta | Altri ragazzi | Admin | Ritorno |
| --- | --- | --- | --- | --- |
| `auto` (non esplicita) | "Tua", "Togli" | in elenco, "+1", "Segnala" | "Rimuovi" | "Togli" ritira solo il proprio sostegno; toast "Annulla" |
| `pending` | "In attesa", "Ritira" | non la vede | "Approva", "Rifiuta" | toast "Annulla" riporta a `pending` |
| `approved` | come `auto` | come `auto` | "Rimuovi", "Riporta in attesa" | "Riporta in attesa" la toglie da Spotify |
| `rejected` | "Non approvata", "Ritira" | non la vede | "Riporta in attesa" | toast "Annulla"; poi scheda "Non approvate" |
| `removed` | "Tolta da un dirigente", "Ritira" | sparisce | "Ripristina" | torna a `decisionPrevious` con i sostenitori di prima |

La decisione resta anche a zero sostenitori: riproporre una canzone rifiutata
o rimossa la rimette **in attesa**, mai direttamente in playlist; il dirigente
vede "Riproposta" con la decisione di prima.

Proposta: `active` ↔ `withdrawn`. "Annulla" e "Togli" riportano lo stato di
prima se la `revision` non è cambiata. Il tetto conta le proposte `active`
(comprese le richieste e le canzoni in attesa), non quelle su canzoni
`rejected` o `removed`; si controlla solo quando il ragazzo aggiunge. Ripristini
d'ufficio (iscrizione riattivata) e dei dirigenti possono superarlo: il
ragazzo vede il tetto pieno finché non ne toglie una.

Collegamento Spotify:

| Stato | Admin | Ragazzo | Ritorno |
| --- | --- | --- | --- |
| mai collegato | "Collega Spotify per pubblicarla", "Pubblica" spento | niente | collegando |
| `connected` | "Collegato come …", "Scollega" | normale | "Scollega" con conferma |
| candidato diverso | "Sostituisci" / "Annulla" | normale | "Annulla" tiene quello di prima |
| `expired` / `disconnected` | banner "Ricollega Spotify", conteggio da sincronizzare | proposte accettate se la ricerca funziona; "arriva in playlist appena Spotify torna" | ricollegando lo **stesso** account la sync riparte; un account diverso chiede conferma e crea playlist nuove |

Momento: stati di [PROGRAMMA_A_MOMENTI.md](PROGRAMMA_A_MOMENTI.md) come
implementati oggi (bozza, pubblicato, nascosto), più: proposte chiuse
("Riapri"), aperta ai ragazzi ("Nascondi il link ai ragazzi").

## Utente che sbaglia

| Caso | Comportamento |
| --- | --- |
| "Aggiungi" sulla canzone sbagliata | toast "Annulla", poi "Togli" |
| Doppio tocco, risposta persa, retry | stessa `requestId` e stesso id dell'entry: un solo sostegno |
| Genitore con due figli: aggiunge per A, passa a B, tocca "Annulla" | l'annullamento resta legato all'entry di A |
| Chiude il foglio con la richiesta in corso | la risposta aggiorna l'elenco se il contesto è lo stesso; altrimenti si scarta |
| Cambia account a metà | risultati e toast legati a uid+palo+momento si scartano |
| Già in playlist | "+1", niente doppioni su Spotify |
| Versioni diverse (live, remix) | brani diversi: il dirigente può rimuovere il doppione |
| Tetto raggiunto | messaggio del tetto, "Aggiungi" spento |
| Chiusura passata mentre cerca | "Le proposte sono chiuse" |
| Spotify lento o giù, o canzone non trovata | "Spotify non risponde, riprova tra poco" / "Nessun risultato", testo nel campo e **sempre** "Non la trovi? Scrivila tu": titolo e cantante, la cerca un dirigente |
| Iscrizione annullata e poi riattivata | proposte ritirate d'ufficio e ripristinate, anche oltre il tetto |
| Dirigente approva o rimuove per sbaglio | toast "Annulla", poi "Riporta in attesa" / "Ripristina" |
| Collega l'account sbagliato | conferma "Sostituisci" / "Annulla" prima di cambiare |
| Scollega per sbaglio | conferma; ricollegando lo stesso account non si perde niente |
| Canzone volgare non `explicit` | "Segnala"; il dirigente la rimuove; chi la ripropone la manda in attesa |

## Privacy e ciclo di vita

- A Spotify vanno solo il testo cercato (che resta fuori dai nostri log) e gli
  id dei brani, dal nostro server; nessun nome, email o età.
- Ai ragazzi mai i nomi di chi ha proposto; ai dirigenti sì.
- Cancellazione account: entries ritirate d'ufficio (`account_deleted`),
  `supporters` aggiornati, la sync toglie le canzoni rimaste senza sostegno.
- Pagina privacy: aggiungere Spotify come servizio usato per la ricerca dei
  brani (nessun dato personale condiviso).
- Secret: `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_TOKEN_KEY` (da creare al deploy,
  con conferma). Client ID pubblico nel codice.

## Fasi

1. Spec v2, mockup v2, seconda review (questa).
2. Server: `spotifyConnect`, tipo `playlist`, ricerca, proposte, moderazione,
   sync, adattamenti, rules con `if false`; test puri, emulatore con le query
   esatte e utenti normali, prova con la vera app Spotify su una playlist di
   prova.
3. Client: card, ricerca, elenco, modulo e gestione admin, pagina
   `/admin/spotify`, copy in `src/copy/momenti.ts`.
4. Collaudo nel browser loggato (ragazzo ≥14, ragazzo <14, genitore con due
   figli, admin) e Safari iOS; deploy rules → functions → hosting con
   conferma; "Collega Spotify" con Claudio.

## Decisioni tecniche dopo la seconda review (2026-12-05)

Prevalgono sulle sezioni sopra dove le contraddicono. I controesempi della
review diventano test (crash controllati, concorrenza, cambio account).

1. **Moderazione e sostegni.** "Rifiuta" e "Rimuovi" ritirano d'ufficio le
   entries attive del brano (`withdrawnReason: moderated`, stato di prima
   conservato); "Riporta in attesa" e "Ripristina" le riattivano (azione del
   dirigente, fuori tetto). Così il tetto conta solo entries `active` e una
   riproposta crea solo l'entry di chi ripropone (brano → `pending`). Se chi
   ripropone ha già un'entry attiva sul brano è un no-op.
2. **Tetto sulle azioni del ragazzo.** `proposeSong`, `requestSong` e
   `undoWithdraw` controllano il tetto in transazione: ritira A, aggiungi B,
   ripristina A con tetto pieno ⇒ "Hai usato le tue 5 canzoni". Senza tetto,
   massimo 10 richieste scritte a mano all'ora per iscrizione.
3. **Annulla e retry.** Ogni azione salva una ricevuta (`requestId`, entità
   toccate con la loro `revision` prima e dopo). "Annulla" applica l'inverso
   solo se tutte le entità sono ancora alla revisione "dopo"; altrimenti "Non
   si può più annullare: è cambiata nel frattempo". Stessa `requestId` ⇒ stessa
   ricevuta.
4. **Momento nascosto o chiuso.** La sync non si ferma mai: nascondere riguarda
   l'app, non Spotify. Il ragazzo conserva la vista privata delle sue proposte
   (come oggi per i momenti nascosti) e può sempre ritirare; a proposte chiuse
   può ritirare e segnalare, non aggiungere. "Riapri" = chiusura spostata in
   avanti dall'admin. Se la playlist era stata aperta ai ragazzi, il link può
   essere già uscito: la spec non promette il contrario.
   Un momento nascosto si allinea comunque: lo scatta il trigger sul documento
   di stato e lo raccoglie lo sweep ogni 5 minuti (la query non guarda lo stato
   di visibilità del momento).
5. **Richieste scritte a mano.** Entry `kind: request` con stato
   `open | matched | dismissed`. `matchRequest` (dirigente) conserva la
   richiesta (`matchedTrackId`), crea o riusa l'entry `track` della stessa
   iscrizione e imposta `approved` (decisione esplicita, `decisionPrevious`
   conservato); inverso `unmatchRequest` atomico che ritira l'entry creata dal
   match e riapre la richiesta. `dismissRequest` ↔ `reopenRequest`. Il ragazzo
   vede la richiesta come "Da cercare", "Trovata: <titolo>" o "Non trovata".
6. **Età.** Il server applica la guardia per età dell'**utente che agisce** a
   `searchSongs` e `proposeSong`; data di nascita assente o non valida ⇒
   trattata come sotto i 14. Funzione nuova accanto a `adultAge.js`.
7. **Segnalazioni** in `moments/{m}/songReports/{trackId}__{uid}` (non `reports`: è già della galleria), separate dalle
   entries: non consumano tetto né sostegni; "Annulla segnalazione".
   `songs.reportCount` mantenuto in transazione.
8. **Mercato** `market=IT` in ricerca e lookup, anche nella chiave di cache.
9. **Sync con operazioni persistenti.** Prima di ogni POST/DELETE il worker
   scrive `syncOps/{opId}` (`inflight`, URI, `generation`, `fence`) e solo dopo
   chiama Spotify; a esito noto marca `done` e aggiorna `managedUris`. Chi
   prende la lease riconcilia prima le operazioni `inflight` leggendo il
   remoto (URI presenti ⇒ gestiti). Lease di 2 minuti con `fence` crescente,
   ricontrollata prima di ogni chiamata in scrittura; timeout per chiamata 10 s.
   Duplicati di un URI gestito ⇒ DELETE dell'URI e un solo POST.
   `generation` = id dell'account Spotify + id della playlist (l'`epoch` del
   collegamento è solo una fence: riconnettere lo stesso account non perde i
   `managedUris`): il commit di
   `syncedRevision` avviene in transazione solo se la generazione non è
   cambiata; con un account nuovo playlist e `managedUris` ripartono da zero.
   La creazione della playlist passa dalla stessa lease. Un URI gestito non più
   desiderato si toglie anche se Claudio l'ha aggiunto a mano (documentato
   nel pannello: "La playlist si gestisce da qui").
10. **Quota condivisa.** Un `429` o `QUOTA_EXCEEDED` scrive `pausedUntil` sul
    collegamento del palo: ricerca e worker lo rispettano tutti; la ricerca
    risponde `spotify-unavailable` e il client offre "Scrivila tu".
11. **OAuth interrotto.** Se lo scambio fallisce dopo il consumo dello `state`,
    `finish` risponde "Collegamento non riuscito, riprova" e l'admin riparte
    con un nuovo `start`; nessun collegamento a metà viene salvato.
12. **Consumer esistenti.** Roster (`activityMoments.js:201`), contesto
    partecipante (limite 101 entries, `:400`) e client (una sola entry per
    persona, `ActivityProgram.tsx:246`) si adattano a più entries per
    iscrizione, con paginazione. `ownership_changed` resta gestito dal
    riconciliatore anche per le entries `playlist`.


## Aggiornamenti dopo la terza review (2026-12-05)

- **Callable.** Le azioni playlist stanno solo in `playlistAdmin` e
  `playlistParticipant` (con i secret `SPOTIFY_*`); `momentsAdmin` e
  `momentsParticipant` restano per info e turni, senza secret, e rifiutano le
  azioni playlist con `reason: use_playlist_admin`. Il `context` di
  `momentsParticipant` restituisce `playlistView` senza copertine. Le copertine
  arrivano dall'azione `covers` di `playlistParticipant` (entro 1,5 s, altrimenti
  `null`). `searchSongs` esiste anche per l'admin (nessuna iscrizione).
- **Stato di sync fuori dal momento**: `moments/{m}/playlistState/sync`
  (`desiredRevision`, `syncedRevision`, `syncedName`, `syncState`, `syncError`,
  `nextSyncAt`) e `playlistState/fence_{registrationId}` (serializza il tetto
  per iscrizione). I ragazzi non scrivono più il documento del momento. Il
  trigger ascolta il documento di stato; lo sweep interroga
  `nextSyncAt <= ora` ordinato per `nextSyncAt` (indice collection group),
  così chi è in backoff non affama gli altri.
- **Ricevute admin** in `receipts/admin_{requestId}`: la stessa `requestId` dopo
  azioni successive restituisce il risultato originale.
- **Proposte tolte da un dirigente** restano nella vista del ragazzo
  (`decision` `rejected`/`removed`), non contano nel tetto, e "Ritira" le chiude
  per sempre (un Ripristina non le riporta). Un'iscrizione annullata o un
  account cancellato le ritaglia come `registration_inactive`/`account_deleted`.
- **Annulla un ritiro** su una canzone nel frattempo rifiutata o tolta è una
  riproposta: torna `pending` con `decisionPrevious`.
- **Creazione e ricreazione** controllano i permessi prima di lease e Spotify;
  la ricreazione usa la `requestId` come id di creazione (idempotente, ritrovata
  dal marcatore). Le canzoni non ancora note passano dal limite di 15 al minuto.
- **Dopo un collegamento riuscito** (stesso account dopo uno scollegamento,
  oppure conferma di un account diverso) il trigger `onSpotifyConnected` sul
  documento `integrations/spotify` (parte solo se lo stato è `connected` e
  l'`epoch` è cambiato) sveglia i momenti playlist del palo: alza
  `desiredRevision` e rende dovuto `nextSyncAt` sul documento di stato (solo
  `update`), così parte la sync senza aspettare lo sweep. La callable risponde
  prima: il riallineamento non pesa sul tempo del collegamento. Se la playlist
  è di un altro account ne crea una nuova sul nuovo; la vecchia non si tocca.
  Si sbloccano solo i momenti fermi per `account_changed` o `spotify_forbidden`.
  Best effort: un errore finisce nel log e lo sweep fa da rete; se la
  ricreazione fallisce, la gestione mostra il banner e "Crea nuova playlist"
  anche per `account_changed` (per `spotify_forbidden` invita a ricollegare).
- **Ricreazione idempotente anche dal client:** "Crea nuova playlist" riusa la
  stessa `requestId` finché l'esito è incerto; `expectedRevision` è
  `momentRevision` della vista di gestione.
- **Momento nascosto con proposte proprie:** la card resta nel programma con
  "Proposte chiuse" e "Apri la playlist"; la pagina mostra solo "Le tue
  proposte" (niente conteggi né elenco, che il server non manda).
- **Intenzioni del client** (requestId riusata su esito incerto): scadono dopo
  10 minuti e si chiudono quando un'azione opposta riesce o un refresh mostra
  l'esito; una mutazione scarta i refresh partiti prima.
- **`finish`** restituisce `returnTo` (quello di `start`): serve quando il
  browser che torna da Spotify non ha più il ritorno in sessionStorage.
  (Review indipendente e collaudo, 2026-12-05.)

## Playlist esistente (2026-12-05, dopo il collegamento in produzione)

Claudio ha già una playlist "Galà Giovani Palo Roma Est 2027" (pubblica, con
14 collaboratori che aggiungono brani dal link di Spotify). Il momento "Gran
Gala 2027" in produzione è in bozza e non ha ancora creato nessuna playlist.

### Decisioni (Paolo, 2026-12-05)

| Tema | Decisione |
| --- | --- |
| Playlist | l'admin può usare una playlist che ha già (incolla il link) invece di farne creare una nuova |
| Vista ragazzi | mostra **tutta** la playlist di Spotify, anche i brani messi col link (copertina, titolo, artisti, mai chi li ha aggiunti) |
| Canzone che c'è già | non consuma il tetto di chi la propone, ma la richiesta viene registrata (+1 sostenitore: ai dirigenti serve per vedere le più gettonate); su Spotify resta una copia sola; al ragazzo "È già in playlist." Vale solo per i brani messi col link (decisione dopo la review: quelli già in playlist dal sito consumano il tetto) |
| "Ascolta su Spotify" | con una playlist esistente compare **subito** (`openToParticipants: true` quando la si collega; il dirigente può sempre chiuderla) |

Eccezione esplicita a "Mai `collaborative`" e a `public: false`: la playlist
esistente è di Claudio e resta com'è. L'app non ne cambia **mai** nome,
descrizione, visibilità o collaboratori.

### Server

Campo nuovo sul momento: `playlist.source` (`"created"` | `"existing"`,
assente = `"created"` per i momenti già salvati) e `playlist.existingName`
(nome letto da Spotify al collegamento, solo per mostrarlo all'admin).
Allowlist e validazione aggiornate ovunque si scrive `playlist`.

`playlistAdmin`, azioni nuove (stesso stile delle altre: `expectedRevision`,
`requestId`, admin del palo ricontrollato):
- `useExistingPlaylist({momentId, expectedRevision, link, requestId})`.
  Link accettati: `https://open.spotify.com/playlist/{id}` (anche con
  `/intl-xx/` e query `?si=…`), `spotify:playlist:{id}`; `id` =
  `[A-Za-z0-9]{22}`; altro ⇒ `invalid-argument` "Incolla il link di una
  playlist di Spotify.". Spotify deve essere collegato. `GET
  /v1/playlists/{id}` con il token del palo: 404 ⇒ `failed-precondition`
  reason `playlist_not_found` "Non trovo questa playlist su Spotify: controlla
  il link."; `owner.id !== integration.accountId` ⇒ `failed-precondition`
  reason `playlist_not_owned` "La playlist deve essere dell'account Spotify
  collegato.". Poi scrive `spotifyPlaylistId`, `spotifyUrl`
  (`https://open.spotify.com/playlist/{id}`), `accountId`, `source:
  "existing"`, `existingName`, `creationRequestId: null`,
  `openToParticipants: true`, `revision + 1`, e incrementa `desiredRevision`
  (la sync aggiunge le proposte già fatte). Vale in bozza e da pubblicato.
  Stesso id già collegato ⇒ nessuna scrittura, stessa risposta.
- `useNewPlaylist({momentId, expectedRevision, requestId})`: solo con
  `source: "existing"`. Toglie id, url, account, `existingName`, rimette
  `source: "created"` e `openToParticipants: false`; se il momento è
  pubblicato crea subito la playlist nuova (`ensureSpotifyPlaylist`), in
  bozza la crea la pubblicazione come oggi. I brani già aggiunti restano nella
  playlist di prima (la generazione cambia, `managedUris` riparte).
- Pubblicare con `source: "existing"` non crea niente (ramo `reuse` già
  esistente). Cambio di account con playlist esistente: stesso banner
  `account_changed`; oltre a "Crea nuova playlist" l'admin può collegarne
  un'altra con `useExistingPlaylist`.

Sync (`playlistSync.js`) con `source: "existing"`:
- mai `updatePlaylist` (niente rinomina né descrizione);
- `toClaim` vuoto: un brano che c'è già su Spotify e non è in `managedUris`
  non diventa dell'app, quindi togliere la proposta dall'app non lo toglie da
  Spotify. Restano dell'app solo i brani che l'app ha aggiunto
  (`managedUris`, compresi gli inflight riconciliati);
- rimozioni come oggi, solo `managedUris`. Limite noto e accettato: la DELETE
  di Spotify toglie tutte le copie di un URI, quindi se qualcuno col link ha
  aggiunto lo stesso brano che l'app gestisce, togliere quello dell'app toglie
  anche la copia del link; lo stesso vale per la deduplica dei doppioni.

Brani remoti (vista ragazzi e "Gestisci"): la lettura `GET items` che oggi
serve solo per le copertine (cache server 10 minuti per playlist) conserva
per ogni item `trackId`, `title`, `artists`, `cover`, `explicit`,
`durationMs`, nell'ordine di Spotify, mai `added_by`. Ordine della tracklist:
quello di Spotify, poi i brani dell'app desiderati e non ancora sincronizzati.
Un brano è "in playlist" se è nella lettura remota oppure è desiderato
dall'app. Ai ragazzi nessun nome; i brani solo-link non hanno azioni
(nessun "Togli", nessuna "Segnala": la segnalazione richiede il documento
`songs`). Con `source: "created"` la vista resta quella di oggi.

`proposeSong`: se il brano è stato messo col link (su Spotify, non in
`managedUris`, lettura fresca: vedi "Tetto e brani del link" più sotto, che
sostituisce la versione precedente di questo paragrafo) l'entry nasce con
`capExempt: true` e la risposta ha `alreadyInPlaylist: true`. Il tetto conta
solo le entries attive senza `capExempt`. Le entries esenti non rendono il
brano desiderato: se sparisce da Spotify la sync non lo rimette.
`undoWithdraw`/ripristini mantengono `capExempt` dell'entry.

"Gestisci": per ogni canzone `fromLink: true` quando è nella lettura remota e
non in `managedUris`; per queste niente "Rimuovi", al suo posto la nota
"Aggiunta col link: si toglie da Spotify.". Ordinamento per sostenitori
invariato (le più gettonate in alto).

### Client

- Editor del momento playlist (dove c'è "Canzoni a testa"): blocco "Playlist
  su Spotify" con due scelte, "Nuova playlist" (oggi) e "Una che hai già"
  (campo link + "Usa questa playlist"). Collegata: nome (`existingName`),
  attribuzione Spotify, "Cambia" (nuovo link) e "Usa una nuova" (conferma
  "Le canzoni già aggiunte dal sito restano nella playlist di adesso.").
  Errori `playlist_not_found` e `playlist_not_owned` sotto il campo.
- Pagina playlist dei ragazzi: tracklist completa come sopra; meta "N brani"
  sul totale; finché la lettura remota non è arrivata niente "Ancora nessuna
  canzone" con `source: "existing"`; toast "È già in playlist." con
  `alreadyInPlaylist`.
- Pagina privacy: "in una playlist dell'account Spotify del palo" (non più
  "privata").

### Note di implementazione (2026-12-05)

- Risposta di `useExistingPlaylist` e `useNewPlaylist`: `{revision, spotifyUrl,
  source, existingName, openToParticipants}`. Errori: link non valido
  `invalid-argument` reason `invalid_link`; Spotify non collegato
  `failed-precondition` reason `spotify_not_connected`/`spotify_expired`;
  `useNewPlaylist` su una playlist già del sito `failed-precondition` reason
  `not_existing`. `useExistingPlaylist` gira sotto la lease della sync come la
  creazione: con un worker in corso risponde `aborted` reason `busy`.
- `useNewPlaylist` da pubblicato: prima cambia i campi (revisione + 1), poi
  `ensureSpotifyPlaylist`. Se la creazione non finisce (lease occupata,
  Spotify giù, collegamento scaduto) il momento resta `created` senza playlist:
  un nuovo `useNewPlaylist`, con qualsiasi `requestId` e senza controllo di
  revisione, riprende la creazione invece di rispondere `not_existing`. Il
  client rilegge i momenti dopo ogni errore e mostra "Riprova" sul momento
  pubblicato rimasto senza playlist; `busy` diventa "Il server è occupato".
- Cambio di account con playlist esistente: `onSpotifyConnected` **non** crea
  una playlist nuova (la sync resta `blocked` `account_changed`); decide
  l'admin. Anche la pubblicazione non la sostituisce mai.
- Vista ragazzi: `source`, `remoteLoaded` (false nel `context`, che non chiama
  Spotify) e `fromLink` sulle righe; la tracklist completa arriva da `covers` e
  dalle risposte delle azioni. "Gestisci": `source`, `existingName`,
  `remoteLoaded`, `fromLink`; i brani solo-link hanno `decision: "auto"`,
  `supporters: 0`, `revision: 0`.

### Tetto e brani del link (decisione dopo la review, 2026-12-05)

Sostituisce la nota precedente secondo cui `capExempt` valeva anche per i
brani già in playlist dal sito.

- L'esenzione dal tetto vale **solo** per i brani messi col link: su Spotify,
  non in `managedUris` (generazione della playlist attuale) e visti da una
  lettura fresca. Un brano già in playlist perché un altro ragazzo l'ha
  proposto dal sito torna al comportamento di sempre: il +1 consuma il tetto e
  la risposta non ha `alreadyInPlaylist`. Con `source: "created"` nessuna entry
  è mai esente. `alreadyInPlaylist` nella risposta di `proposeSong` vuol dire
  "esente".
- Verifica: la lettura in cache (10 minuti) sceglie solo i candidati; per un
  candidato il server controlla che la riga `managedUris` manchi, poi rilegge
  la playlist senza cache e, nella transazione, ricontrolla che la riga manchi
  ancora. Altri +1 sullo stesso brano o un nuovo giro della transazione non
  tolgono l'esenzione. Spotify lento o in pausa = non esente.
- Best effort: un brano messo col link da meno di 10 minuti, che la cache non
  ha ancora, fa pagare il tetto.
- Rischio di rate limit al galà: ogni proposta di un brano del link costa una
  lettura fresca della playlist, cioè una chiamata a Spotify ogni 50 brani
  (una playlist di 300 brani = 6 chiamate a proposta). Con molte proposte di
  brani del link nello stesso minuto si può arrivare al limite di Spotify: il
  sito risponde "non esente" (la proposta paga il tetto) e la sync aspetta.
- "Gestisci": un brano del link sta nella scheda playlist finché è su Spotify
  e la decisione non è `rejected`/`removed`, con i suoi voti e chi li ha dati
  (anche se sono tutti +1 esenti); non compare tra "Da approvare". Nella vista
  dei ragazzi le righe del link mostrano i voti del documento `songs`.
- Le entry `capExempt` non rendono un brano "desiderato": in playlist ⇔
  decisione `auto`/`approved` e almeno un sostenitore attivo non esente.
  `supporters` resta il totale dei voti (più votate); `payingSupporters` conta
  i non esenti ed è aggiornato nelle stesse transazioni di `supporters`
  (proposta, ritiro, annulla, moderazione, abbinamento di una richiesta,
  riconciliatore delle iscrizioni, cancellazione account). Le canzoni salvate
  prima del campo non hanno entry esenti: vale `supporters`.
- `undoWithdraw` di un'entry esente resta esente (niente controllo del
  tetto); un'entry che pagava continua a pagare. L'entry nata dall'abbinamento
  di una richiesta paga sempre.
- Per chi ha proposto un brano del link la proposta compare "in playlist"
  finché il brano è su Spotify (la vista lo controlla con la lettura remota).

### Cache remota

- `getPlaylistTracks` risponde `{items, fetchedAt}` (`fetchedAt` = quando la
  lettura è partita). Dopo ogni scrittura su Spotify la sync svuota la cache
  della stessa istanza e scrive `remoteChangedAt` nello stato prima e dopo la
  scrittura, anche quando fallisce o la risposta si perde: una lettura in
  cache più vecchia di quel timbro viene rifatta senza cache (vista dei
  ragazzi e "Gestisci"). Momento nascosto: la vista ha `remoteLoaded: true`
  (non mostra l'elenco), il client non ritenta.
- Vista dei ragazzi: un brano che l'app gestisce ancora ma non vuole più (sta
  per uscire) non si mostra anche se la lettura lo ha.
- "Gestisci", `toSync` con playlist esistente: desiderati che non sono né su
  Spotify né in `managedUris`, più `managedUris` non più desiderati.
- Client: le risposte delle azioni passano da `keepRemoteTracklist`; con
  `remoteLoaded: false` la pagina richiede `covers` fino a 4 volte con attese
  crescenti (1,5, 3, 6, 12 secondi), poi mostra "Impossibile caricare la
  playlist." con "Riprova".
- Caricamento (5 dicembre 2026, dopo la prima prova in produzione): skeleton
  della pagina al primo caricamento; righe skeleton (sotto le canzoni del sito,
  se ci sono) finché i brani di Spotify non arrivano; copertine ancora in
  arrivo pulsano invece di mostrare il segnaposto "senza copertina", che resta
  per richieste scritte a mano e copertine davvero mancanti. Il programma
  dell'attività mostra il suo skeleton se `publishedMoments > 0`
  (`docs/PROGRAMMA_PRIMO_INCREMENTO.md`).

### Limiti noti (documentati, nessun codice)

- **E1 → E2 → E1**: tornando alla playlist E1 dopo E2, le righe
  `managedUris` di E1 sono già state cancellate dalla sync di E2 (altra
  generazione). I brani che l'app aveva messo in E1 diventano "del link": la
  sync non li toglie più e chi li propone non consuma il tetto.
- Niente impedisce di collegare la stessa playlist a due momenti: le due sync
  lavorano indipendenti e ognuna vede i brani dell'altra come "del link".
- Finestra stretta di `reconcileInflight`: se qualcuno aggiunge col link lo
  stesso brano che una sync sta aggiungendo (scrittura su Spotify fatta, riga
  `managedUris` non ancora scritta), una proposta in quell'istante può essere
  esente, e la riconciliazione può attribuire all'app la copia messa col link.
