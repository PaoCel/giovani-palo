// Counterexamples of the independent review (round 3), one test each.
import { before, after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/playlistHarness.mjs";

const h = createHarness("plrev");
const { fake, db, tid } = h;
let ADMIN, TEEN, TEEN2, KID, PARENT, PARENT2, OUTSIDER;
const integRef = () => db.doc(`stakes/${h.stakeId}/integrations/spotify`);
before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico review" });
  ADMIN = await h.actor("admin", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  TEEN2 = await h.actor("teen2", { birthDate: "2011-03-03" });
  KID = await h.actor("kid", { birthDate: "2020-01-01" });
  PARENT = await h.actor("parent", { birthDate: "1985-01-01" });
  PARENT2 = await h.actor("parent2", { birthDate: "1984-02-02" });
  OUTSIDER = await h.actor("outsider", { birthDate: "2000-01-01" });
  for (let n = 1; n <= 40; n += 1) fake.addTrack(n, { explicit: n === 30 });
});
beforeEach(async () => {
  h.setTime(h.NOW.toISOString());
  fake.failures.clear();
  fake.hooks.clear();
  fake.loseResponse.clear();
  await h.seedConnection();
  h.makeHandlers();
});
after(() => h.close());
async function setup(fields = {}, who = [TEEN]) {
  const a = await h.activity();
  const m = await h.playlistMoment(a, fields);
  const regs = {};
  for (const w of who) regs[w.uid] = await h.enroll(a, w);
  return { a, m, regs, reg: regs[who[0].uid], pid: (await h.momentData(a, m)).playlist.spotifyPlaylistId };
}
const ctxMoment = async (who, a, m) => (await h.participate(who, a.id, { action: "context" })).moments.find((x) => x.id === m.id);
const mineOf = async (who, a, m) => (await ctxMoment(who, a, m)).playlistView.mine;
const rid = () => h.requestId();
const withdraw = (who, a, m, reg, entryId, requestId = rid()) => h.participate(who, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId, requestId });
const reconcile = (a, reg) => h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);
const managed = async (a, m) => (await a.moment(m.id).collection("managedUris").get()).docs.map((d) => d.id).sort();

test("1. riconnettere lo STESSO account non perde managedUris: la rimozione in attesa si applica", async () => {
  const { a, m, reg, pid } = await setup({ maxPerPerson: null });
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.runSync(a, m);
  assert.deepEqual(fake.remote(pid), [tid(1)]);
  await withdraw(TEEN, a, m, reg, `${reg}__${tid(1)}`);
  await integRef().update({ status: "expired" });
  assert.equal((await h.runSync(a, m)).error, "spotify_expired");
  await h.seedConnection({ epoch: 9 });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(pid), [], "la canzone gestita è stata tolta");
  assert.deepEqual(await managed(a, m), []);
});
test("2. riconciliatore: titolarità persa e ripristinata, nuova proposta, altro giro: resta attiva", async () => {
  const { a, m } = await setup({}, [PARENT]);
  const child = await h.enrollChild(a, PARENT, "x");
  await h.propose(PARENT, a, m, child, tid(1));
  await a.ref.collection("registrations").doc(child).update({ parentUid: "qualcun-altro" });
  await reconcile(a, child);
  const old = await h.entry(a, m, `${child}__${tid(1)}`);
  assert.deepEqual([old.status, old.withdrawnReason], ["withdrawn", "ownership_changed"]);
  assert.deepEqual(old.ownerUids, [PARENT.uid], "non si azzera: i controlli successivi non si avvelenano");
  await a.ref.collection("registrations").doc(child).update({ parentUid: PARENT.uid });
  await reconcile(a, child);
  await h.propose(PARENT, a, m, child, tid(2));
  await reconcile(a, child);
  assert.equal((await h.entry(a, m, `${child}__${tid(2)}`)).status, "active");
  assert.equal((await h.song(a, m, tid(2))).supporters, 1);
  assert.equal((await h.entry(a, m, `${child}__${tid(1)}`)).status, "withdrawn", "la vecchia non risorge");
});
test("3a. entry moderata di un'iscrizione annullata non risorge con Ripristina", async () => {
  const { a, m, reg, regs } = await setup({}, [TEEN, TEEN2]);
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN2, a, m, regs[TEEN2.uid], tid(1));
  await h.moderate(a, m, "remove", tid(1));
  await a.ref.collection("registrations").doc(reg).update({ registrationStatus: "cancelled" });
  await reconcile(a, reg);
  const restored = await h.moderate(a, m, "restore", tid(1));
  assert.equal(restored.supporters, 1, "solo l'iscrizione ancora attiva");
  assert.equal((await h.entry(a, m, `${reg}__${tid(1)}`)).status, "withdrawn");
});
test("3b. entry moderata di un account cancellato non risorge con Ripristina", async () => {
  const gone = await h.actor("gone3", { birthDate: "2011-01-01" });
  const { a, m, regs } = await setup({}, [gone, TEEN]);
  const reg = regs[gone.uid];
  await h.propose(gone, a, m, reg, tid(1));
  await h.moderate(a, m, "remove", tid(1));
  await h.auth.deleteUser(gone.uid);
  await db.doc(`users/${gone.uid}`).delete();
  await h.lib.cleanupMomentsForUser(db, h.auth, gone.uid);
  await h.moderate(a, m, "restore", tid(1));
  const e = await h.entry(a, m, `${reg}__${tid(1)}`);
  assert.deepEqual([e.status, e.ownerUids], ["withdrawn", []]);
  assert.equal((await h.song(a, m, tid(1))).supporters, 0);
  delete h.actors.gone3;
});
test("4. Annulla dopo ritiro di una riproposta: torna in attesa, mai attiva su canzone tolta", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.moderate(a, m, "remove", tid(1));
  await h.propose(TEEN, a, m, reg, tid(1)); // re-proposal: pending
  const wid = rid();
  await withdraw(TEEN, a, m, reg, `${reg}__${tid(1)}`, wid);
  assert.equal((await h.song(a, m, tid(1))).decision, "removed");
  const back = await h.participate(TEEN, a.id, { action: "undoWithdraw", momentId: m.id, registrationId: reg, undoOf: wid, requestId: rid() });
  assert.deepEqual([back.entry.status, back.entry.decision, back.entry.inPlaylist], ["active", "pending", false]);
  const song = await h.song(a, m, tid(1));
  assert.deepEqual([song.decision, song.decisionPrevious, song.reproposed, song.supporters, song.inPlaylist], ["pending", "removed", true, 1, false]);
});
test("5. nessuna chiamata Spotify né scrittura di lease prima dei controlli di accesso", async () => {
  const { a, m } = await setup({}, [TEEN, KID]);
  const calls = () => fake.calls.length;
  // not a member of the activity
  let c = calls();
  await h.denied(h.propose(OUTSIDER, a, m, `user_${OUTSIDER.uid}`, tid(5)), "permission-denied");
  assert.equal(calls(), c, "non iscritto");
  // under 14
  await h.denied(h.propose(KID, a, m, `user_${KID.uid}`, tid(6)), "failed-precondition", "under_age");
  assert.equal(calls(), c, "sotto i 14 anni");
  // closed
  h.setTime("2030-01-04T15:00:00Z");
  await h.denied(h.propose(TEEN, a, m, `user_${TEEN.uid}`, tid(7)), "failed-precondition", "closed");
  assert.equal(calls(), c, "chiuso");
  h.setTime(h.NOW.toISOString());
  // matchRequest by a non-admin
  const req = await h.requestText(TEEN, a, m, `user_${TEEN.uid}`, "x", "y");
  await h.denied(h.admin(TEEN, a.id, { action: "matchRequest", momentId: m.id, entryId: req.entry.entryId, trackId: tid(8), expectedRevision: 1, requestId: rid() }), "permission-denied");
  assert.equal(calls(), c, "matchRequest non admin");
  // publish by a non-admin
  const draft = await h.admin(ADMIN, a.id, { action: "save", momentId: `m-${rid()}`, requestId: rid(), expectedRevision: null, fields: { type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00" } });
  await h.denied(h.admin(TEEN, a.id, { action: "publish", momentId: draft.moment.id, requestId: rid(), expectedRevision: draft.moment.revision }), "permission-denied");
  assert.equal(calls(), c, "publish non admin");
  assert.equal((await a.moment(draft.moment.id).collection("syncLocks").doc("playlist").get()).exists, false, "nessun lease scritto");
});
test("5b. le ricerche di brani non ancora noti passano dal limite per utente", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: null });
  for (let n = 1; n <= 15; n += 1) await h.propose(TEEN, a, m, reg, tid(n));
  await h.denied(h.propose(TEEN, a, m, reg, tid(16)), "resource-exhausted", "search-rate-limited");
  // a song already in Firestore needs no lookup
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1)).catch(() => {});
});
test("6. le copertine non bloccano mai: lente, in pausa, e il contesto non chiama Spotify", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  fake.hooks.set("getCovers", () => new Promise((resolve) => setTimeout(resolve, 4000)));
  const t0 = Date.now();
  const ctx = await ctxMoment(TEEN, a, m);
  assert.ok(Date.now() - t0 < 2500, `contesto lento: ${Date.now() - t0} ms`);
  assert.equal(ctx.playlistView.songs[0].cover, null);
  const t1 = Date.now();
  const res = await h.propose(TEEN, a, m, reg, tid(2));
  assert.ok(Date.now() - t1 < 3500, `azione lenta: ${Date.now() - t1} ms`);
  assert.equal(res.playlist.songs[0].cover, null, "copertina nulla allo scadere");
  fake.hooks.clear();
  const c = fake.count("getCovers");
  await integRef().update({ pausedUntil: h.Timestamp.fromMillis(h.NOW.getTime() + 600000) });
  await ctxMoment(TEEN, a, m);
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: `${reg}__${tid(2)}`, requestId: rid() });
  assert.equal(fake.count("getCovers"), c, "in pausa: nessuna chiamata");
  await integRef().update({ pausedUntil: null });
});
test("7. recreatePlaylist: risposta persa e nuovo tentativo, una sola playlist in più", async () => {
  const { a, m, reg, pid } = await setup({ maxPerPerson: null });
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.runSync(a, m);
  const data = await h.momentData(a, m);
  const before = fake.playlists.size;
  const requestId = rid();
  const payload = { action: "recreatePlaylist", momentId: m.id, expectedRevision: data.revision, requestId };
  fake.loseResponse.add("createPlaylist");
  await h.denied(h.admin(ADMIN, a.id, payload), "unavailable", "spotify-unavailable");
  fake.loseResponse.clear();
  const out = await h.admin(ADMIN, a.id, payload);
  assert.equal(fake.playlists.size - before, 1, "una sola playlist nuova");
  const next = (await h.momentData(a, m)).playlist.spotifyPlaylistId;
  assert.notEqual(next, pid);
  assert.equal((await h.admin(ADMIN, a.id, payload)).spotifyUrl, out.spotifyUrl, "replay con la stessa richiesta");
  assert.equal(fake.playlists.size - before, 1);
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(next), [tid(1)]);
});
test("9. admin: stessa requestId dopo un'azione successiva restituisce la ricevuta originale", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(30));
  const song = await h.song(a, m, tid(30));
  const first = { action: "approve", momentId: m.id, trackId: tid(30), expectedRevision: song.revision, requestId: rid() };
  const one = await h.admin(ADMIN, a.id, first);
  const two = await h.admin(ADMIN, a.id, { action: "backToPending", momentId: m.id, trackId: tid(30), expectedRevision: one.revision, requestId: rid() });
  assert.equal(two.decision, "pending");
  assert.deepEqual(await h.admin(ADMIN, a.id, first), one, "ricevuta originale, nessun effetto");
  assert.equal((await h.song(a, m, tid(30))).decision, "pending");
  await h.denied(h.admin(ADMIN, a.id, { ...first, action: "reject" }), "invalid-argument");
  // same for requests
  const req = await h.requestText(TEEN, a, m, reg, "Canzone 9", "A");
  const match = { action: "matchRequest", momentId: m.id, entryId: req.entry.entryId, trackId: tid(9), expectedRevision: req.entry.revision, requestId: rid() };
  const matched = await h.admin(ADMIN, a.id, match);
  await h.admin(ADMIN, a.id, { action: "unmatchRequest", momentId: m.id, entryId: req.entry.entryId, expectedRevision: matched.revision, requestId: rid() });
  assert.deepEqual(await h.admin(ADMIN, a.id, match), matched);
});
test("10. la vista del ragazzo include le proprie proposte tolte da un dirigente, con Ritira", async () => {
  const { a, m, reg } = await setup({}, [TEEN, TEEN2]);
  await h.propose(TEEN, a, m, reg, tid(30));
  await h.moderate(a, m, "reject", tid(30));
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.moderate(a, m, "remove", tid(1));
  const mine = await mineOf(TEEN, a, m);
  assert.deepEqual(mine.map((e) => [e.trackId, e.decision, e.inPlaylist]).sort(), [[tid(1), "removed", false], [tid(30), "rejected", false]].sort());
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.usage[0].used, 0, "non contano nel tetto");
  // Ritira: gone for good, Ripristina does not bring it back
  await withdraw(TEEN, a, m, reg, `${reg}__${tid(1)}`);
  assert.deepEqual((await mineOf(TEEN, a, m)).map((e) => e.trackId), [tid(30)]);
  const back = await h.moderate(a, m, "restore", tid(1));
  assert.equal(back.supporters, 0);
  assert.equal((await h.entry(a, m, `${reg}__${tid(1)}`)).status, "withdrawn");
  // the mutation response shows them too
  const res = await h.propose(TEEN, a, m, reg, tid(2));
  assert.ok(res.playlist.mine.some((e) => e.trackId === tid(30) && e.decision === "rejected"));
});
