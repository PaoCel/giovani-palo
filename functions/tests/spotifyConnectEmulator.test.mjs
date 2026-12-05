// spotifyConnect callable: OAuth state, account switch, expiry, disconnect.
import { before, after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/playlistHarness.mjs";

const h = createHarness("plconn");
const { fake, db, tid, Timestamp } = h;
let ADMIN, ADMIN2, TEEN;
const ref = () => db.doc(`stakes/${h.stakeId}/integrations/spotify`);
before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico connect" });
  ADMIN = await h.actor("admin", { role: "admin" });
  ADMIN2 = await h.actor("admin2", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  for (let n = 1; n <= 3; n += 1) fake.addTrack(n);
});
beforeEach(async () => {
  h.setTime(h.NOW.toISOString());
  fake.failures.clear();
  fake.account = { id: "acct-1", displayName: "Account uno" };
  fake.scopes = ["playlist-modify-private", "playlist-modify-public", "playlist-read-private"];
  fake.refreshToken = "RT-secret-1";
  await ref().delete();
});
after(() => h.close());
const start = async (actor = ADMIN) => (await h.connect(actor, { action: "start" })).state;
const finish = (state, actor = ADMIN, code = "code-1") => h.connect(actor, { action: "finish", code, state });

test("solo gli admin del palo: start, status e disconnect negati a un ragazzo", async () => {
  for (const action of ["start", "status", "disconnect", "confirmCandidate", "cancelCandidate"])
    await h.denied(h.connect(TEEN, { action }), "permission-denied");
  await h.denied(h.connect(undefined, { action: "status" }), "unauthenticated");
});
test("start: URL con state e redirect consentito; redirect non ammesso rifiutato", async () => {
  const out = await h.connect(ADMIN, { action: "start" });
  assert.match(out.state, /^[A-Za-z0-9_-]{43}$/u);
  assert.match(out.authorizeUrl, new RegExp(`state=${out.state}`));
  assert.equal(out.redirectUri, "https://gugditalia.it/admin/spotify");
  await h.denied(h.connect(ADMIN, { action: "start", returnTo: "https://evil.example/x" }), "invalid-argument");
  await h.denied(h.connect(ADMIN, { action: "start", extra: 1 }), "invalid-argument");
});
test("primo collegamento: connesso, epoch 1, token cifrato e mai nelle risposte", async () => {
  const res = await finish(await start());
  assert.equal(res.result, "connected");
  assert.equal(res.connection.status, "connected");
  const doc = (await ref().get()).data();
  assert.equal(doc.epoch, 1);
  assert.doesNotMatch(JSON.stringify(doc), /RT-secret-1/u);
  assert.equal(fake.decryptRefreshToken(doc.refreshTokenEnc, h.stakeId), "RT-secret-1");
  assert.doesNotMatch(JSON.stringify([res, await h.connect(ADMIN, { action: "status" })]), /refreshToken|RT-secret/u);
  assert.throws(() => fake.decryptRefreshToken(doc.refreshTokenEnc, "altro-palo"), "AAD legata al palo");
});
test("state monouso, di un altro admin, scaduto o inventato", async () => {
  const s1 = await start();
  await finish(s1);
  await h.denied(finish(s1), "failed-precondition", "invalid_state");
  const s2 = await start();
  await h.denied(finish(s2, ADMIN2), "failed-precondition", "invalid_state");
  h.setTime("2030-01-01T12:11:00Z");
  await h.denied(finish(s2), "failed-precondition", "invalid_state");
  await h.denied(finish("x".repeat(43)), "failed-precondition", "invalid_state");
  await h.denied(finish("corto"), "invalid-argument");
});
test("scambio fallito: connect_failed, state consumato, niente salvato", async () => {
  const s = await start();
  fake.fail("exchangeCode", new h.SpotifyError("invalid_grant"));
  await h.denied(finish(s), "failed-precondition", "connect_failed");
  assert.equal((await ref().get()).exists, false);
  await h.denied(finish(s), "failed-precondition", "invalid_state");
});
test("permessi mancanti: rifiutato, nulla salvato", async () => {
  fake.scopes = ["playlist-modify-private"];
  await h.denied(finish(await start()), "failed-precondition", "missing_scopes");
  assert.equal((await ref().get()).exists, false);
});
test("stesso account: sostituisce il token; altro account: candidato da confermare", async () => {
  await finish(await start());
  fake.refreshToken = "RT-secret-2";
  const same = await finish(await start());
  assert.equal(same.result, "connected");
  assert.equal((await ref().get()).data().epoch, 2);
  assert.equal(fake.decryptRefreshToken((await ref().get()).data().refreshTokenEnc, h.stakeId), "RT-secret-2");

  fake.account = { id: "acct-2", displayName: "Altro account" };
  fake.refreshToken = "RT-secret-3";
  const other = await finish(await start());
  assert.equal(other.result, "candidate");
  assert.deepEqual([other.current.accountName, other.candidate.accountName], ["Account uno", "Altro account"]);
  let doc = (await ref().get()).data();
  assert.equal(doc.accountId, "acct-1", "ancora l'account vecchio");
  assert.equal(doc.epoch, 2);
  assert.equal((await h.connect(ADMIN, { action: "status" })).connection.candidate.accountName, "Altro account");
  const confirmed = await h.connect(ADMIN2, { action: "confirmCandidate" });
  assert.equal(confirmed.connection.accountName, "Altro account");
  doc = (await ref().get()).data();
  assert.deepEqual([doc.accountId, doc.epoch, doc.candidate], ["acct-2", 3, null]);
  assert.equal(fake.decryptRefreshToken(doc.refreshTokenEnc, h.stakeId), "RT-secret-3");
});
test("candidato: annullabile, scade dopo 15 minuti", async () => {
  await finish(await start());
  fake.account = { id: "acct-2", displayName: "Altro" };
  await finish(await start());
  const cancelled = await h.connect(ADMIN, { action: "cancelCandidate" });
  assert.equal(cancelled.connection.candidate, null);
  await finish(await start());
  h.setTime("2030-01-01T12:16:00Z");
  await h.denied(h.connect(ADMIN, { action: "confirmCandidate" }), "failed-precondition", "candidate_expired");
  assert.equal((await h.connect(ADMIN, { action: "status" })).connection.candidate, null);
});
test("epoch cambiato tra start e finish: il collegamento va rifatto", async () => {
  await finish(await start());
  const s = await start();
  await h.connect(ADMIN, { action: "disconnect" });
  await h.denied(finish(s), "failed-precondition", "epoch_changed");
});
test("disconnect: epoch +1, token cancellato, stato disconnesso", async () => {
  await finish(await start());
  const out = await h.connect(ADMIN, { action: "disconnect" });
  assert.equal(out.connection.status, "disconnected");
  const doc = (await ref().get()).data();
  assert.deepEqual([doc.status, doc.epoch, doc.refreshTokenEnc], ["disconnected", 2, undefined]);
  await h.denied(h.connect(ADMIN, { action: "confirmCandidate" }), "failed-precondition");
});
test("scadenza: dal quinto mese avviso, dal sesto data di fine", async () => {
  await finish(await start());
  assert.equal((await h.connect(ADMIN, { action: "status" })).connection.expiryWarning, false);
  await ref().update({ authorizedAt: Timestamp.fromDate(new Date("2029-07-20T12:00:00Z")) });
  const view = (await h.connect(ADMIN, { action: "status" })).connection;
  assert.equal(view.expiryWarning, true);
  assert.equal(view.expiresAt, "2030-01-20T12:00:00.000Z");
});
test("status senza integrazione: none", async () => {
  const view = (await h.connect(ADMIN, { action: "status" })).connection;
  assert.deepEqual([view.status, view.accountName, view.candidate], ["none", null, null]);
});

// The sync trigger fires on a desiredRevision change; here the worker is called
// directly (not forced, like the trigger) and the sweep is never run.
async function playlistWithSong() {
  await h.seedConnection();
  h.makeHandlers();
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const reg = await h.enroll(a, TEEN);
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  return { a, m, reg, pid: (await h.momentData(a, m)).playlist.spotifyPlaylistId };
}
// Runs the onSpotifyConnected handler on the integration change made by `action`
// (the real trigger gets before/after snapshots of the same document).
const { createSpotifyConnectedHandler } = h.require("../../lib/spotifyConnect.js");
const connectedHandler = () => createSpotifyConnectedHandler({ db, clock: h.clock, spotify: fake });
async function changeAndWake(action) {
  const before = (await ref().get()).data();
  const out = await action();
  const after = (await ref().get()).data();
  const snap = (data) => ({ data: () => data });
  await connectedHandler()({ params: { stakeId: h.stakeId }, data: { before: snap(before), after: snap(after) } });
  return out;
}
const runLikeTrigger = (a, m) => h.sync.syncPlaylistMoment({ db, spotify: fake, momentRef: a.moment(m.id), clock: h.clock });
test("confirmCandidate con account diverso: la playlist si ricrea e la sync parte senza sweep", async () => {
  const { a, m, pid } = await playlistWithSong();
  const before = await h.stateData(a, m);
  fake.account = { id: "acct-2", displayName: "Altro account" };
  assert.equal((await finish(await start())).result, "candidate");
  assert.equal((await h.momentData(a, m)).playlist.spotifyPlaylistId, pid, "finché non conferma, nulla cambia");
  await changeAndWake(() => h.connect(ADMIN, { action: "confirmCandidate" }));
  const moment = await h.momentData(a, m);
  assert.notEqual(moment.playlist.spotifyPlaylistId, pid, "playlist nuova");
  assert.equal(moment.playlist.accountId, "acct-2");
  const state = await h.stateData(a, m);
  assert.ok(state.desiredRevision > before.desiredRevision, "il trigger vede una revisione nuova");
  assert.equal(state.syncState, "pending");
  assert.ok(state.nextSyncAt.toMillis() <= h.clock().getTime());
  assert.equal((await runLikeTrigger(a, m)).state, "ok");
  assert.deepEqual(fake.remote(moment.playlist.spotifyPlaylistId), [tid(1)]);
  assert.deepEqual(fake.remote(pid), [tid(1)], "la vecchia playlist non viene toccata");
});
test("stesso account dopo disconnect: le canzoni in sospeso arrivano senza sweep", async () => {
  const { a, m, reg, pid } = await playlistWithSong();
  await h.connect(ADMIN, { action: "disconnect" });
  await h.propose(TEEN, a, m, reg, tid(2));
  const waiting = await h.runSync(a, m);
  assert.deepEqual([waiting.state, waiting.error], ["retry", "spotify_not_connected"]);
  assert.deepEqual(fake.remote(pid), [tid(1)]);
  const before = await h.stateData(a, m);
  assert.ok(before.nextSyncAt.toMillis() > h.clock().getTime(), "in attesa del backoff");
  assert.equal((await changeAndWake(async () => finish(await start()))).result, "connected");
  const state = await h.stateData(a, m);
  assert.ok(state.desiredRevision > before.desiredRevision);
  assert.ok(state.nextSyncAt.toMillis() <= h.clock().getTime());
  assert.equal((await runLikeTrigger(a, m)).state, "ok");
  assert.deepEqual(fake.remote(pid).sort(), [tid(1), tid(2)]);
});
test("collegamento: un momento bloccato per altro motivo resta bloccato, un errore nel risveglio non rompe il trigger", async () => {
  const { a, m } = await playlistWithSong();
  await a.moment(m.id).collection("playlistState").doc("sync").update({ syncState: "blocked", syncError: "playlist_missing", nextSyncAt: null });
  const before = await h.stateData(a, m);
  assert.equal((await changeAndWake(async () => finish(await start()))).result, "connected");
  const state = await h.stateData(a, m);
  assert.deepEqual([state.syncState, state.syncError, state.desiredRevision], ["blocked", "playlist_missing", before.desiredRevision]);
  // a failing wake-up (here: the activities listing) never throws out of the trigger
  const original = db.collection;
  db.collection = (path, ...rest) => { throw new Error("boom"); };
  try {
    assert.equal((await changeAndWake(async () => finish(await start()))).result, "connected");
  } finally {
    db.collection = original;
  }
});

// onSpotifyConnected: parte solo con status connected ed epoch cambiato.
const stateRef = (a, m) => a.moment(m.id).collection("playlistState").doc("sync");
async function fireTrigger(beforeData, afterData) {
  const snap = (data) => ({ data: () => data });
  await connectedHandler()({ params: { stakeId: h.stakeId }, data: { before: snap(beforeData), after: snap(afterData) } });
}
async function waitingMoment() {
  const ctx = await playlistWithSong();
  await stateRef(ctx.a, ctx.m).update({ syncState: "retry", syncError: "spotify_not_connected", nextSyncAt: Timestamp.fromMillis(h.NOW.getTime() + 3600000) });
  return { ...ctx, st: await h.stateData(ctx.a, ctx.m) };
}
const integ = (over = {}) => ({ status: "connected", epoch: 1, accountId: "acct-1", connectedBy: "seed", candidate: null, ...over });
test("onSpotifyConnected: status connected ed epoch nuovo sveglia i momenti", async () => {
  const { a, m, st } = await waitingMoment();
  await fireTrigger(integ({ epoch: 1 }), integ({ epoch: 2 }));
  const after = await h.stateData(a, m);
  assert.equal(after.desiredRevision, st.desiredRevision + 1);
  assert.equal(after.syncState, "pending");
  assert.ok(after.nextSyncAt.toMillis() <= h.clock().getTime());
});
test("onSpotifyConnected: pausedUntil, candidate, token ruotato, status non connected, epoch uguale: nessun effetto", async () => {
  const { a, m, st } = await waitingMoment();
  const ts = Timestamp.fromMillis(h.NOW.getTime() + 600000);
  const cases = {
    pausedUntil: [integ(), integ({ pausedUntil: ts })],
    candidate: [integ(), integ({ candidate: { accountId: "acct-2", accountName: "Altro", expiresAt: ts } })],
    "token ruotato": [integ({ refreshTokenEnc: "a" }), integ({ refreshTokenEnc: "b" })],
    "epoch uguale": [integ({ epoch: 3 }), integ({ epoch: 3 })],
    "epoch uguale a zero": [integ({ epoch: undefined }), integ({ epoch: undefined })],
    disconnected: [integ(), integ({ status: "disconnected", epoch: 2 })],
    expired: [integ(), integ({ status: "expired", epoch: 2 })],
    "senza dopo": [integ(), undefined],
  };
  for (const [name, [before, after]] of Object.entries(cases)) {
    await fireTrigger(before, after);
    assert.deepEqual(await h.stateData(a, m), st, name);
  }
});
test("onSpotifyConnected: un errore interno (anche nella ricreazione della playlist) non esce dal trigger", async () => {
  const { a, m, pid } = await playlistWithSong();
  fake.failures.clear();
  fake.fail("createPlaylist", new h.SpotifyError("unavailable"));
  await fireTrigger(integ({ epoch: 1 }), integ({ epoch: 2, accountId: "acct-2" })); // playlist di un altro account: ricrea, ma Spotify fallisce
  assert.equal((await h.momentData(a, m)).playlist.spotifyPlaylistId, pid, "nulla è cambiato");
  fake.failures.clear();
});

test("finish: la risposta riporta il returnTo di start (connected e candidate); senza returnTo il predefinito", async () => {
  const s1 = (await h.connect(ADMIN, { action: "start", returnTo: "/admin/events/abc" })).state;
  const connected = await finish(s1);
  assert.equal(connected.result, "connected");
  assert.equal(connected.returnTo, "/admin/events/abc");
  fake.account = { id: "acct-2", displayName: "Altro" };
  const s2 = (await h.connect(ADMIN, { action: "start", returnTo: "/admin/events/xyz" })).state;
  const candidate = await finish(s2);
  assert.equal(candidate.result, "candidate");
  assert.equal(candidate.returnTo, "/admin/events/xyz");
  const s3 = (await h.connect(ADMIN, { action: "start" })).state;
  assert.equal((await finish(s3)).returnTo, "/admin/spotify");
});
