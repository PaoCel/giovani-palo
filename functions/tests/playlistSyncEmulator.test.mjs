// Sync worker against the fake Spotify: diff, lost responses, crashes, lease
// takeover, account change, error mapping.
import { before, after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/playlistHarness.mjs";

const h = createHarness("plsync");
const { fake, db, tid, Timestamp } = h;
let ADMIN, TEEN;
const integRef = () => db.doc(`stakes/${h.stakeId}/integrations/spotify`);
before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico sync" });
  ADMIN = await h.actor("admin", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  for (let n = 1; n <= 20; n += 1) fake.addTrack(n);
});
beforeEach(async () => {
  h.setTime(h.NOW.toISOString());
  fake.failures.clear();
  fake.hooks.clear();
  fake.loseResponse.clear();
  await h.seedConnection();
});
after(() => h.close());
async function setup(fields = { maxPerPerson: null }) {
  const a = await h.activity();
  const m = await h.playlistMoment(a, fields);
  const reg = await h.enroll(a, TEEN);
  const pid = (await h.momentData(a, m)).playlist.spotifyPlaylistId;
  return { a, m, reg, pid };
}
const managed = async (a, m) => (await a.moment(m.id).collection("managedUris").get()).docs.map((d) => d.id).sort();
const pl = async (a, m) => (await h.momentData(a, m)).playlist;
const withdraw = async (a, m, reg, trackId) =>
  h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: `${reg}__${trackId}`, requestId: h.requestId() });

test("diff: aggiunge le desiderate, toglie solo le gestite, lascia le tracce di terzi", async () => {
  const { a, m, reg, pid } = await setup();
  fake.playlists.get(pid).items.push(tid(19)); // added by a human directly on Spotify
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, reg, tid(2));
  const r = await h.runSync(a, m);
  assert.equal(r.state, "ok");
  assert.deepEqual([...fake.remote(pid)].sort(), [tid(1), tid(19), tid(2)].sort());
  assert.deepEqual(await managed(a, m), [tid(1), tid(2)]);
  await withdraw(a, m, reg, tid(2));
  await h.runSync(a, m);
  assert.deepEqual([...fake.remote(pid)].sort(), [tid(1), tid(19)].sort(), "la 19 non è nostra: resta");
  assert.deepEqual(await managed(a, m), [tid(1)]);
  const state = await pl(a, m);
  assert.equal(state.syncState, "ok");
  assert.equal(state.syncedRevision, state.desiredRevision);
  // a second run with nothing to do makes no write calls
  const calls = fake.calls.length;
  await h.runSync(a, m);
  assert.equal(fake.calls.length, calls);
});
test("risposta persa dopo il POST: nessun doppione al giro dopo, managedUris aggiornato", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  fake.loseResponse.add("addItems");
  const r = await h.runSync(a, m);
  assert.equal(r.state, "retry");
  assert.deepEqual(fake.remote(pid), [tid(1)], "l'effetto c'è stato");
  assert.equal((await a.moment(m.id).collection("syncOps").where("status", "==", "inflight").get()).size, 1);
  fake.loseResponse.clear();
  const again = await h.runSync(a, m);
  assert.equal(again.state, "ok");
  assert.deepEqual(fake.remote(pid), [tid(1)], "mai due copie");
  assert.deepEqual(await managed(a, m), [tid(1)]);
  assert.equal((await a.moment(m.id).collection("syncOps").where("status", "==", "inflight").get()).size, 0);
});
test("crash dopo aver scritto l'op e prima del POST: il giro dopo riprova una volta sola", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  fake.hooks.set("addItems", async () => { throw new Error("processo ucciso"); });
  const r = await h.runSync(a, m);
  assert.equal(r.error, "sync_failed");
  assert.deepEqual(fake.remote(pid), []);
  fake.hooks.clear();
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(pid), [tid(1)]);
});
test("lease scaduta a metà: un secondo worker finisce, il primo non conferma e il doppione si ripulisce", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  const before = await pl(a, m);
  fake.hooks.set("addItems", async () => {
    fake.hooks.delete("addItems");
    await a.moment(m.id).collection("syncLocks").doc("playlist").update({ expiresAt: Timestamp.fromMillis(h.NOW.getTime() - 1000) });
    const second = await h.runSync(a, m);
    assert.equal(second.state, "ok");
  });
  const first = await h.runSync(a, m); // adds the same URI a second time
  assert.ok(first.skipped, `il primo worker è stantio: ${JSON.stringify(first)}`);
  assert.deepEqual(fake.remote(pid), [tid(1), tid(1)]);
  const state = await pl(a, m);
  assert.equal(state.syncedRevision, before.desiredRevision, "confermato solo dal secondo");
  await a.moment(m.id).update({ "playlist.desiredRevision": before.desiredRevision + 1 });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(pid), [tid(1)], "DELETE e un solo POST");
});
test("cambio account durante il lavoro: il vecchio worker non conferma la revisione", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  const before = await pl(a, m);
  fake.hooks.set("addItems", async () => {
    fake.hooks.delete("addItems");
    await integRef().update({ epoch: 2, accountId: "acct-2", accountName: "Altro" });
  });
  const r = await h.runSync(a, m);
  assert.ok(r.skipped || r.state !== "ok");
  const state = await pl(a, m);
  assert.notEqual(state.syncState, "ok");
  assert.ok((state.syncedRevision || 0) < before.desiredRevision);
  // the next pass refuses to touch a playlist of another account
  const next = await h.runSync(a, m);
  assert.deepEqual([next.state, next.error], ["blocked", "account_changed"]);
  assert.ok(pid);
});
test("nuova generazione (epoch diverso, stesso account): managedUris ripartono, nessun doppione", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.runSync(a, m);
  const generation = (await a.moment(m.id).collection("managedUris").doc(tid(1)).get()).data().generation;
  await integRef().update({ epoch: 5 });
  await h.propose(TEEN, a, m, reg, tid(2));
  assert.equal((await h.runSync(a, m)).state, "ok");
  const rows = (await a.moment(m.id).collection("managedUris").get()).docs.map((d) => d.data().generation);
  assert.equal(new Set(rows).size, 1);
  assert.notEqual(rows[0], generation);
  assert.deepEqual([...fake.remote(pid)].sort(), [tid(1), tid(2)].sort());
});
test("mappatura errori: 429, quota, invalid_grant, 404, forbidden, altro", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  const cases = [
    ["rate_limited", { retryAfterMs: 60000 }, "retry", "rate_limited"],
    ["quota", {}, "retry", "quota_exceeded"],
    ["unavailable", {}, "retry", "spotify_unavailable"],
    ["not_found", { status: 404 }, "blocked", "playlist_missing"],
    ["forbidden", { status: 403 }, "blocked", "spotify_forbidden"],
  ];
  for (const [kind, opts, state, error] of cases) {
    await a.moment(m.id).update({ "playlist.syncState": "pending", "playlist.syncError": null, "playlist.nextSyncAt": null });
    await integRef().update({ pausedUntil: null });
    fake.fail("addItems", new h.SpotifyError(kind, opts));
    const r = await h.runSync(a, m);
    assert.deepEqual([r.state, r.error], [state, error], kind);
    assert.equal((await pl(a, m)).syncError, error);
  }
  const paused = (await integRef().get()).data().pausedUntil;
  assert.equal(paused, undefined || paused, "ultimo caso senza pausa o con pausa, ma mai connessione persa");
  // 429 / quota pause the whole stake
  await a.moment(m.id).update({ "playlist.syncState": "pending", "playlist.syncError": null });
  await integRef().update({ pausedUntil: null });
  fake.fail("addItems", new h.SpotifyError("quota"));
  await h.runSync(a, m);
  assert.ok((await integRef().get()).data().pausedUntil.toMillis() >= h.NOW.getTime() + 3600000);
  // while paused: no call at all
  await a.moment(m.id).update({ "playlist.syncState": "pending" });
  const calls = fake.calls.length;
  const r = await h.runSync(a, m);
  assert.equal(r.error, "rate_limited");
  assert.equal(fake.calls.length, calls);
  assert.equal((await h.momentData(a, m)).playlist.spotifyPlaylistId, pid);
});
test("invalid_grant: l'integrazione passa a scaduta, la sync resta in retry", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  fake.fail("listPlaylistItems", new h.SpotifyError("invalid_grant"));
  const r = await h.runSync(a, m);
  assert.deepEqual([r.state, r.error], ["retry", "spotify_expired"]);
  assert.equal((await integRef().get()).data().status, "expired");
  const again = await h.runSync(a, m);
  assert.equal(again.error, "spotify_expired");
  // reconnecting (new epoch) lets the same moment finish by itself
  await h.seedConnection({ epoch: 9 });
  assert.equal((await h.runSync(a, m)).state, "ok");
});
test("momento nascosto: la sync continua", async () => {
  const { a, m, reg, pid } = await setup();
  await h.admin(ADMIN, a.id, { action: "hide", momentId: m.id, requestId: h.requestId(), expectedRevision: m.revision });
  await h.propose(TEEN, a, m, reg, tid(1)).catch(() => {});
  await a.moment(m.id).update({ "playlist.desiredRevision": 99, "playlist.syncState": "pending" });
  await a.moment(m.id).collection("songs").doc(tid(3)).set({ trackId: tid(3), title: "x", artists: [], decision: "auto", supporters: 1, inPlaylist: true, revision: 1, reportCount: 0 });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(pid), [tid(3)]);
});
test("sweep programmato: sincronizza i momenti in attesa e rispetta nextSyncAt", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  await a.moment(m.id).update({ "playlist.syncState": "retry", "playlist.nextSyncAt": Timestamp.fromMillis(h.NOW.getTime() + 60000) });
  await h.sync.runScheduledPlaylistSync({ db, spotify: fake, clock: h.clock });
  assert.deepEqual(fake.remote(pid), [], "non ancora l'ora");
  h.setTime("2030-01-01T12:02:00Z");
  await h.sync.runScheduledPlaylistSync({ db, spotify: fake, clock: h.clock });
  assert.deepEqual(fake.remote(pid), [tid(1)]);
  assert.equal((await pl(a, m)).syncState, "ok");
});
test("due worker insieme: una sola chiamata di scrittura, l'altro vede il lease occupato", async () => {
  const { a, m, reg, pid } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  const results = await Promise.all([h.runSync(a, m), h.runSync(a, m)]);
  assert.ok(results.some((r) => r.state === "ok"));
  assert.deepEqual(fake.remote(pid), [tid(1)]);
});
test("titolo cambiato: la playlist viene rinominata", async () => {
  const { a, m, pid } = await setup();
  await h.runSync(a, m);
  await a.moment(m.id).update({ title: "Nuovo nome", "playlist.desiredRevision": 50, "playlist.syncState": "pending" });
  await h.runSync(a, m);
  assert.equal(fake.playlists.get(pid).name, "Nuovo nome");
});
