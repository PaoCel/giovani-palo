#!/usr/bin/env node
// Dati del collaudo della playlist Spotify, solo su emulatori demo-*.
// Scrive utenti, iscrizioni e integrazione con l'Admin SDK (fixture); il
// momento e le canzoni passano dalle callable vere (playlistAdmin e
// playlistParticipant) con un account vero dell'Auth emulator: così i dati
// hanno la forma esatta che produce il server e l'allineamento verso il finto
// Spotify parte dal trigger, come in produzione.
//
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8180 FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9199 \
//   GCLOUD_PROJECT=demo-room-planner node tools/qa-playlist/seed.mjs
//
// Variabili: FUNCTIONS_EMULATOR_HOST (127.0.0.1:5101), FAKE_SPOTIFY_URL
// (http://127.0.0.1:8790). Rilanciabile: rifà da zero l'attività "Gran galà".
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

import { initAdmin, resolveTarget } from "../lib/target.mjs";
import { buildMemberDocument, buildStakeDocument, buildUnitDocument, buildUserDocument, unitIdFor } from "../lib/stakes.mjs";
import { registrationDoc } from "../lib/demoData.mjs";
import {
  FAKE_REFRESH_TOKEN, FAKE_SPOTIFY_URL, QA_ACTIVITY, QA_FAKE_ACCOUNT, QA_MOMENT, QA_PASSWORD, QA_STAKE, QA_TOKEN_KEY,
} from "./qa-config.mjs";

const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const FUNCTIONS_HOST = process.env.FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5101";
const SPOTIFY = (process.env.FAKE_SPOTIFY_URL || FAKE_SPOTIFY_URL).replace(/\/+$/u, "");
const DAY = 24 * 60 * 60 * 1000;

const target = resolveTarget({ kind: "seed" });
if (!target.emulator) throw new Error("Il collaudo gira solo sugli emulatori.");
if (!/^127\.0\.0\.1:\d+$/u.test(FUNCTIONS_HOST)) throw new Error(`FUNCTIONS_EMULATOR_HOST non locale: ${FUNCTIONS_HOST}`);
if (!/^http:\/\/127\.0\.0\.1:\d+$/u.test(SPOTIFY)) throw new Error(`FAKE_SPOTIFY_URL non locale: ${SPOTIFY}`);
const projectId = target.projectId;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;

initAdmin(target);
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const { encryptToken } = require("./lib/spotifyClient.js");
const db = getFirestore();
const auth = getAuth();

// --- persone -----------------------------------------------------------------
const nowDate = new Date();
const now = nowDate.toISOString();
// Compleanno 90 giorni fa: l'età resta quella per tre mesi.
const birthFor = (years) => {
  const d = new Date(nowDate.getTime() - 90 * DAY);
  return `${d.getUTCFullYear() - years}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};
const STAKE = { id: QA_STAKE, name: "Palo Demo", slug: QA_STAKE };
const UNITS = [{ name: "Rione Aurora", type: "rione" }, { name: "Rione Brezza", type: "rione" }, { name: "Ramo Collina", type: "ramo" }].map((u) => ({ ...u, id: unitIdFor(QA_STAKE, u.name) }));
const login = (name) => `${name}@qa.example.invalid`;
const person = (key, firstName, lastName, role, gender, age, unit = 0) => ({
  key, uid: `qa-${key}`, email: login(key), firstName, lastName, role, gender, birthDate: birthFor(age), age, unit: UNITS[unit],
});
const ADMIN = person("admin", "Elena", "Marchetti", "admin", "dirigente", 44);
const R16 = person("ragazzo16", "Matteo", "Riva", "participant", "giovane_uomo", 16);
const R12 = person("ragazzo12", "Luca", "Serra", "participant", "giovane_uomo", 12);
const PARENT = person("genitore", "Laura", "Conti", "parent", "", 45);
const CHILDREN = [
  { id: "qa-child-sara", firstName: "Sara", lastName: "Conti", gender: "giovane_donna", age: 15 },
  { id: "qa-child-pietro", firstName: "Pietro", lastName: "Conti", gender: "giovane_uomo", age: 13 },
].map((c) => ({ ...c, birthDate: birthFor(c.age) }));
const OTHER_NAMES = [
  ["Giulia", "Fontana", "giovane_donna", 17], ["Andrea", "Greco", "giovane_uomo", 15], ["Chiara", "Costa", "giovane_donna", 16], ["Davide", "Bruno", "giovane_uomo", 17],
  ["Elisa", "Gallo", "giovane_donna", 14], ["Tommaso", "Ricci", "giovane_uomo", 16], ["Marta", "Colombo", "giovane_donna", 15], ["Simone", "Esposito", "giovane_uomo", 14],
];
const OTHERS = OTHER_NAMES.map(([f, l, g, age], i) => person(`giovane${String(i + 1).padStart(2, "0")}`, f, l, "participant", g, age, i % 3));
const LOGINS = [ADMIN, R16, R12, PARENT, ...OTHERS];
const REGISTRANTS = [R16, R12, ...OTHERS]; // registrazione propria `user_<uid>`

// --- chiamate -------------------------------------------------------------------
async function json(url, init) {
  const res = await fetch(url, init);
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 200) }; }
  return { status: res.status, body };
}
const tokens = new Map();
async function idToken(p) {
  if (tokens.has(p.uid)) return tokens.get(p.uid);
  const r = await json(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=qa`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: p.email, password: QA_PASSWORD, returnSecureToken: true }),
  });
  if (!r.body?.idToken) throw new Error(`Login ${p.email} fallito: ${JSON.stringify(r.body)}`);
  tokens.set(p.uid, r.body.idToken);
  return r.body.idToken;
}
async function call(fn, as, data) {
  const base = { stakeId: QA_STAKE, activityId: QA_ACTIVITY };
  for (let attempt = 0; ; attempt += 1) {
    const r = await json(`http://${FUNCTIONS_HOST}/${projectId}/europe-west1/${fn}`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await idToken(as)}` }, body: JSON.stringify({ data: { ...base, ...data } }),
    }).catch((error) => ({ status: 0, body: { error: { message: error.message } } }));
    if (r.body?.result !== undefined) return r.body.result;
    // Le functions si caricano al primo uso: riprova finché l'emulatore non risponde.
    if ((r.status === 0 || r.status === 404 || r.status === 503) && attempt < 40) { await new Promise((ok) => setTimeout(ok, 1500)); continue; }
    throw new Error(`${fn} ${data.action}: ${r.status} ${JSON.stringify(r.body?.error || r.body)}`);
  }
}
const admin = (data) => call("playlistAdmin", ADMIN, { requestId: randomUUID(), ...data });
const participate = (as, data) => call("playlistParticipant", as, { momentId: QA_MOMENT, requestId: randomUUID(), ...data });

// --- 1. finto Spotify -----------------------------------------------------------
const catalog = (await json(`${SPOTIFY}/__qa/catalog`)).body;
if (!Array.isArray(catalog)) throw new Error(`Finto Spotify non raggiungibile su ${SPOTIFY}: avvialo prima.`);
await json(`${SPOTIFY}/__qa/reset`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
const byTitle = (title) => {
  const t = catalog.find((c) => c.title === title);
  if (!t) throw new Error(`Canzone ${title} non nel catalogo.`);
  return t;
};

// --- 2. fixture (Admin SDK) --------------------------------------------------------
console.log(`Progetto ${projectId} · palo ${QA_STAKE} · attività ${QA_ACTIVITY}`);
const stakeRef = db.doc(`stakes/${QA_STAKE}`);
if (!(await stakeRef.get()).exists)
  await stakeRef.set({ ...buildStakeDocument({ ...STAKE, supportContact: "demo.supporto@example.invalid", now }), publicHomeTitle: "Attività giovanili · Demo" });
for (const unit of UNITS) await db.doc(`stakes/${QA_STAKE}/units/${unit.id}`).set(buildUnitDocument({ ...unit, now }));

for (const p of LOGINS) {
  const profile = { email: p.email, emailVerified: true, displayName: `${p.firstName} ${p.lastName}`, password: QA_PASSWORD };
  try { await auth.updateUser(p.uid, profile); } catch (error) {
    if (error.code !== "auth/user-not-found") throw error;
    await auth.createUser({ uid: p.uid, ...profile });
  }
  const user = buildUserDocument({ firstName: p.firstName, lastName: p.lastName, email: p.email, role: p.role, stake: STAKE, unit: p.unit, genderRoleCategory: p.gender, birthDate: p.birthDate, now });
  await db.doc(`users/${p.uid}`).set(user);
  await db.doc(`stakes/${QA_STAKE}/members/${p.uid}`).set(buildMemberDocument({ user, ref: "tools/qa-playlist", now }));
}
for (const c of CHILDREN)
  await db.doc(`users/${PARENT.uid}/children/${c.id}`).set({
    firstName: c.firstName, lastName: c.lastName, fullName: `${c.firstName} ${c.lastName}`, birthDate: c.birthDate, genderRoleCategory: c.gender,
    unitId: UNITS[0].id, unitName: UNITS[0].name, stakeId: QA_STAKE, createdAt: now, updatedAt: now,
  });

// Attività da zero (momenti, canzoni, iscrizioni comprese).
const activityRef = db.doc(`stakes/${QA_STAKE}/activities/${QA_ACTIVITY}`);
await db.recursiveDelete(activityRef);
await activityRef.set({
  title: "Gran galà", description: "Serata di gala del palo. Dati sintetici di collaudo.", audience: "congiunta", isPublic: true, isVisible: true,
  status: "registrations_open", requiresAccount: true, requiresParentAuthorization: false, requiresEmergencyContacts: false, requiresMedicalNotes: false,
  location: "Sala del palo (finta)", program: "Cena, musica e ballo.", year: 2027, activityType: "standard", overnight: false,
  startDate: "2027-01-16T19:00:00", endDate: "2027-01-16T23:30:00", registrationOpen: new Date(nowDate.getTime() - 10 * DAY).toISOString(),
  registrationClose: "2027-01-10T22:00:00", createdBy: ADMIN.uid, createdAt: now, updatedAt: now,
  publishedMoments: 1, // momento playlist pubblicato qui sotto (momentsAdmin lo conta da sé)
});
await activityRef.collection("config").doc("form").set({ allowGuestRegistration: false, requireLoginForEdit: true, enabledStandardFields: ["birthDate", "genderRoleCategory"], customFields: [] });
const regBase = (p, extra) => registrationDoc({ firstName: p.firstName, lastName: p.lastName, genderRoleCategory: p.gender, birthDate: p.birthDate, unit: p.unit || UNITS[0], status: "confirmed", mode: "account", createdAt: now, ...extra });
const regIdOf = new Map();
for (const p of REGISTRANTS) {
  await activityRef.collection("registrations").doc(`user_${p.uid}`).set(regBase(p, { userId: p.uid }));
  regIdOf.set(p.key, `user_${p.uid}`);
}
for (const c of CHILDREN) {
  const id = `child_${PARENT.uid}_${c.id}`;
  await activityRef.collection("registrations").doc(id).set(regBase({ ...c, unit: UNITS[0] }, { parentUid: PARENT.uid, childId: c.id, userId: null }));
  regIdOf.set(c.id, id);
}

// Integrazione Spotify collegata all'account finto, con la stessa cifratura del server.
await db.doc(`stakes/${QA_STAKE}/integrations/spotify`).set({
  status: "connected", epoch: 1, accountId: QA_FAKE_ACCOUNT.id, accountName: QA_FAKE_ACCOUNT.displayName,
  scopes: ["playlist-modify-private", "playlist-modify-public", "playlist-read-private"], authorizedAt: Timestamp.fromDate(nowDate),
  refreshTokenEnc: encryptToken(FAKE_REFRESH_TOKEN, QA_TOKEN_KEY, QA_STAKE), connectedBy: ADMIN.uid, candidate: null, updatedAt: Timestamp.fromDate(nowDate),
});

// --- 3. momento (callable) ----------------------------------------------------------
const saved = await admin({
  action: "save", momentId: QA_MOMENT, expectedRevision: null,
  fields: {
    type: "playlist", title: "Playlist del galà", startsAt: "2027-01-16T19:30:00+01:00", endsAt: "2027-01-16T23:30:00+01:00", place: "Sala del palo (finta)",
    description: "Proponi le canzoni per il ballo.", customWindow: true, opensAt: new Date(nowDate.getTime() - DAY).toISOString(),
    closesAt: new Date(nowDate.getTime() + 10 * DAY).toISOString(), maxPerPerson: 5,
  },
});
await admin({ action: "publish", momentId: QA_MOMENT, expectedRevision: saved.moment.revision });
console.log("Momento pubblicato, playlist creata sul finto Spotify.");

// --- 4. canzoni e sostenitori (callable dei partecipanti) -------------------------------
// Chi sostiene cosa: [titolo, [chiavi dei sostenitori]]. Massimo 5 a testa; ragazzo16 ne ha 3
// e Sara 2, così il tetto si prova aggiungendone altre.
const SARA = CHILDREN[0], PIETRO = CHILDREN[1];
const actor = (key) => (key === SARA.id || key === PIETRO.id ? PARENT : [R16, R12, ...OTHERS].find((p) => p.key === key));
const IN_PLAYLIST = [
  ["Cieli di Carta", ["ragazzo16", "giovane01", "giovane02", "giovane03", SARA.id]],
  ["Ballo sulla Terrazza", ["giovane01", "giovane04", "giovane05"]],
  ["Estate Infinita", ["ragazzo16", "giovane06", "giovane07"]],
  ["Tarantella Spaziale", ["giovane02", "giovane08"]],
  ["Notte di Zucchero", ["giovane03", "giovane05", SARA.id]],
  ["Valzer in Orbita", ["giovane04"]],
  ["Corri Ancora", ["ragazzo16", "giovane06", "giovane08"]],
  ["Volano i Rondoni", ["giovane07", "giovane01"]],
  ["Sale sulla Pelle", ["giovane02"]],
  ["Rotta a Sud", ["giovane05", "giovane03"]],
  ["Festa in Paese", ["giovane04", "giovane06"]],
  ["Domenica in Bicicletta", ["giovane08"]],
];
const used = new Map();
const propose = async (title, who) => {
  const t = byTitle(title);
  const regKey = who;
  const regId = regIdOf.get(regKey);
  const r = await participate(actor(who), { action: "proposeSong", registrationId: regId, trackId: t.id });
  used.set(regKey, (used.get(regKey) || 0) + 1);
  return r;
};
for (const [title, supporters] of IN_PLAYLIST) for (const who of supporters) await propose(title, who);
// Da moderare: due esplicite in attesa, una rifiutata, una tolta.
await propose("Fragole e Temporali", "giovane02");
await propose("Diavolo Gentile", "giovane04");
await propose("Diavolo Gentile", "giovane06");
await propose("Vertigine", "giovane07");
await propose("Pioggia sui Tetti", "giovane08");
const songState = async (title) => (await activityRef.collection("moments").doc(QA_MOMENT).collection("songs").doc(byTitle(title).id).get()).data();
for (const [action, title] of [["reject", "Vertigine"], ["remove", "Pioggia sui Tetti"]]) {
  const song = await songState(title);
  await admin({ action, momentId: QA_MOMENT, trackId: byTitle(title).id, expectedRevision: song.revision });
}
// Scritte a mano (chi ha meno di 14 anni non cerca): Luca e Pietro.
await participate(R12, { action: "requestSong", registrationId: regIdOf.get("ragazzo12"), title: "Cieli di Carta", artist: "Velania" });
await participate(PARENT, { action: "requestSong", registrationId: regIdOf.get(PIETRO.id), title: "Baccala party", artist: "DJ Peschereccio" });
// Una segnalazione.
await participate(R16, { action: "reportSong", registrationId: regIdOf.get("ragazzo16"), trackId: byTitle("Estate Infinita").id });

// --- 5. attesa dell'allineamento verso il finto Spotify ------------------------------------
let remote = [];
for (let i = 0; i < 40; i += 1) {
  const state = (await json(`${SPOTIFY}/__qa/state`)).body;
  // La playlist creata dall'app ha il marcatore gugd: nella descrizione.
  remote = state.playlists.find((p) => String(p.description || "").includes("gugd:"))?.items || [];
  if (remote.length === IN_PLAYLIST.length) break;
  await new Promise((ok) => setTimeout(ok, 1500));
}
console.log(`Playlist sul finto Spotify: ${remote.length}/${IN_PLAYLIST.length} brani${remote.length === IN_PLAYLIST.length ? "" : " (l'allineamento è ancora in corso o non è partito)"}.`);

// --- 6. playlist che l'account ha già ----------------------------------------------------
// Pubblica, già piena, mai creata dall'app: si collega dall'editor con "Una che
// hai già". Una sua canzone è anche in quella del sito (prova "È già in playlist.").
const existing = (await json(`${SPOTIFY}/__qa/seedPlaylist`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: "Galà Giovani Palo Demo 2027", owner: QA_FAKE_ACCOUNT.id, titles: ["Il Treno delle Sette", "Mille Stelle Storte", "Cieli di Carta", "Onde di Velluto"] }),
})).body;
if (!existing?.link) throw new Error(`Playlist esistente non creata: ${JSON.stringify(existing)}`);
console.log(`Playlist esistente di ${QA_FAKE_ACCOUNT.displayName}: ${existing.link}`);
console.log(`  aggiungi un brano come un collaboratore: curl -X POST ${SPOTIFY}/__qa/externalAdd -H 'content-type: application/json' -d '{"playlistId":"${existing.id}","title":"Vendemmia"}'`);
console.log("Seed completato. Login (password in tools/qa-playlist/README.md):");
for (const p of LOGINS) console.log(`  ${p.key.padEnd(10)} ${p.email}`);
process.exit(remote.length === IN_PLAYLIST.length ? 0 : 2);
