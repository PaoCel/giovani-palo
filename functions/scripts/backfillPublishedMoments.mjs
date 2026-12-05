#!/usr/bin/env node
/**
 * Riallinea `publishedMoments` sulle attività: quanti momenti del programma
 * sono pubblicati. Il client mostra lo skeleton del programma solo se è > 0;
 * momentsAdmin lo tiene aggiornato da sé, questo script serve per i momenti
 * pubblicati prima del contatore e per correggere eventuali derive.
 *
 * Idempotente: scrive il conteggio esatto (update, mai set) e salta le
 * attività già giuste.
 *
 * Uso (da functions/, con credenziali admin attive):
 *   node scripts/backfillPublishedMoments.mjs                 # dry-run
 *   node scripts/backfillPublishedMoments.mjs --apply         # scrive
 *   node scripts/backfillPublishedMoments.mjs --stake roma-est
 *   GCLOUD_PROJECT=giovani-palo-staging node scripts/backfillPublishedMoments.mjs
 *
 * Progetto: GCLOUD_PROJECT, altrimenti giovani-palo (lo stampa sempre).
 * Ogni attività si legge e si scrive in una transazione, così un publish
 * concorrente non viene sovrascritto.
 */
import { initializeApp, applicationDefault } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const APPLY = process.argv.includes("--apply");
const stakeArgIndex = process.argv.indexOf("--stake");
const ONLY_STAKE = stakeArgIndex >= 0 ? process.argv[stakeArgIndex + 1] : null;
if (stakeArgIndex >= 0 && (!ONLY_STAKE || ONLY_STAKE.startsWith("--"))) {
  console.error("--stake vuole l'id del palo, ad esempio --stake roma-est");
  process.exit(2);
}
const PROJECT = process.env.GCLOUD_PROJECT || "giovani-palo";
console.log(`progetto ${PROJECT}${APPLY ? "" : " (dry-run)"}`);

initializeApp({
  credential: applicationDefault(),
  projectId: PROJECT,
});
const db = getFirestore();

const stakes = ONLY_STAKE
  ? [db.doc(`stakes/${ONLY_STAKE}`)]
  : await db.collection("stakes").listDocuments();
let checked = 0,
  changed = 0;
for (const stake of stakes) {
  const activities = await stake.collection("activities").listDocuments();
  for (const activity of activities) {
    const result = await db.runTransaction(async (tx) => {
      const [snap, moments] = await Promise.all([
        tx.get(activity),
        tx.get(activity.collection("moments").where("status", "==", "published").count()),
      ]);
      if (!snap.exists) return null;
      const want = moments.data().count;
      const have = snap.data().publishedMoments ?? 0;
      if (have !== want && APPLY) tx.update(activity, { publishedMoments: want });
      return { have, want };
    });
    if (!result) continue;
    checked++;
    if (result.have === result.want) continue;
    changed++;
    console.log(`${activity.path}: ${result.have} -> ${result.want}`);
  }
}
console.log(`${APPLY ? "APPLY" : "DRY-RUN"} checked=${checked} changed=${changed}`);
