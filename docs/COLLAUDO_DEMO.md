# Collaudo a mano sulla demo (dicembre 2026)

Scaletta per provare l'app su `demo.gugditalia.it` (progetto
`giovani-palo-staging`) senza toccare la produzione. Task
`gugd-demo-collaudo`. Dati e procedure della demo: [MULTI_PALO_DEMO.md](MULTI_PALO_DEMO.md).

## Prima di cominciare

1. **Spotify** (developer.spotify.com, app GUGD): in *User Management* aggiungi
   il tuo account Spotify; in *Redirect URIs* aggiungi
   `https://demo.gugditalia.it/admin/spotify` e salva. Senza, «Collega Spotify»
   torna con un errore di Spotify.
2. **Password**: è `DEMO_PASSWORD` del file locale del seed, uguale per tutti
   gli account. In alternativa prova subito «Password dimenticata?» (situazione 1).
3. Le mail arrivano agli alias `+ruolo` della casella indicata in
   `DEMO_EMAIL_BASE`. Quelle di Firebase (reset password) partono da un
   mittente `firebaseapp.com` e possono finire nello spam; quelle dell'app
   hanno l'oggetto `[DEMO]`.
4. Un browser per ruolo (o finestre in incognito), così le sessioni non si
   mescolano.

## Account

| Alias | Chi | Cosa c'è già |
| --- | --- | --- |
| `+admin` | Elena Marchetti, admin del palo | tutto il palo demo; Spotify non collegato |
| `+dirigente` | Roberto Ferri, dirigente del Rione Aurora | vede la sua unità |
| `+ragazzo` | Sofia Bianchi, 15 anni | iscritta al Gran galà, al viaggio e al campeggio concluso |
| `+ragazzo12` | Nicolò Ferraro, 12 anni | iscritto al Gran galà |
| `+genitore` | Laura Conti | figli Matteo (15) e Chiara (17); Matteo iscritto al galà, Chiara no; al viaggio Matteo aspetta la firma, Chiara è autorizzata |
| `+nuovo`, `+nuovo2`, `+nuovo3` | nessuno | alias liberi per registrarti da zero (sono anche nell'allowlist delle mail) |

## Situazioni

### Accesso

1. **Password dimenticata** (`+ragazzo`): «Password dimenticata?», mail di
   Firebase, nuova password, accesso. Atteso: entri e trovi le tue iscrizioni.
2. **Account nuovo** (`+nuovo`): scheda «Crea un account» (c'è solo l'email,
   Google sulla demo non è attivo), completa il profilo con Palo Demo, unità e
   data di nascita. Atteso: l'account compare fra le richieste da confermare
   dell'admin (Persone); finché non lo confermi vede solo ciò che è pubblico.
3. **Conferma del nuovo** (`+admin`): Persone, conferma `+nuovo`. Atteso: al
   suo prossimo caricamento vede le parti del palo (galleria, feed).
4. **Genitore nuovo** (`+nuovo2`): da sloggato apri il campeggio estivo,
   «Iscriviti», scegli che iscrivi un figlio e crea lì l'account (nasce come
   genitore). Atteso: l'iscrizione resta in attesa dell'autorizzazione, che
   si firma dal link nella mail a `+nuovo2`.

### Genitore

5. **Iscrivere un figlio** (`+genitore`): iscrivi Chiara al Gran galà. Atteso:
   iscrizione confermata subito (il galà non chiede l'autorizzazione).
6. **Firma in attesa** (`+genitore`): al Viaggio al Tempio Matteo è in attesa;
   «Autorizza ora», firma il modulo. Atteso: Matteo passa a confermato e la
   copia firmata arriva a `+genitore`. Per riprovarla serve un nuovo seed.

### Playlist del Gran galà

7. **Collega Spotify** (`+admin`): apri la pagina Spotify dell'admin
   (`/admin/spotify`) e collega il tuo account. Atteso: torni sulla demo con
   l'account collegato e il suo nome.
8. **Pubblica il momento** (`+admin`): Gran galà, Programma, «Playlist del
   galà» è in bozza; collega una tua playlist di prova (o lasciane creare una
   nuova) e pubblica. Atteso: il momento compare ai ragazzi iscritti.
9. **Ragazzo che cerca** (`+ragazzo`, 15 anni): cerca un brano e proponilo.
   Atteso: entra subito in playlist (lo vedi anche su Spotify); un brano
   `explicit` resta in attesa; oltre il tetto per persona (5) l'app ti ferma.
10. **Sotto i 14 anni** (`+ragazzo12`): niente ricerca, scrivi titolo e
    cantante. Atteso: l'avviso «Spotify permette la ricerca da 14 anni in
    su…» e la richiesta finisce all'admin da risolvere.
11. **Genitore per i figli** (`+genitore`): proponi un brano per Matteo e, dopo
    la situazione 5, per Chiara. Atteso: il genitore cerca anche per conto dei
    figli; le proposte contano sul tetto di ciascun figlio.
12. **Moderazione** (`+admin`): approva l'explicit, rifiuta o togli un brano,
    risolvi la richiesta di Nicolò. Atteso: la playlist su Spotify segue in
    pochi secondi; un brano tolto e riproposto torna in attesa.
13. **Segnala** (`+ragazzo`): segnala un brano. Atteso: la segnalazione arriva
    all'admin; ai ragazzi non compaiono mai i nomi di chi ha proposto.
14. **Dopo il galà** (`+admin`): apri la playlist ai ragazzi. Atteso: compare
    «Apri in Spotify».

### Dirigente e admin

15. **Dirigente** (`+dirigente`): pagina unità. Atteso: solo i ragazzi del
    Rione Aurora, nessun errore di permessi.
16. **Admin**: iscrizioni del galà, stanze del viaggio, galleria e sondaggio
    del campeggio concluso, feed. Atteso: numeri coerenti col seed (53
    iscrizioni in tutto).

## A fine prova

Di' «ho finito» nella sessione: si richiude la registrazione (Identity
Platform e `VITE_DEMO_SIGNUP_OPEN` tolta da `.env.staging`, poi deploy
dell'hosting). Un nuovo `seed-demo.mjs --reset --apply` rimette la demo da
capo e cancella gli account creati a mano nel palo demo; il collegamento
Spotify e il momento pubblicato spariscono con il palo.
