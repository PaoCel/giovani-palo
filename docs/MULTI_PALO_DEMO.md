# Ambienti, multi-palo e demo

Un solo codice, tre ambienti: **produzione** (`giovani-palo`), **staging/demo**
(progetto separato, es. `giovani-palo-staging`, dominio `demo.gugditalia.it`) ed
**emulatori** (`demo-*`). Un ambiente diverso da produzione non può scrivere
su produzione né mandare email a persone vere.

## Client (Vite)

- Produzione: `npm run build` (nessun `.env` necessario, valori in
  `src/services/firebase/productionSettings.ts`).
- Staging: `cp .env.staging.example .env.staging`, compila i valori del progetto
  di staging, poi `npm run build -- --mode staging`.
- La build fallisce se manca un valore, se un valore coincide con quello di
  produzione (anche nelle forme `<id>.appspot.com`/`<id>.firebaseapp.com`) o se
  `--mode staging` non ha `VITE_APP_ENV=staging`
  (`src/services/firebase/environment.ts`, controllato in `vite.config.ts`). La
  build di produzione rifiuta a sua volta ogni `VITE_FIREBASE_*`,
  `VITE_WEB_PUSH_PUBLIC_KEY`, `VITE_DEFAULT_STAKE_*` e `VITE_APP_ENV` diverso da
  `production`, anche se arrivano dalla shell o da `.env.local`. Il bundle di
  staging non contiene la chiave di produzione (verificato con grep su `dist/`).
- Il bundle si lega all'host che lo serve (`assertHostMatchesEnvironment`): un
  bundle di produzione su `demo.gugditalia.it`/`*-staging.web.app` o uno di
  staging su `gugditalia.it`/`giovani-palo.web.app` non parte. Aggiornare le liste
  in `environment.ts` se nasce un nuovo host di staging. Prima di ogni deploy su
  staging controlla comunque che `dist/` contenga il project id di staging.
- `VITE_DEFAULT_STAKE_ID` (con `_NAME`/`_SLUG`) è il palo mostrato sulle pagine
  pubbliche; in produzione resta `roma-est`. Le collection legacy `events/` e
  `settings/organization` restano di `roma-est` (`LEGACY_DATA_STAKE_ID`).

## Functions

- Il progetto si legge da `GCLOUD_PROJECT`/`FIREBASE_CONFIG` (la CLI li imposta
  su ogni funzione deployata); se non è determinabile, email e link
  **falliscono** (mai un ripiego a caso). Un emulatore delle functions
  (`FUNCTIONS_EMULATOR=true`) è sempre "non produzione", anche se parte col
  progetto di default; lo script `serve` usa comunque `--project demo-room-planner`.
- Produzione: invariata. Fuori da produzione serve `functions/.env.<projectId>`
  (modello: `functions/.env.staging.example`, ignorato da git):
  `APP_PUBLIC_URL` (mai un host di produzione), `EMAIL_ALLOWLIST`,
  `EMAIL_SUBJECT_PREFIX`, `EMAIL_SENDER_ADDRESS`, `WEB_PUSH_PUBLIC_KEY`.
- **Allowlist email** (`functions/lib/emailPolicy.js`, applicata in `deliver()` di
  `functions/lib/brevo.js`): To e BCC valutati uno per uno, indirizzi esatti o
  `@dominio`, niente wildcard; ogni destinatario deve essere UN indirizzo semplice
  (niente virgole, spazi, `<>`: l'email del genitore arriva dal client non
  validata) e a Brevo va la forma normalizzata. Se nessun To è ammesso la mail è "simulata"
  (log con indirizzi mascherati, nessuna chiamata a Brevo, nessuna chiave
  necessaria). Lista vuota o assente = non esce niente. Oggetto con prefisso
  e banner nel corpo.
- Secret per progetto: `BREVO_API_KEY` e `WEB_PUSH_PRIVATE_KEY` vanno creati nel
  progetto di staging (chiavi separate da produzione).

## Pubblicare staging/demo

Progetto `giovani-palo-staging` (creato dall'account `paolo.celestini97@gmail.com`:
sull'altro la quota progetti era piena). Ogni comando usa `--project giovani-palo-staging`
e `--config firebase.staging.json`, mai `--project` da solo.

- Hosting: `firebase deploy --only hosting --config firebase.staging.json --project giovani-palo-staging`.
  Il predeploy costruisce `dist-staging/` (`npm run build:staging`, usa `.env.staging`)
  e lancia `tools/check-staging-bundle.mjs`, che blocca il deploy se il bundle
  contiene valori di produzione, non è noindex o il progetto è quello di produzione.
  La build di staging emette `robots.txt` (Disallow), meta `noindex`, nome PWA
  "(Demo)"; l'hosting aggiunge `X-Robots-Tag`.
- Ordine: rules/indici -> storage -> functions -> hosting, con `--only` mirati.
- Functions: `functions/.env.giovani-palo-staging` (da `functions/.env.staging.example`)
  e secret `BREVO_API_KEY`, `WEB_PUSH_PRIVATE_KEY` nel progetto di staging.

**Stato al 2026-11-11, sera**: functions (39, con `--force`: `functions/index.js`
non era cambiato, nessuna da cancellare) e poi hosting da `30b16a6` (service
worker v48, modalità rapida e stato «Annunciata»), dallo specchio pulito di
`main` sul mini con `--account paolo.celestini97@gmail.com`; prima del deploy
delle functions servono `mini put .env.staging` e `mini put
functions/.env.giovani-palo-staging`. Rules, indici e storage non sono
cambiati dal 5 novembre. Seed non riapplicato.
**Stato al 2026-11-11, mattina**: solo hosting, da `e23d09f` (service worker v47, tema
dell'anno su tutta l'app), dallo
specchio pulito di `main` sul mini con `--account paolo.celestini97@gmail.com`;
rules, indici, storage e functions non sono cambiati dal 5 novembre.
**Stato al 2026-11-05**: staging allineato a `main` (rules, indici, storage, 39
functions con `--force` per le politiche di retry; hosting v44 da `cfb180e`, sempre il 5/11). Il service
agent di Storage ha ora `roles/firebaserules.firestoreServiceAgent`, senza il
quale le storage rules che leggono Firestore negavano gli upload.
**Stato al 2026-10-07**: pubblicati rules, indici, storage, 16 functions e hosting;
dominio `demo.gugditalia.it` attivo (record `CNAME demo` verso
`giovani-palo-staging.web.app` su register.it, certificato emesso da Firebase).
Il `BREVO_API_KEY` di staging è una copia di quello di produzione, ma l'allowlist
limita le mail vere a `paolocelestini23@gmail.com`.

- **Auth**: Identity Platform con email/password, dominio `demo.gugditalia.it`
  autorizzato e **registrazione chiusa** (`client.permissions.disabledUserSignup`):
  `accounts:signUp` risponde `ADMIN_ONLY_OPERATION`, anche per l'accesso anonimo.
  Gli account li crea solo il seed (Admin SDK); dal 2026-11-05 la build di
  staging non mostra "Crea un account" né Google (`src/utils/accountCreation.ts`). Per riaprire la
  registrazione: `PATCH .../admin/v2/projects/giovani-palo-staging/config?updateMask=client.permissions.disabledUserSignup`
  con `false`, più `VITE_DEMO_SIGNUP_OPEN=true` in `.env.staging` e un deploy
  dell'hosting, perché la build rimostri "Crea un account" (solo email: Google
  e l'accesso anonimo sullo staging non sono attivi, e Google resta nascosto).
  Per richiuderla: `true` sulla stessa chiave, riga tolta da `.env.staging`,
  deploy dell'hosting.
- **Primo deploy delle functions** (gen2 su progetto nuovo): serve un Owner per i
  binding IAM (pubsub `serviceAccountTokenCreator`, compute `run.invoker` e
  `eventarc.eventReceiver`), i trigger Firestore falliscono per qualche minuto
  finché l'Eventarc Service Agent non propaga, e la CLI chiede la cleanup policy
  (`firebase functions:artifacts:setpolicy --location europe-west1 --days 1 --force`).
  Si ritenta lo stesso deploy finché `firebase functions:list` mostra 16 funzioni.

## Creare un palo

```sh
node tools/create-stake.mjs --project <id> --id palo-napoli --name "Palo di Napoli" \
  --unit "Rione Vomero" --unit "Ramo Posillipo:ramo" \
  --admin-email presidente@example.org --admin-first Mario --admin-last Rossi \
  --admin-unit "Rione Vomero"            # dry-run; aggiungi --apply per scrivere
```

- Rifiuta di sovrascrivere un palo esistente. Id unità = `<palo>-<slug>` (unico
  fra pali).
- L'admin va assegnato a un'unità (non può cambiarla da solo e il
  completamento profilo la richiede) e ha la data di nascita `1980-01-01`
  come segnaposto (modificabile da `/me`). Niente password: lo script stampa il
  link per sceglierla (con gli emulatori `--admin-password`).
- Produzione: `--production` e `CONFIRM_PROJECT=giovani-palo`.

## Seed demo (4 ruoli)

`tools/seed-demo.mjs` scrive il palo `palo-demo` con admin, dirigente di unità,
partecipante (Sofia, 15 anni), ragazzo sotto i 14 anni (Nicolò, 12) e genitore
(2 figli: uno già autorizzato, uno in attesa per provare "Autorizza ora" e il
link di firma), le attività e le iscrizioni: viaggio futuro con piano stanze
pubblicato, Gran galà (senza autorizzazione del genitore, Sofia, Nicolò e
Matteo iscritti, Chiara no) con il momento playlist in bozza, campeggio futuro,
campeggio concluso con galleria, pattuglie, comitati, staff e sondaggio, tre
annunciate; più i post della home. La bozza della playlist la scrive
l'handler vero di `playlistAdmin` (se esiste già resta com'è): pubblicarla crea
la playlist sull'account Spotify collegato da `/admin/spotify`. Il nome
del campeggio segue la stagione delle date. Le immagini della galleria sono
illustrazioni senza persone in `tools/demo-media` (rigenerabili con
`python3 tools/demo-media/generate.py`), caricate su Storage a ogni seed con
mediaId nuovi: un mediaId cancellato lascia una tombstone che cancellerebbe i
file ricaricati con lo stesso id. `--no-media` salta i file.
Rifiuta produzione e qualsiasi progetto che non sia emulatore `demo-*` o
`*-staging`/`*-demo`. Deterministico: ids fissi, date relative a `--today`.

```sh
# Emulatori (multi-palo, con Storage): firebase.multistake-test.json
firebase emulators:start --config firebase.multistake-test.json --project demo-room-planner
GCLOUD_PROJECT=demo-room-planner FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 \
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9299 \
  node tools/seed-demo.mjs --reset --apply
# UI: config "vite-demo-emulators" in .claude/launch.json (VITE_DEFAULT_STAKE_ID=palo-demo)

# Staging: l'Admin SDK accetta solo service account o ADC, e il service account
# dell'Admin SDK di staging non si può impersonare. Si crea una chiave
# temporanea, si passa solo al processo del seed e si cancella subito dopo.
SA=firebase-adminsdk-fbsvc@giovani-palo-staging.iam.gserviceaccount.com
( umask 077; gcloud iam service-accounts keys create /percorso/fuori/dal/repo/key.json \
    --iam-account $SA --project giovani-palo-staging --account paolo.celestini97@gmail.com )
GOOGLE_APPLICATION_CREDENTIALS=/percorso/fuori/dal/repo/key.json \
  node --env-file=$HOME/.config/giovani-palo-demo.env tools/seed-demo.mjs \
  --project giovani-palo-staging --reset --apply      # senza --apply è un dry-run
gcloud iam service-accounts keys delete <KEY_ID> --iam-account $SA \
  --project giovani-palo-staging --account paolo.celestini97@gmail.com
```

`~/.config/giovani-palo-demo.env` (permessi 600, fuori dal repo) contiene
`DEMO_PASSWORD` e `DEMO_EMAIL_BASE` (una casella vera, `nome@dominio`): gli
account diventano `nome+admin`, `+dirigente`, `+ragazzo`, `+ragazzo12` e
`+genitore`, così reset password e mail arrivano. `DEMO_PARENT_EMAIL`, se
presente, vince sull'alias `+genitore` per le copie firmate. Ogni alias che
deve ricevere mail Brevo va anche in `EMAIL_ALLOWLIST` (più `+nuovo`, `+nuovo2`,
`+nuovo3` per le registrazioni di prova); il reset password parte da Firebase
Auth e non passa dall'allowlist. `node --env-file` legge il file senza passare dalla
shell. Ultimo seed su staging: 2026-11-05 (`--today 2026-11-05`, 40 iscrizioni, 8
media, piano tende del campeggio concluso, 38 moduli firmati con PDF). La chiave appena creata può dare `UNAUTHENTICATED` per un minuto:
si aspetta e si ritenta. Test: `functions/tests/demoSeedContentEmulator.test.mjs`
(contenuti visti dai quattro ruoli con le query del client) e il blocco "dati
demo" di `multiStakeIsolationEmulator.test.mjs`, da lanciare in due
`emulators:exec` separati (insieme un test del palo A fallisce per una corsa
dei trigger).

`--reset` cancella tutto il palo demo (documenti, profili e account Auth con
`stakeId` demo, token, cache firme dei genitori demo, prefissi Storage del palo).
Login senza `DEMO_EMAIL_BASE`: `admin|dirigente|partecipante|ragazzo12|genitore.demo@example.invalid`; password
`Demo-2026!` solo negli emulatori, altrove `DEMO_PASSWORD` (min 12 caratteri).
La casella del genitore (copia firmata del modulo) deve stare in
`EMAIL_ALLOWLIST` di staging.

## Rischi noti, non ancora chiusi

- **Mail di Firebase Auth fuori dall'allowlist.** L'allowlist copre solo Brevo.
  Su staging il rischio è chiuso dalla registrazione disabilitata (nessun
  visitatore può creare un account, quindi verifica e reset non partono verso
  indirizzi arbitrari); se si riapre la registrazione torna aperto.
- **Firma di Matteo nella demo.** Il link di firma consuma l'autorizzazione in
  attesa del seed: dopo averla firmata (collaudo del 2026-10-07) serve
  `--reset --apply` per ripristinare lo stato "in attesa".
- `validRegistrationCreate` non controlla né il palo dell'utente né `unitId`: chi
  è loggato può iscriversi a qualunque attività pubblica aperta di qualunque
  palo con un `unitId` a scelta (probabilmente voluto, da decidere col punto 5).
- Il link di firma di Matteo nella demo è derivato da una stringa fissa del
  repo pubblico: chiunque sappia la regola può firmare la demo (la copia va a
  `DEMO_PARENT_EMAIL`). Accettato; non usarlo per dati veri.
- `--reset` cancella anche chi si è registrato da solo nel palo demo (profilo e
  account Auth): il dry-run elenca `nonSeedUsers`, leggilo prima di `--apply`.
  La cache firme è globale per hash email: un `DEMO_PARENT_EMAIL` uguale a quello
  di un genitore vero di un altro palo gli cancellerebbe la firma salvata.
- `users/{genitore}/children` è elencabile dall'admin del palo solo con
  `where("stakeId","==",...)`.

- `canCreateOwnUser` accetta qualsiasi `stakeId`: prima di aprire a pali veri
  serve `exists(/stakes/$(stakeId))` (punto 5 del piano).
- Un partecipante o genitore può cambiare `stakeId` del proprio profilo (le
  rules lo consentono); con più pali il selettore va protetto.
- `parentAuthorizationSignatureCache` è per hash dell'email, non per palo: la
  stessa email riusa la firma in pali diversi (accettabile: è lo stesso
  genitore).
