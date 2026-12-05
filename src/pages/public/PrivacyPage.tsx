// =============================================================================
// PrivacyPage replacement — drop-in for src/pages/public/PrivacyPage.tsx
// =============================================================================
//
// WHY: the current PrivacyPage is generic boilerplate. This version adds the
//      GDPR elements the audit flagged: legal basis, sub-processor list,
//      retention statement, enumerated user rights, last-reviewed date,
//      and the new privacy@gugditalia.it contact.
//
// HOW TO USE:
//   1. Verify register.it mailboxes are live: privacy@gugditalia.it +
//      supporto@gugditalia.it. (Done 2026-04-25.)
//   2. Replace the contents of src/pages/public/PrivacyPage.tsx with this file.
//   3. Build & deploy: npm run build && firebase deploy --only hosting
//   4. Visit https://gugditalia.it/privacy and verify it renders.
//
// The PhotoConsentPage already references organization.supportContact, which
// is now populated via AdminSettingsPage with supporto@gugditalia.it — no
// edit needed there.
// =============================================================================

import { Link } from "react-router-dom";

import { PageHero } from "@/components/PageHero";
import { SectionCard } from "@/components/SectionCard";
import { UnofficialDisclaimer } from "@/components/UnofficialDisclaimer";
import { useAsyncData } from "@/hooks/useAsyncData";
import { organizationService } from "@/services/firestore/organizationService";
import { resolvePublicStakeId } from "@/utils/stakeSelection";

const PRIVACY_EMAIL = "privacy@gugditalia.it";
const LAST_REVIEWED = "5 dicembre 2026";

export function PrivacyPage() {
  const { data: organization } = useAsyncData(
    async () => {
      const stakeId = await resolvePublicStakeId();
      return organizationService.getProfile(stakeId);
    },
    [],
    null,
  );

  const supportContact = organization?.supportContact || "supporto@gugditalia.it";

  return (
    <div className="page">
      <PageHero
        className="hero--compact"
        eyebrow="Privacy"
        title="Informativa privacy e cookie"
        description="Come vengono trattati i dati personali raccolti per gestire attività, iscrizioni e supporto organizzativo, in conformità al GDPR e al Codice Privacy italiano."
        actions={
          <Link className="button button--soft" to="/privacy/photos">
            Informativa fotografie
          </Link>
        }
      />

      <SectionCard
        title="Disclaimer importante"
        description="Cos'è davvero questa piattaforma."
      >
        <UnofficialDisclaimer />
      </SectionCard>

      <SectionCard
        title="Titolare del trattamento"
        description="Chi gestisce i tuoi dati e come contattarlo."
      >
        <div className="surface-panel surface-panel--subtle">
          <p>
            Titolare del trattamento è <strong>Paolo Celestini</strong>, persona fisica
            proprietaria della piattaforma. Non si tratta di una società né di un ente:
            il trattamento è gestito direttamente dal titolare individuale che ha sviluppato
            e mantiene questa piattaforma.
          </p>
          <p>
            Per esercitare i tuoi diritti o per qualsiasi richiesta privacy puoi scrivere a
            {" "}<strong>{PRIVACY_EMAIL}</strong>. Per supporto operativo (problemi di iscrizione,
            informazioni sull&apos;attività) usa {supportContact}.
          </p>
        </div>
      </SectionCard>

      <SectionCard
        title="Categorie di dati trattati"
        description="Raccogliamo solo le informazioni necessarie per gestire correttamente attività e iscrizioni (principio di minimizzazione)."
      >
        <div className="stack">
          <div className="surface-panel surface-panel--subtle">
            <h3>Dati richiesti per ogni iscrizione</h3>
            <ul>
              <li>Nome e cognome.</li>
              <li>Email e telefono per conferme e comunicazioni operative.</li>
              <li>Data di nascita per gestire la fascia d&apos;età e i consensi richiesti per i minori.</li>
              <li>Unità / rione di appartenenza, per la visibilità del responsabile locale.</li>
              <li>Eventuali risposte a campi del modulo specifici dell&apos;attività
                (es. allergie, preferenze di stanza, note logistiche) — opzionali e configurabili per attività.</li>
            </ul>
          </div>

          <div className="surface-panel surface-panel--subtle">
            <h3>Dati specifici per i minori</h3>
            <p>
              Per i partecipanti minorenni può essere richiesto il consenso del genitore
              o del tutore legale tramite link inviato via email. Il sistema conserva lo stato
              dell&apos;autorizzazione e i PDF firmati generati dalla procedura in area protetta
              accessibile solo agli admin di palo. Il trattamento segue le indicazioni
              dell&apos;Art. 8 GDPR (in Italia, età minima 14 anni per il consenso digitale;
              GUGD applica la regola operativa più rigorosa di richiedere il consenso del
              genitore per tutti gli iscritti sotto i 18 anni).
            </p>
          </div>

          <div className="surface-panel surface-panel--subtle">
            <h3>Richieste senza account (Notte dei Record)</h3>
            <p>
              Chi non ha un account può segnarsi a un record indicando nome, cognome, unità e il
              testo della proposta. Questi dati li vede solo lo staff, che li usa per collegare la
              richiesta all&apos;iscrizione. Si cancellano in automatico circa 7 giorni dopo la
              data di inizio dell&apos;attività (con un ritardo tecnico fino a un giorno). Se lo
              staff collega una proposta a un&apos;iscrizione, il suo testo resta come una
              qualsiasi proposta fatta con un account. Le richieste restano legate a una sessione
              anonima di quel telefono, non a un account.
            </p>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Base giuridica e finalità"
        description="Perche tratta i tuoi dati e con quale base legale ai sensi del GDPR."
      >
        <div className="surface-panel surface-panel--subtle">
          <ul>
            <li>
              <strong>Consenso (Art. 6, par. 1, lett. a GDPR):</strong> consensi per uso interno e
              uso pubblico delle fotografie; consenso del genitore o tutore per i minori.
            </li>
            <li>
              <strong>Legittimo interesse (Art. 6, par. 1, lett. f GDPR):</strong> coordinamento
              organizzativo e logistico delle attività del palo, gestione di iscrizioni, contatti
              operativi, sicurezza dei partecipanti.
            </li>
          </ul>
        </div>
      </SectionCard>

      <SectionCard
        title="Periodo di conservazione"
        description="Per quanto tempo conserviamo le diverse categorie di dati."
      >
        <div className="surface-panel surface-panel--subtle">
          <ul>
            <li><strong>Profilo utente:</strong> finché l&apos;account e attivo. Profili inattivi
              da oltre 24 mesi vengono eliminati salvo rinnovo del consenso.</li>
            <li><strong>Iscrizioni a una attività e moduli compilati:</strong> 24 mesi dopo la data
              di fine dell&apos;attività.</li>
            <li><strong>Autorizzazioni genitore e PDF firmati:</strong> 24 mesi dopo la
              data di fine dell&apos;attività.</li>
            <li><strong>Tentativi di iscrizione (log tecnico):</strong> 90 giorni.</li>
            <li><strong>Richieste senza account (Notte dei Record):</strong> circa 7 giorni dopo
              la data di inizio dell&apos;attività, con un ritardo tecnico fino a un giorno.</li>
            <li><strong>Token di recupero per iscrizioni guest:</strong> 90 giorni dalla fine
              dell&apos;attività.</li>
            <li><strong>Notifiche admin:</strong> 365 giorni.</li>
            <li><strong>Audit log delle azioni amministrative:</strong> 24 mesi.</li>
          </ul>
        </div>
      </SectionCard>

      <SectionCard
        title="I tuoi diritti"
        description="Diritti riconosciuti dagli articoli 15-22 del GDPR e come esercitarli."
      >
        <div className="surface-panel surface-panel--subtle">
          <ul>
            <li><strong>Accesso (Art. 15):</strong> puoi vedere quali dati abbiamo su di te.
              Direttamente in app per profilo e iscrizioni; per un export completo scrivi a
              {" "}{PRIVACY_EMAIL}.</li>
            <li><strong>Rettifica (Art. 16):</strong> direttamente in app.</li>
            <li><strong>Cancellazione (Art. 17):</strong> richiesta a {PRIVACY_EMAIL}.
              Ti rispondiamo entro 30 giorni.</li>
            <li><strong>Limitazione del trattamento (Art. 18):</strong> richiesta a
              {" "}{PRIVACY_EMAIL}.</li>
            <li><strong>Portabilita (Art. 20):</strong> export dei tuoi dati in formato JSON
              su richiesta a {PRIVACY_EMAIL}, entro 30 giorni.</li>
            <li><strong>Opposizione (Art. 21):</strong> richiesta a {PRIVACY_EMAIL}.</li>
            <li><strong>Reclamo:</strong> puoi rivolgerti al Garante per la protezione dei dati
              personali — <a href="https://www.garanteprivacy.it" target="_blank" rel="noopener noreferrer">
              garanteprivacy.it</a>.</li>
          </ul>
          <p>
            Per i minori, i diritti sono esercitati dal genitore o dal tutore legale.
          </p>
        </div>
      </SectionCard>

      <SectionCard
        title="Sub-fornitori"
        description="Servizi terzi che trattano dati per nostro conto, con un accordo sul trattamento dei dati."
      >
        <div className="surface-panel surface-panel--subtle">
          <p>
            La piattaforma usa i seguenti sub-fornitori:
          </p>
          <ul>
            <li><strong>Google (Google LLC), servizi Firebase e Google Cloud</strong>:
              <ul>
                <li>Cloud Firestore: profili, iscrizioni e autorizzazioni, nella regione UE
                  {" "}<code>eur3</code> (Belgio e Paesi Bassi).</li>
                <li>Cloud Storage: autorizzazioni firmate in PDF, firme, documenti caricati dai
                  genitori, foto e video della galleria, nella regione UE <code>europe-west1</code> (Belgio).
                  Durante il passaggio al nuovo archivio restano copie nel precedente bucket
                  {" "}<code>us-central1</code> (Stati Uniti), usato anche dalle versioni dell&apos;app
                  non ancora aggiornate, fino alla conclusione della migrazione.</li>
                <li>Cloud Functions: logica lato server, nella regione UE <code>europe-west1</code> (Belgio).</li>
                <li>Firebase Authentication: email, nome, password cifrata e, per l&apos;accesso
                  con Google, i dati base del profilo Google. Google gestisce questo servizio solo
                  da data center negli Stati Uniti.</li>
                <li>Firebase Hosting: pubblica le pagine dell&apos;app attraverso una rete di
                  distribuzione globale, che vede l&apos;indirizzo IP e le pagine richieste come
                  per qualunque sito.</li>
              </ul>
            </li>
            <li><strong>Brevo (Sendinblue SAS, Francia)</strong>: invio delle email legate a
              iscrizioni e autorizzazioni. Riceve email e nome del genitore, nome del partecipante,
              nome dell&apos;attività, il link personale e, per la copia firmata, il modulo in PDF
              allegato. Brevo conserva i dati nell&apos;UE (Francia, Germania, Belgio).</li>
            <li><strong>Servizi push dei browser</strong> (Google per Chrome e Android, Apple per
              Safari, Mozilla per Firefox): consegnano le notifiche agli admin che le hanno
              attivate. Il messaggio contiene il nome dell&apos;iscritto ed è cifrato: il servizio
              lo inoltra senza poterlo leggere.</li>
          </ul>
          <p>
            Alcuni di questi fornitori possono trattare dati fuori dall&apos;UE (Google negli
            Stati Uniti per l&apos;accesso; società del gruppo e sub-fornitori di Brevo per il
            supporto tecnico). Questi trasferimenti avvengono con le clausole contrattuali
            standard della Commissione europea e, per Google, anche con l&apos;adesione al
            Data Privacy Framework UE-USA.
          </p>
          <p>
            <strong>Spotify (Spotify AB, Svezia)</strong>: nelle attività con una playlist, la
            ricerca dei brani passa dal nostro server, che invia a Spotify solo il testo cercato.
            I brani scelti finiscono in una playlist privata dell&apos;account Spotify del palo,
            senza il nome di chi li ha proposti. Le copertine si caricano direttamente da
            Spotify, che riceve quindi l&apos;indirizzo IP del dispositivo, come per ogni immagine
            esterna. Spotify tratta questi dati come titolare autonomo, secondo la propria
            informativa.
          </p>
          <p>
            Nessun servizio di analytics, advertising, tracciamento o profilazione è integrato.
            Eventuali nuovi sub-fornitori verranno aggiunti qui prima dell&apos;attivazione.
          </p>
        </div>
      </SectionCard>

      <SectionCard
        title="Cookie e tecnologie simili"
        description="In questa versione dell'app abbiamo scelto il minimo indispensabile."
      >
        <div className="stack">
          <div className="surface-panel surface-panel--subtle">
            <h3>Cosa usiamo adesso</h3>
            <p>
              L&apos;app usa solo strumenti tecnici necessari al funzionamento: sessione,
              autenticazione, preferenze operative, installazione della PWA. Non sono attivi
              banner cookie per profilazione o marketing perché non sono presenti servizi di
              tracciamento pubblicitario o analytics di profilazione.
            </p>
          </div>

          <div className="surface-panel surface-panel--subtle">
            <h3>Quando servirà un banner</h3>
            <p>
              Se in futuro verranno aggiunti analytics non anonimizzati, pixel pubblicitari,
              remarketing o altri strumenti di tracciamento non tecnici, sarà mostrato un banner
              di consenso dedicato prima dell&apos;attivazione.
            </p>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Sicurezza e residenza dei dati"
        description="Dove vengono custoditi i dati e con quali misure tecniche."
      >
        <div className="surface-panel surface-panel--subtle">
          <p>
            Il database è conservato nella regione UE <code>eur3</code> (Belgio e Paesi Bassi).
            Il nuovo archivio dei file e le funzioni lato server sono nella regione
            {" "}<code>europe-west1</code> (Belgio). Durante la migrazione restano copie dei file
            nel precedente archivio <code>us-central1</code> (Stati Uniti), anche per le
            versioni dell&apos;app non ancora aggiornate. Le copie verranno eliminate al
            termine del passaggio, dopo la verifica che il vecchio archivio non sia più usato.
            Altri trattamenti fuori dall&apos;UE riguardano i dati di accesso
            (Firebase Authentication) e i servizi di consegna descritti fra i sub-fornitori.
            L&apos;accesso è regolato da regole di sicurezza per ruolo (admin di palo,
            responsabile di unità, partecipante), validate lato server da Firebase Security Rules.
            La connessione è cifrata in HTTPS. I documenti sensibili (es. autorizzazioni dei minori)
            sono in area di storage protetta, accessibile solo all&apos;admin di palo e al
            titolare dell&apos;iscrizione quando previsto.
          </p>
          <p>
            In caso di violazione confermata che riguardi dati personali, il titolare notifica
            agli interessati e al Garante entro 72 ore, in conformità all&apos;Art. 33 GDPR.
          </p>
        </div>
      </SectionCard>

      <SectionCard
        title="Contatti"
        description="Come scriverci per richieste privacy o supporto operativo."
      >
        <div className="surface-panel surface-panel--subtle">
          <ul>
            <li>Richieste privacy / GDPR: <strong>{PRIVACY_EMAIL}</strong></li>
            <li>Supporto operativo: <strong>{supportContact}</strong></li>
          </ul>
          <p style={{ marginTop: "1rem", fontSize: "0.85em", opacity: 0.75 }}>
            Ultimo aggiornamento: {LAST_REVIEWED}.
          </p>
        </div>
      </SectionCard>
    </div>
  );
}
