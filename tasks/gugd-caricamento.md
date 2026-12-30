---
id: gugd-caricamento
title: "Elenco attività: scheletro, strada di riserva e «Riprova»"
status: done
impact: 3
urgency: 3
effort: M
delivery: deploy
surface: [web]
source: paolo
opened: 2026-12-30
started_at: 2026-12-30
touched: 2026-12-30
due:
blocked_by: []
branch:
session:
stopped_at: "In produzione e sulla demo dal 2026-12-30 (solo hosting, da 5b35b72, service worker v58)"
next: ""
verified: "In produzione e sulla demo dal 2026-12-30, da 5b35b72. Dal vivo su gugditalia.it (Chrome, prima visita): normale 0,5-0,6 s a linea stabile, canale bloccato 2,6-3,5 s, IndexedDB occupata 2,4 s, tutto muto avviso a 8,3 s, «Riprova» funzionante, cache senza rete con avviso; mai un falso vuoto. Demo: normale, canale bloccato e tutto muto, profilo con la v54 passato alla v58, home, catalogo e login senza errori. Prima del rilascio: tsc 0; node --test 2218 prove, 2209 passate, 0 fallite, 9 saltate; vite build 0. Chrome sulla build servita in locale (letture pubbliche di produzione): 24 casi su home e catalogo fra rete normale, canale bloccato, IndexedDB occupata, tutto bloccato, «Riprova», cache piena e cache con la sola attività passata; mai «nessuna attività» né «0 attività» a lettura non riuscita. Safari nel simulatore iPhone: normale, canale bloccato e tutto muto, più 4 giri alternati con la versione online (falso vuoto 4 su 4 prima, 0 su 4 dopo, tempi alla pari). Emulatori con le rules vere: publicListLoading.mjs 7 gruppi su 7, due pali con il palo scelto assente dalla cache, 32 controlli su 32 con tre ruoli. Prove scritte da un altro agente, controllate con le mutazioni. Non provato: Safari su Mac, telefono vero, PWA installata con il service worker, App Check."
links: []
done_at: 2026-12-30
---

## Contesto

Paolo, 30 dicembre 2026, da Safari su Mac e non collegato: tutto veloce, ma l'elenco delle attività ci ha messo tantissimo e sembrava vuoto. In incognito, riaprendo e da iPhone alla prima visita era istantaneo: un episodio solo, sul suo profilo.

Tempi sul sito vero (Chrome, comparsa dell'attività su `/activities?stake=roma-est`): computer 0,6 s e poi 0,2 s; iPhone emulato in 4G buono 1,6 s e poi 0,35 s, in 4G lento 3,9 s e poi 0,46 s. Uguali prima e dopo il tema 2027.

## Diagnosi

- Mentre carica, `/activities` lascia bianco lo spazio della lista.
- Con cache vuota e server che non risponde, `getDocs` dopo 10 s restituisce un elenco vuoto senza errore: il sito dice «0 attività» e `cachedFetch` lo tiene per 60 s. Riprodotto.
- Un render con `loading=false` e lista vuota appena i pali sono pronti: lampo di «nessuna attività». Riprodotto.
- Causa dell'episodio non accertata. La più probabile: la pulizia della cache di Firestore oltre 40 MB blocca IndexedDB (28,9 s con un profilo gonfiato apposta), quindi solo profili con molti dati.

## Decisione di Paolo, 30/12

- Sì: scheletro, strada di riserva se Firestore non risponde in circa 2 secondi, «Riprova» al posto di «nessuna attività» quando la lettura non è riuscita.
- No, per ora: pagine pubbliche che non aspettano il controllo dell'accesso. Guadagno solo sui telefoni con poca rete, ma tocca l'accesso di tutti.

## Fatto sul branch, 30/12

- **Scheletro** in home e `/activities`: stesse card e righe di quelle vere, stesse misure (riga 225 px a 1280 e 186 px a 390, card 375×593). Le righe sono quante ne aveva l'elenco all'ultima visita (un numero in `localStorage`, due alla prima).
- **Strada di riserva**: se l'SDK tace per 2 secondi, o dice subito di non aver letto, pali e attività si leggono via REST (`runQuery`, senza IndexedDB, Auth e canale Listen). Tempo massimo 8 secondi. Quando l'SDK risponde in tempo non parte nessuna lettura in più.
- **«Riprova»**: una lettura non riuscita non diventa mai «nessuna attività» né «0 attività». Un vuoto vale solo se lo dichiara il server; un vuoto uscito dalla cache o da un tempo scaduto non resta in memoria. Con la rete che torna o la scheda di nuovo in primo piano si riprova da soli.
- «Tutta Italia» con un palo che non risponde: si vedono gli altri, con avviso e «Riprova».
- **La cache del dispositivo non vale come letto** (review del 30/12, sotto): i documenti in cache si mostrano subito, ma che cosa c'è lo dice il server. Finché non risponde l'elenco è provvisorio; la riserva resta armata a 2 secondi; in memoria entra solo la risposta del server.

## Review del 30/12: due rilievi, veri tutti e due

1. **Alta, falso «nessuna attività» con la cache non vuota.** Chi aveva aperto il link di un'attività passata aveva in cache quel solo documento: per l'SDK la query dell'elenco trovava «qualcosa», la lettura valeva come riuscita e definitiva, la riserva non partiva e non c'era «Riprova». Riprodotto sulla build di prima: «0 attività» da 0,13 a 0,47 s con la rete buona, per sempre con il canale bloccato o la rete assente, anche dopo il ritorno della rete. Corretto: la risposta dalla cache è «non confermata» (`guardedRead`, `publicRead`), l'elenco è `provisional` finché il server non risponde (`listReader`, `useGuardedList`, `usePublishedActivities`) e una vista senza righe resta scheletro; se nessuna delle due strade conferma, le righe della cache restano a schermo con l'avviso e «Riprova»; con la rete che torna o la scheda in primo piano si rilegge da soli anche un elenco non confermato. La memoria di sessione distingue ciò che viene dal server: un elenco lasciato dalle altre pagine con i dati della cache non vale come letto per home e catalogo.
2. **Media, «Riprova» in home alto 19 px.** Era testo nudo dentro la card. Ora è lo stesso pulsante del catalogo (`btn btn-ghost btn-small`): 85×40 px a 390 e a 1440.

Conseguenza visibile, voluta dal rilievo: chi ha l'elenco in cache ed è senza rete continua a vederlo subito, ma con sopra l'avviso «Il server non risponde» e «Riprova» (prima l'elenco compariva senza dire niente).

## Seconda lettura del 30/12: tre rilievi bassi, sistemati

1. **Il palo scelto si perdeva** se mancava dai pali in cache. Ora si scarta solo quando il server risponde, e un link a un palo inesistente non sostituisce più quello salvato.
2. **Palo storico**: un vuoto via REST per Roma Est vale «non letto», perché i dati precedenti al multi-palo si leggono solo dalla strada principale.
3. **`getDocsCacheThenServer`** ora ha le sue prove in `npm test` (`tests/cacheThenServer.test.mjs`).

Visto su Safari nel simulatore: «Riprova» su `/activities` finiva sotto la barra fissa di accesso. Tolto lo spazio sopra l'avviso, ora sta a schermo senza scorrere.

## Tempi, Chrome, comparsa della prima attività su `/activities?stake=roma-est`

| Caso | Prima | Dopo |
| --- | --- | --- |
| Normale, cache vuota (mediana di 6 giri) | 0,54 s, con un lampo di «0 attività» | 0,44 s, scheletro |
| Canale Listen bloccato, cache vuota | mai: «0 attività» dopo 10,3 s | 2,5 s |
| IndexedDB occupata 15 s | 15,0 s | 2,3 s |
| Niente risponde, rifiuto immediato | «0 attività» dopo 0,2 s, nessun modo di riprovare | avviso con «Riprova» dopo 0,2 s |
| Niente risponde, silenzio | «0 attività» dopo 10,2 s | scheletro, poi avviso con «Riprova» a 8,2 s |
| Rete tornata e «Riprova» | non c'era | 0,3–0,6 s |
| Cache piena, rete assente | 0,18 s | 0,17 s, poi l'avviso con «Riprova» sopra l'elenco |
| Cache piena, rete normale (chi torna) | 0,13 s | 0,13 s, nessuna lettura in più |

Cache con la sola attività passata (aperta dal suo link), poi `/activities?stake=roma-est`:

| Caso | Prima | Dopo |
| --- | --- | --- |
| Rete normale | «0 attività» da 0,13 a 0,47 s, poi l'elenco | scheletro, elenco a 0,31 s, nessuna lettura REST |
| Canale Listen bloccato | «0 attività» per sempre, nessuna lettura REST | scheletro, elenco a 2,3 s |
| Niente risponde, silenzio | «0 attività» per sempre | scheletro, avviso con «Riprova» a 8,2 s |
| Niente risponde, rifiuto immediato | «0 attività» a 0,24 s, senza «Riprova» | avviso con «Riprova» a 0,2–0,6 s |
| La rete torna da sola | ancora «0 attività» 8 s dopo | elenco 0,13 s dopo il ritorno, senza toccare niente |

In home gli stessi casi: prima «Nessuna attività pubblicata per il Palo di Roma Est», dopo scheletro, elenco a 2,4 s o avviso con «Riprova».

## Limiti noti

- Con l'accesso fatto e il canale di Firestore bloccato la pagina resta su «Verifica sessione...»: l'elenco non viene nemmeno montato. È la parte che Paolo ha lasciato fuori (pagine pubbliche che non aspettano l'accesso).
- `useAsyncData` può restare in «caricamento» per sempre se una rilettura silenziosa parte mentre la prima lettura è in corso. Letto nel codice, non riprodotto, non toccato: tocca tutte le altre pagine.
- Se un giorno si attiva App Check su Firestore, la strada REST va aggiornata con il suo token, altrimenti viene rifiutata.
- Le altre pagine che leggono l'elenco pubblico (link corto dell'attività, area personale, famiglia, attestato) usano ancora `listPublicEvents`: per loro una cache non vuota resta un dato buono, come prima. Fuori dal perimetro di home e catalogo.
- Una rilettura silenziosa che torna incompleta senza passare dalla cache (un palo di «Tutta Italia» che non risponde più) sostituisce ancora un elenco completo a schermo, con l'avviso. Osservazione del test, non contata fra i rilievi: lasciata com'è.
- «Guarda tutta Italia» nella card vuota di home è ancora testo alto 19 px: c'era già, non è nel rilievo.
