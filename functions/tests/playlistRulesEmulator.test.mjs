// Client SDK against firestore.rules: every playlist path is closed.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHarness } from "./helpers/playlistHarness.mjs";

const require = createRequire(import.meta.url);
const h = createHarness("plrules");
const { db } = h;
let TEEN, ADMIN, a, m;
const clients = [];
async function sdk(actor) {
  const { initializeApp, deleteApp } = await import("firebase/app");
  const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = await import("firebase/auth");
  const fs = await import("firebase/firestore");
  const app = initializeApp({ apiKey: "demo", projectId: h.projectId, authDomain: "x" }, `rules-${actor.uid}-${Math.random()}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  const fdb = fs.getFirestore(app);
  fs.connectFirestoreEmulator(fdb, host, Number(port));
  await signInWithEmailAndPassword(auth, actor.email, "qa-only-password-12345");
  clients.push(() => deleteApp(app));
  return { fs, fdb };
}
before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico rules" });
  ADMIN = await h.actor("admin", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  h.fake.addTrack(1);
  await h.seedConnection();
  a = await h.activity();
  m = await h.playlistMoment(a, { maxPerPerson: null });
  const reg = await h.enroll(a, TEEN);
  await h.propose(TEEN, a, m, reg, h.tid(1));
  await h.participate(TEEN, a.id, { action: "reportSong", momentId: m.id, registrationId: reg, trackId: h.tid(1), requestId: h.requestId() });
  const mRef = a.moment(m.id);
  for (const [col, id] of [["syncLocks", "playlist"], ["managedUris", h.tid(1)], ["syncOps", "op1"], ["playlistState", "sync"]]) await mRef.collection(col).doc(id).set({ x: 1 });
  await db.doc(`stakes/${h.stakeId}/integrations/spotify/oauthStates/s1`).set({ uid: TEEN.uid });
});
after(async () => { for (const close of clients) await close().catch(() => {}); await h.close(); });

const PATHS = () => [
  ["songs", `songs/${h.tid(1)}`], ["entries", "entries"], ["syncLocks", "syncLocks/playlist"], ["managedUris", `managedUris/${h.tid(1)}`],
  ["syncOps", "syncOps/op1"], ["receipts", "receipts"], ["songReports", "songReports"], ["playlistState", "playlistState/sync"],
];
for (const who of ["teen", "admin"]) {
  test(`${who}: letture e scritture chiuse su tutti i percorsi playlist e sulle integrazioni`, async () => {
    const { fs, fdb } = await sdk(who === "teen" ? TEEN : ADMIN);
    const base = `stakes/${h.stakeId}/activities/${a.id}/moments/${m.id}`;
    for (const [name, sub] of PATHS()) {
      const isDoc = sub.split("/").length % 2 === 0;
      if (isDoc) {
        await assert.rejects(fs.getDoc(fs.doc(fdb, `${base}/${sub}`)), /permission/iu, `get ${name}`);
        await assert.rejects(fs.setDoc(fs.doc(fdb, `${base}/${sub}`), { x: 2 }), /permission/iu, `set ${name}`);
      }
      await assert.rejects(fs.getDocs(fs.collection(fdb, `${base}/${sub.split("/")[0]}`)), /permission/iu, `list ${name}`);
      await assert.rejects(fs.addDoc(fs.collection(fdb, `${base}/${sub.split("/")[0]}`), { x: 1 }), /permission/iu, `add ${name}`);
    }
    for (const path of [`stakes/${h.stakeId}/integrations/spotify`, `stakes/${h.stakeId}/integrations/spotify/oauthStates/s1`]) {
      await assert.rejects(fs.getDoc(fs.doc(fdb, path)), /permission/iu, path);
      await assert.rejects(fs.setDoc(fs.doc(fdb, path), { status: "connected" }), /permission/iu, path);
    }
    await assert.rejects(fs.getDocs(fs.collectionGroup(fdb, "songReports")), /permission/iu);
    await assert.rejects(fs.getDocs(fs.collectionGroup(fdb, "songs")), /permission/iu);
  });
}
test("il ragazzo non può cambiare il documento del momento (playlist.*) né creare entries", async () => {
  const { fs, fdb } = await sdk(TEEN);
  const mRef = fs.doc(fdb, `stakes/${h.stakeId}/activities/${a.id}/moments/${m.id}`);
  await assert.rejects(fs.updateDoc(mRef, { "playlist.desiredRevision": 1 }), /permission/iu);
  await assert.rejects(fs.setDoc(fs.doc(fdb, `${mRef.path}/entries/x`), { status: "active" }), /permission/iu);
});
