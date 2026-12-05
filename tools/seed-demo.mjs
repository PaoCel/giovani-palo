#!/usr/bin/env node
// Dati demo sintetici con i 4 ruoli (admin, dirigente di unità, partecipante,
// genitore). Dry-run di default. Mai su produzione: accetta solo emulatori
// demo-* o progetti *-staging / *-demo (guardie in tools/lib/target.mjs).
//
//   Emulatori (firebase.multistake-test.json, progetto demo-room-planner):
//     GCLOUD_PROJECT=demo-room-planner FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 \
//     FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 node tools/seed-demo.mjs --apply
//   Staging (ADC attive, DEMO_PASSWORD obbligatoria):
//     DEMO_PASSWORD=... DEMO_PARENT_EMAIL=tuo+genitore@... \
//       node tools/seed-demo.mjs --project giovani-palo-staging --apply
//
// Opzioni: --reset (cancella prima tutto il palo demo, Storage compreso),
// --today YYYY-MM-DD (le date sono relative: stessa data, stessi documenti),
// --keep-alerts (non toglie gli avvisi "Nuovo iscritto" generati dal trigger),
// --no-media (niente file nella galleria: con gli emulatori evita Storage).
// Variabili: DEMO_PASSWORD (min 12 caratteri, obbligatoria fuori dagli
// emulatori), DEMO_EMAIL_BASE (casella vera, es. nome@gmail.com: gli account
// diventano nome+admin, +dirigente, +ragazzo, +ragazzo12, +genitore),
// DEMO_PARENT_EMAIL (casella vera per le copie firmate; senza, l'alias
// +genitore), DEMO_APP_URL (per il link di firma stampato).
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

import { initAdmin, resolveTarget } from "./lib/target.mjs";
import {
  DEMO_STAKE_ID, GALA_ACTIVITY_ID, GALA_MOMENT_ID, demoAccounts, demoAliasEmail, resetDemo, seedDemo,
} from "./lib/demoData.mjs";

const require = createRequire(new URL("../functions/package.json", import.meta.url));

const { values } = parseArgs({
  options: {
    project: { type: "string" },
    apply: { type: "boolean", default: false },
    reset: { type: "boolean", default: false },
    today: { type: "string" },
    "keep-alerts": { type: "boolean", default: false },
    "no-media": { type: "boolean", default: false },
  },
});

// Momento playlist del galà in bozza, scritto dall'handler vero del server
// (stessa forma della callable playlistAdmin). Pubblicarlo crea la playlist
// sull'account Spotify collegato: quello lo fa l'admin dalla demo.
async function saveGalaPlaylistDraft({ adminUid, today }) {
  const { createPlaylistAdminHandler } = require("./lib/activityMoments.js");
  const { getFirestore } = require("firebase-admin/firestore");
  const db = getFirestore();
  const moment = db.doc(`stakes/${DEMO_STAKE_ID}/activities/${GALA_ACTIVITY_ID}/moments/${GALA_MOMENT_ID}`);
  if ((await moment.get()).exists) {
    console.log("Momento playlist del galà già presente: lasciato com'è.");
    return;
  }
  const activity = (await db.doc(`stakes/${DEMO_STAKE_ID}/activities/${GALA_ACTIVITY_ID}`).get()).data();
  const day = 24 * 60 * 60 * 1000;
  const base = new Date(`${today}T12:00:00.000Z`);
  const handler = createPlaylistAdminHandler({ db, spotify: {} });
  await handler({
    auth: { uid: adminUid, token: { firebase: { sign_in_provider: "password" } } },
    data: {
      stakeId: DEMO_STAKE_ID, activityId: GALA_ACTIVITY_ID, momentId: GALA_MOMENT_ID, requestId: randomUUID(),
      action: "save", expectedRevision: null,
      fields: {
        type: "playlist", title: "Playlist del galà", startsAt: activity.startDate, endsAt: activity.endDate, place: activity.location,
        description: "Proponi le canzoni per il ballo.", customWindow: true,
        opensAt: new Date(base.getTime() - day).toISOString(), closesAt: new Date(base.getTime() + 30 * day).toISOString(), maxPerPerson: 5,
      },
    },
  });
  console.log("Momento playlist del galà salvato in bozza: lo pubblica l'admin dopo «Collega Spotify».");
}

try {
  const target = resolveTarget({ kind: "seed", project: values.project, needsStorage: values.reset || !values["no-media"] });

  const password = process.env.DEMO_PASSWORD || (target.emulator ? "Demo-2026!" : "");
  if (values.apply && password.length < 12 && !target.emulator) {
    throw new Error("DEMO_PASSWORD obbligatoria (min 12 caratteri) fuori dagli emulatori.");
  }
  const emailBase = (process.env.DEMO_EMAIL_BASE || "").trim();
  const parentEmail = (process.env.DEMO_PARENT_EMAIL || "").trim() || demoAliasEmail(emailBase, "genitore");
  const accounts = demoAccounts("demo", emailBase);
  const appUrl = process.env.DEMO_APP_URL || (target.emulator ? "http://localhost:5173" : "https://demo.gugditalia.it");
  const today = values.today || new Date().toISOString().slice(0, 10);

  initAdmin(target);
  const { getFirestore } = require("firebase-admin/firestore");
  const { getAuth } = require("firebase-admin/auth");
  const { getStorage } = require("firebase-admin/storage");
  const ctx = { db: getFirestore(), auth: getAuth() };
  const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
  const media = values["no-media"]
    ? null
    : { bucket: getStorage().bucket(), baseUrl: storageHost ? `http://${storageHost}` : "https://firebasestorage.googleapis.com" };

  console.log(`Progetto: ${target.projectId}${target.emulator ? " (emulatore)" : ""} · palo ${DEMO_STAKE_ID}`);

  if (values.reset) {
    const resetResult = await resetDemo({ ...ctx, bucket: getStorage().bucket() }, { parentEmail, apply: values.apply });
    console.log(`${resetResult.applied ? "Reset eseguito" : "Reset (dry-run)"}:`, JSON.stringify(resetResult.plan, null, 2));
  }

  const result = await seedDemo(ctx, {
    today,
    parentEmail,
    appUrl,
    password,
    apply: values.apply,
    keepAlerts: values["keep-alerts"],
    media,
    emailBase,
  });
  if (result.applied) await saveGalaPlaylistDraft({ adminUid: accounts.admin.uid, today });
  console.log(JSON.stringify(result.summary, null, 2));
  if (!result.applied) {
    console.log("\nDry-run: nessuna scrittura. Aggiungi --apply.");
  } else {
    console.log(`\nSeed completato. Avvisi "Nuovo iscritto" tolti: ${result.clearedAlerts}. Moduli firmati con PDF: ${result.signedPdfs}.`);
    console.log("Login: " + Object.entries(accounts).map(([role, account]) => `${role}=${account.email}`).join(" · "));
    console.log(`Password: ${target.emulator && !process.env.DEMO_PASSWORD ? password : "(DEMO_PASSWORD)"}`);
    console.log(`Link di firma genitore (Matteo): ${result.magicLink}`);
    if (!parentEmail) console.log("DEMO_PARENT_EMAIL non impostata: le copie firmate vanno a un indirizzo .invalid (nessuna mail reale).");
  }
} catch (error) {
  // deleteFiles({ force }) rifiuta con un array di errori, senza `message`.
  const details = Array.isArray(error) ? error.map((item) => item?.message || String(item)).join("; ") : error?.message || String(error);
  console.error(`ERRORE: ${details}`);
  process.exit(1);
}
