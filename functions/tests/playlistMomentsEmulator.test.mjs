// Playlist moment: exact callable payloads, normal (non-admin) users, the
// counterexamples of the second review. Spotify is a scripted fake.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/playlistHarness.mjs";

const h = createHarness("plmom");
const { fake, db, tid } = h;
let ADMIN, TEEN, TEEN2, KID, PARENT, NOBIRTH;
before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico playlist" });
  ADMIN = await h.actor("admin", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  TEEN2 = await h.actor("teen2", { birthDate: "2011-03-03" });
  KID = await h.actor("kid", { birthDate: "2020-01-01" });
  PARENT = await h.actor("parent", { birthDate: "1985-01-01" });
  NOBIRTH = await h.actor("nobirth");
  await h.seedConnection();
  for (let n = 1; n <= 40; n += 1) fake.addTrack(n, { explicit: n === 30 });
});
after(() => h.close());
// Fresh activity + moment + enrolled people for each test.
async function setup(fields = {}, who = [TEEN]) {
  h.setTime(h.NOW.toISOString());
  h.makeHandlers(); // fresh search limiter: the fake clock stands still between tests
  const a = await h.activity();
  const m = await h.playlistMoment(a, fields);
  const regs = {};
  for (const w of who) regs[w.uid] = await h.enroll(a, w);
  return { a, m, regs, reg: regs[who[0].uid] };
}
const ctxMoment = async (who, a, m) => (await h.participate(who, a.id, { action: "context" })).moments.find((x) => x.id === m.id);

test("publish crea la playlist privata una volta sola e salva id, url, account", async () => {
  const { a, m } = await setup();
  const data = await h.momentData(a, m);
  assert.equal(data.status, "published");
  assert.match(data.playlist.spotifyPlaylistId, /^PL\d+$/);
  assert.equal(data.playlist.accountId, "acct-1");
  const pl = fake.playlists.get(data.playlist.spotifyPlaylistId);
  assert.match(pl.description, new RegExp(`gugd:${m.id}:`));
  assert.equal(data.playlist.openToParticipants, false);
});
test("due publish insieme: una sola playlist (creazione sotto lease)", async () => {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  const saved = await h.admin(ADMIN, a.id, { action: "save", momentId: `m-${h.requestId()}`, requestId: h.requestId(), expectedRevision: null, fields: { type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00" } });
  const before = fake.playlists.size;
  const go = () => h.admin(ADMIN, a.id, { action: "publish", momentId: saved.moment.id, requestId: h.requestId(), expectedRevision: saved.moment.revision });
  const results = await Promise.allSettled([go(), go(), go()]);
  assert.ok(results.some((r) => r.status === "fulfilled"));
  assert.equal(fake.playlists.size - before, 1);
});
test("risposta persa della creazione: il nuovo tentativo trova la playlist dal marcatore", async () => {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  const saved = await h.admin(ADMIN, a.id, { action: "save", momentId: `m-${h.requestId()}`, requestId: h.requestId(), expectedRevision: null, fields: { type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00" } });
  const before = fake.playlists.size;
  fake.loseResponse.add("createPlaylist");
  await h.denied(h.admin(ADMIN, a.id, { action: "publish", momentId: saved.moment.id, requestId: h.requestId(), expectedRevision: saved.moment.revision }), "unavailable", "spotify-unavailable");
  fake.loseResponse.delete("createPlaylist");
  assert.equal(fake.playlists.size - before, 1);
  const stored = await h.momentData(a, saved.moment);
  assert.ok(stored.playlist.creationRequestId);
  assert.equal(stored.playlist.spotifyPlaylistId, null);
  await h.admin(ADMIN, a.id, { action: "publish", momentId: saved.moment.id, requestId: h.requestId(), expectedRevision: saved.moment.revision });
  assert.equal(fake.playlists.size - before, 1, "nessuna seconda playlist");
  assert.ok((await h.momentData(a, saved.moment)).playlist.spotifyPlaylistId);
});
test("senza Spotify collegato non si pubblica", async () => {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  await db.doc(`stakes/${h.stakeId}/integrations/spotify`).update({ status: "disconnected" });
  try {
    const saved = await h.admin(ADMIN, a.id, { action: "save", momentId: `m-${h.requestId()}`, requestId: h.requestId(), expectedRevision: null, fields: { type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00" } });
    await h.denied(h.admin(ADMIN, a.id, { action: "publish", momentId: saved.moment.id, requestId: h.requestId(), expectedRevision: saved.moment.revision }), "failed-precondition", "spotify_not_connected");
  } finally { await db.doc(`stakes/${h.stakeId}/integrations/spotify`).update({ status: "connected" }); }
});

test("ragazzo >=14: cerca e aggiunge; la canzone entra in playlist e sul fake dopo la sync", async () => {
  const { a, m, reg } = await setup();
  const found = await h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone 1", page: 0 });
  assert.ok(found.results.length > 0);
  assert.deepEqual(Object.keys(found.results[0].cover), ["small", "large"]);
  const t = found.results[0].trackId;
  const r = await h.propose(TEEN, a, m, reg, t);
  assert.equal(r.entry.status, "active");
  assert.equal(r.entry.decision, "auto");
  assert.equal(r.entry.inPlaylist, true);
  assert.equal(r.playlist.songs.length, 1);
  assert.deepEqual(r.playlist.songs[0].mine, [reg]);
  assert.deepEqual(r.playlist.songs[0].cover, fake.tracks.get(t).cover, "copertina sempre presente");
  assert.equal(r.playlist.usage[0].used, 1);
  const data = await h.momentData(a, m);
  const pending = await h.stateData(a, m);
  assert.ok(pending.desiredRevision > (pending.syncedRevision || 0));
  await h.runSync(a, m);
  assert.deepEqual(fake.remote(data.playlist.spotifyPlaylistId), [t]);
  const synced = await h.stateData(a, m);
  assert.equal(synced.syncState, "ok");
  assert.equal(synced.syncedRevision, synced.desiredRevision);
});
test("canzone esplicita: in attesa, non in playlist, l'admin approva e poi la sync la aggiunge", async () => {
  const { a, m, reg } = await setup();
  const t = tid(30);
  const r = await h.propose(TEEN, a, m, reg, t);
  assert.equal(r.entry.decision, "pending");
  assert.equal(r.playlist.songs.length, 0);
  assert.equal(r.playlist.mine.length, 1);
  await h.runSync(a, m);
  assert.deepEqual(fake.remote((await h.momentData(a, m)).playlist.spotifyPlaylistId), []);
  const ok = await h.moderate(a, m, "approve", t);
  assert.equal(ok.decision, "approved");
  assert.equal(ok.inPlaylist, true);
  await h.runSync(a, m);
  assert.deepEqual(fake.remote((await h.momentData(a, m)).playlist.spotifyPlaylistId), [t]);
});
test("tetto: la sesta canzone è rifiutata con il messaggio del tetto", async () => {
  const { a, m, reg } = await setup();
  for (let n = 1; n <= 5; n += 1) await h.propose(TEEN, a, m, reg, tid(n));
  await h.denied(h.propose(TEEN, a, m, reg, tid(6)), "resource-exhausted", "cap_reached");
  assert.equal((await h.song(a, m, tid(6))), undefined, "nessuna canzone creata");
});
test("tetto: due richieste insieme sull'ultimo posto, una sola passa; +1 insieme conta due", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 1 }, [TEEN, TEEN2]);
  const results = await Promise.allSettled([h.propose(TEEN, a, m, reg, tid(1)), h.propose(TEEN, a, m, reg, tid(2))]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.find((r) => r.status === "rejected").reason.details.reason, "cap_reached");
  const b = await setup({ maxPerPerson: null }, [TEEN, TEEN2]);
  await Promise.all([h.propose(TEEN, b.a, b.m, b.regs[TEEN.uid], tid(9)), h.propose(TEEN2, b.a, b.m, b.regs[TEEN2.uid], tid(9))]);
  assert.equal((await h.song(b.a, b.m, tid(9))).supporters, 2);
});
test("stessa requestId: stessa risposta, un solo sostegno; propose con entry già attiva è un no-op", async () => {
  const { a, m, reg } = await setup();
  const requestId = h.requestId();
  const first = await h.propose(TEEN, a, m, reg, tid(1), { requestId });
  const again = await h.propose(TEEN, a, m, reg, tid(1), { requestId });
  assert.deepEqual(again.entry, first.entry);
  assert.equal((await h.song(a, m, tid(1))).supporters, 1);
  const other = await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal(other.entry.revision, first.entry.revision, "nessuna nuova revisione");
  assert.equal((await h.song(a, m, tid(1))).supporters, 1, "mai un secondo +1");
  await h.denied(h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: first.entry.entryId, requestId }), "invalid-argument");
});
test("Annulla con ricevuta: vale se nulla è cambiato, non dopo un cambio dell'admin", async () => {
  const { a, m, reg } = await setup();
  const rid = h.requestId();
  const added = await h.propose(TEEN, a, m, reg, tid(1), { requestId: rid });
  const undo = await h.participate(TEEN, a.id, { action: "undoPropose", momentId: m.id, registrationId: reg, undoOf: rid, requestId: h.requestId() });
  assert.equal(undo.entry.status, "withdrawn");
  assert.equal((await h.song(a, m, tid(1))).supporters, 0);
  const rid2 = h.requestId();
  await h.propose(TEEN, a, m, reg, tid(2), { requestId: rid2 });
  await h.moderate(a, m, "remove", tid(2));
  await h.denied(h.participate(TEEN, a.id, { action: "undoPropose", momentId: m.id, registrationId: reg, undoOf: rid2, requestId: h.requestId() }), "aborted", "changed");
  assert.ok(added.entry.revision >= 1);
});
test("undoWithdraw non aggira il tetto: ritira A, aggiungi B, ripristina A con tetto pieno", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 1 });
  await h.propose(TEEN, a, m, reg, tid(1));
  const wid = h.requestId();
  const first = (await ctxMoment(TEEN, a, m)).playlistView.mine[0];
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: first.entryId, requestId: wid });
  await h.propose(TEEN, a, m, reg, tid(2));
  await h.denied(h.participate(TEEN, a.id, { action: "undoWithdraw", momentId: m.id, registrationId: reg, undoOf: wid, requestId: h.requestId() }), "resource-exhausted", "cap_reached");
  assert.equal((await h.entry(a, m, first.entryId)).status, "withdrawn");
});
test("undoWithdraw con posto libero ripristina l'entry", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 1 });
  await h.propose(TEEN, a, m, reg, tid(1));
  const wid = h.requestId();
  const first = (await ctxMoment(TEEN, a, m)).playlistView.mine[0];
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: first.entryId, requestId: wid });
  const back = await h.participate(TEEN, a.id, { action: "undoWithdraw", momentId: m.id, registrationId: reg, undoOf: wid, requestId: h.requestId() });
  assert.equal(back.entry.status, "active");
  assert.equal((await h.song(a, m, tid(1))).supporters, 1);
});
test("moderazione: Rifiuta e Rimuovi ritirano le entries (moderated), Riporta/Ripristina le riattivano; il tetto non le conta", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 1 }, [TEEN, TEEN2]);
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1));
  const removed = await h.moderate(a, m, "remove", tid(1));
  assert.deepEqual([removed.decision, removed.supporters, removed.inPlaylist], ["removed", 0, false]);
  const entry = await h.entry(a, m, `${reg}__${tid(1)}`);
  assert.deepEqual([entry.status, entry.withdrawnReason], ["withdrawn", "moderated"]);
  // the freed slot can be used again
  await h.propose(TEEN, a, m, reg, tid(2));
  const restored = await h.moderate(a, m, "restore", tid(1));
  assert.deepEqual([restored.decision, restored.supporters], ["auto", 2], "sostenitori di prima, fuori tetto");
  assert.equal((await h.entry(a, m, `${reg}__${tid(1)}`)).status, "active");
  // explicit song: pending -> rejected (entry out) -> backToPending (entry back)
  const reg2 = `user_${TEEN2.uid}`;
  await h.participate(TEEN2, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg2, entryId: `${reg2}__${tid(1)}`, requestId: h.requestId() });
  await h.propose(TEEN2, a, m, reg2, tid(30));
  const rejected = await h.moderate(a, m, "reject", tid(30));
  assert.deepEqual([rejected.decision, rejected.supporters], ["rejected", 0]);
  assert.deepEqual([(await h.entry(a, m, `${reg2}__${tid(30)}`)).status, (await h.entry(a, m, `${reg2}__${tid(30)}`)).withdrawnReason], ["withdrawn", "moderated"]);
  const pending = await h.moderate(a, m, "backToPending", tid(30));
  assert.deepEqual([pending.decision, pending.supporters], ["pending", 1]);
  assert.equal((await h.entry(a, m, `${reg2}__${tid(30)}`)).status, "active");
});
test("riproposta di una canzone rimossa: torna in attesa con decisionPrevious, mai in playlist", async () => {
  const { a, m, reg } = await setup({}, [TEEN, TEEN2]);
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1));
  await h.moderate(a, m, "remove", tid(1));
  const again = await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal(again.entry.decision, "pending");
  assert.equal(again.entry.inPlaylist, false);
  const song = await h.song(a, m, tid(1));
  assert.deepEqual([song.decision, song.decisionPrevious, song.reproposed, song.supporters], ["pending", "removed", true, 1]);
  const manage = await h.admin(ADMIN, a.id, { action: "manage", momentId: m.id });
  assert.equal(manage.manage.songs.find((s) => s.trackId === tid(1)).reproposed, true);
  // pending: another proposal is just +1
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.song(a, m, tid(1))).supporters, 1);
  // withdrawing the only supporter of a re-proposal restores the old decision
  const mine = (await ctxMoment(TEEN, a, m)).playlistView.mine.find((x) => x.trackId === tid(1));
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: mine.entryId, requestId: h.requestId() });
  const back = await h.song(a, m, tid(1));
  assert.deepEqual([back.decision, back.supporters, back.reproposed], ["removed", 0, false]);
});
test("riproposta di una canzone rifiutata: stessa regola", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(30));
  await h.moderate(a, m, "reject", tid(30));
  const view = (await ctxMoment(TEEN, a, m)).playlistView;
  assert.deepEqual(view.mine.map((e) => e.decision), ["rejected"], "resta visibile tra le non approvate");
  assert.equal(view.usage[0].used, 0, "ma non occupa il tetto");
  assert.equal((await h.entry(a, m, `user_${TEEN.uid}__${tid(30)}`)).status, "withdrawn");
  const again = await h.propose(TEEN, a, m, reg, tid(30));
  assert.equal(again.entry.decision, "pending");
  assert.equal((await h.song(a, m, tid(30))).decisionPrevious, "rejected");
});

test("sotto i 14 anni, data assente: niente ricerca né proposta per brano; la richiesta scritta funziona sempre", async () => {
  const { a, m, regs } = await setup({}, [KID, NOBIRTH]);
  for (const who of [KID, NOBIRTH]) {
    await h.denied(h.participate(who, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 }), "failed-precondition", "under_age");
    await h.denied(h.propose(who, a, m, regs[who.uid], tid(1)), "failed-precondition", "under_age");
    const req = await h.requestText(who, a, m, regs[who.uid], "Titolo mio", "Cantante mio");
    assert.equal(req.entry.kind, "request");
    assert.equal(req.entry.requestState, "open");
    assert.equal(req.playlist.canSearch, false);
  }
  assert.equal((await h.song(a, m, tid(1))), undefined);
});
test("richiesta scritta: anche per un maggiore di 14 anni (ripiego), conta nel tetto, stessa requestId = stessa richiesta", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 2 });
  const rid = h.requestId();
  const first = await h.requestText(TEEN, a, m, reg, "A", "B", { requestId: rid });
  const again = await h.requestText(TEEN, a, m, reg, "A", "B", { requestId: rid });
  assert.deepEqual(first.entry, again.entry);
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.denied(h.requestText(TEEN, a, m, reg), "resource-exhausted", "cap_reached");
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.usage[0].used, 2);
});
test("senza tetto: al massimo 10 richieste scritte a mano all'ora per iscrizione", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: null });
  for (let i = 0; i < 10; i += 1) await h.requestText(TEEN, a, m, reg, `T${i}`, "C");
  await h.denied(h.requestText(TEEN, a, m, reg, "T11", "C"), "resource-exhausted", "too_many_requests");
});
test("richieste: match, unmatch, dismiss, reopen; il ragazzo vede lo stato", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 5 });
  const req = await h.requestText(TEEN, a, m, reg, "Canzone 7", "Artista 7");
  const entryId = req.entry.entryId;
  const act = (action, extra = {}) => h.admin(ADMIN, a.id, { action, momentId: m.id, entryId, requestId: h.requestId(), ...extra });
  const matched = await act("matchRequest", { trackId: tid(7), expectedRevision: req.entry.revision });
  assert.equal(matched.requestState, "matched");
  const song = await h.song(a, m, tid(7));
  assert.deepEqual([song.decision, song.supporters, song.inPlaylist], ["approved", 1, true]);
  const view = (await ctxMoment(TEEN, a, m)).playlistView;
  const mineReq = view.mine.find((x) => x.kind === "request");
  assert.deepEqual([mineReq.requestState, mineReq.matchedTitle], ["matched", "Canzone 7"]);
  assert.equal(view.usage[0].used, 1, "richiesta trovata + brano: un solo posto");
  const un = await act("unmatchRequest", { expectedRevision: matched.revision });
  assert.equal(un.requestState, "open");
  assert.equal((await h.song(a, m, tid(7))).supporters, 0);
  assert.equal((await h.entry(a, m, `${reg}__${tid(7)}`)).status, "withdrawn");
  const dismissed = await act("dismissRequest", { expectedRevision: un.revision });
  assert.equal(dismissed.requestState, "dismissed");
  assert.equal((await act("reopenRequest", { expectedRevision: dismissed.revision })).requestState, "open");
  await h.denied(act("dismissRequest", { expectedRevision: 1 }), "aborted");
});
test("unmatch dopo che il brano è cambiato: non si può più annullare", async () => {
  const { a, m, reg } = await setup();
  const req = await h.requestText(TEEN, a, m, reg, "Canzone 8", "A");
  const matched = await h.admin(ADMIN, a.id, { action: "matchRequest", momentId: m.id, entryId: req.entry.entryId, trackId: tid(8), expectedRevision: req.entry.revision, requestId: h.requestId() });
  await h.moderate(a, m, "remove", tid(8));
  await h.denied(h.admin(ADMIN, a.id, { action: "unmatchRequest", momentId: m.id, entryId: req.entry.entryId, expectedRevision: matched.revision, requestId: h.requestId() }), "aborted", "changed");
});

test("genitore con due figli: tetto e annullamento per iscrizione, mai mescolati", async () => {
  const { a, m } = await setup({ maxPerPerson: 1 }, [PARENT]);
  const c1 = await h.enrollChild(a, PARENT, "uno"), c2 = await h.enrollChild(a, PARENT, "due");
  const rid = h.requestId();
  await h.propose(PARENT, a, m, c1, tid(1), { requestId: rid });
  await h.propose(PARENT, a, m, c2, tid(2));
  await h.denied(h.propose(PARENT, a, m, c1, tid(3)), "resource-exhausted", "cap_reached");
  const view = (await ctxMoment(PARENT, a, m)).playlistView;
  assert.deepEqual(view.usage.map((u) => [u.registrationId, u.used]).sort(), [[c1, 1], [c2, 1], [`user_${PARENT.uid}`, 0]].sort());
  // the undo is bound to the entry of child one, whatever child is selected in the UI
  const undo = await h.participate(PARENT, a.id, { action: "undoPropose", momentId: m.id, registrationId: c1, undoOf: rid, requestId: h.requestId() });
  assert.equal(undo.entry.entryId, `${c1}__${tid(1)}`);
  await h.denied(h.participate(PARENT, a.id, { action: "undoPropose", momentId: m.id, registrationId: c2, undoOf: rid, requestId: h.requestId() }), "aborted", "changed");
  assert.equal((await h.entry(a, m, `${c2}__${tid(2)}`)).status, "active");
});
test("proprietà rivalidata: iscrizione di un altro o di un altro palo non si usa", async () => {
  const { a, m } = await setup({}, [TEEN, TEEN2]);
  await h.denied(h.propose(TEEN, a, m, `user_${TEEN2.uid}`, tid(1)), "permission-denied");
  await h.denied(h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: `user_${TEEN2.uid}`, entryId: `user_${TEEN2.uid}__${tid(1)}`, requestId: h.requestId() }), "permission-denied");
});
test("più di 101 entries: il contesto le legge tutte (paginazione)", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: null });
  const batch = db.batch();
  const mRef = a.moment(m.id);
  for (let n = 100; n < 330; n += 1) {
    const id = tid(n);
    batch.set(mRef.collection("songs").doc(id), { trackId: id, title: `S${n}`, artists: ["A"], explicit: false, decision: "auto", supporters: 1, inPlaylist: true, revision: 1, reportCount: 0 });
    batch.set(mRef.collection("entries").doc(`${reg}__${id}`), { registrationId: reg, ownerUids: [TEEN.uid], kind: "track", trackId: id, status: "active", revision: 1, titleSnapshot: "t", startsAtSnapshot: "s" });
  }
  await batch.commit();
  const view = (await ctxMoment(TEEN, a, m)).playlistView;
  assert.equal(view.mine.length, 230);
  assert.equal(view.songs.length, 230);
  assert.equal(view.usage[0].used, 230);
});
test("ritirare e segnalare restano possibili a proposte chiuse; aggiungere no", async () => {
  const { a, m, reg } = await setup();
  const added = await h.propose(TEEN, a, m, reg, tid(1));
  h.setTime("2030-01-04T15:00:00Z"); // after the default closing (event start 14:00Z)
  await h.denied(h.propose(TEEN, a, m, reg, tid(2)), "failed-precondition", "closed");
  await h.denied(h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 }), "failed-precondition", "closed");
  const rep = await h.participate(TEEN, a.id, { action: "reportSong", momentId: m.id, registrationId: reg, trackId: tid(1), requestId: h.requestId() });
  assert.equal(rep.reported, true);
  const out = await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: added.entry.entryId, requestId: h.requestId() });
  assert.equal(out.entry.status, "withdrawn");
});
test("momento nascosto: il ragazzo conserva la vista privata e può ritirare; la sync continua", async () => {
  const { a, m, reg } = await setup();
  const added = await h.propose(TEEN, a, m, reg, tid(1));
  await h.runSync(a, m);
  const hid = await h.admin(ADMIN, a.id, { action: "hide", momentId: m.id, requestId: h.requestId(), expectedRevision: m.revision });
  const moment = await ctxMoment(TEEN, a, m);
  assert.equal(moment.restricted, true);
  assert.equal(moment.playlistView.mine.length, 1);
  assert.deepEqual(moment.playlistView.songs, [], "niente elenco degli altri");
  assert.equal(await ctxMoment(TIMEOUT_NONE(), a, m).catch(() => "no-profile"), "no-profile");
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: added.entry.entryId, requestId: h.requestId() });
  const data = await h.momentData(a, m);
  assert.equal(data.status, "hidden");
  const result = await h.runSync(a, m);
  assert.equal(result.state, "ok", "nascondere riguarda l'app, non Spotify");
  assert.deepEqual(fake.remote(data.playlist.spotifyPlaylistId), []);
  assert.ok(hid.moment.revision > m.revision);
});
function TIMEOUT_NONE() { return { uid: "nobody-without-profile" }; }

test("segnalazioni: separate dalle entries, una per utente, annullabili, senza consumare tetto", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 1 }, [TEEN, TEEN2]);
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1));
  const rep = () => h.participate(TEEN, a.id, { action: "reportSong", momentId: m.id, registrationId: reg, trackId: tid(1), requestId: h.requestId() });
  await rep();
  await rep();
  assert.equal((await h.song(a, m, tid(1))).reportCount, 1);
  const view = (await ctxMoment(TEEN, a, m)).playlistView;
  assert.equal(view.songs[0].reportedByMe, true);
  assert.equal(view.usage[0].used, 0, "segnalare non consuma il tetto");
  const doc = await a.moment(m.id).collection("songReports").doc(`${tid(1)}__${TEEN.uid}`).get();
  assert.equal(doc.exists, true);
  const un = await h.participate(TEEN, a.id, { action: "unreportSong", momentId: m.id, registrationId: reg, trackId: tid(1), requestId: h.requestId() });
  assert.equal(un.reported, false);
  assert.equal((await h.song(a, m, tid(1))).reportCount, 0);
});

test("iscrizione annullata e riattivata: proposte ritirate d'ufficio e ripristinate anche oltre il tetto", async () => {
  const { a, m, reg } = await setup({ maxPerPerson: 3 });
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, reg, tid(2));
  const before = (await h.stateData(a, m)).desiredRevision;
  await a.ref.collection("registrations").doc(reg).update({ registrationStatus: "cancelled" });
  await h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);
  const gone = await h.entry(a, m, `${reg}__${tid(1)}`);
  assert.deepEqual([gone.status, gone.withdrawnReason], ["withdrawn", "registration_inactive"]);
  assert.equal((await h.song(a, m, tid(1))).supporters, 0);
  assert.ok((await h.stateData(a, m)).desiredRevision > before);
  await a.moment(m.id).update({ "playlist.maxPerPerson": 1 }); // cap lowered meanwhile
  await a.ref.collection("registrations").doc(reg).update({ registrationStatus: "confirmed" });
  await h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);
  assert.equal((await h.entry(a, m, `${reg}__${tid(1)}`)).status, "active");
  assert.equal((await h.entry(a, m, `${reg}__${tid(2)}`)).status, "active", "oltre il tetto, ripristino d'ufficio");
  assert.equal((await h.song(a, m, tid(2))).supporters, 1);
  // …but the cap still gates a new addition
  await h.denied(h.propose(TEEN, a, m, reg, tid(3)), "resource-exhausted", "cap_reached");
});
test("riconciliatore: un'entry su canzone rimossa torna ritirata come moderated, non attiva", async () => {
  const { a, m, reg } = await setup({}, [TEEN, TEEN2]);
  await h.propose(TEEN, a, m, reg, tid(1));
  await a.ref.collection("registrations").doc(reg).update({ registrationStatus: "cancelled" });
  await h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1));
  await h.moderate(a, m, "remove", tid(1));
  await a.ref.collection("registrations").doc(reg).update({ registrationStatus: "confirmed" });
  await h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);
  const e = await h.entry(a, m, `${reg}__${tid(1)}`);
  assert.deepEqual([e.status, e.withdrawnReason], ["withdrawn", "moderated"]);
});
test("cambio di titolarità: le proposte diventano ownership_changed", async () => {
  const { a, m } = await setup({}, [PARENT]);
  const child = await h.enrollChild(a, PARENT, "x");
  await h.propose(PARENT, a, m, child, tid(1));
  await a.ref.collection("registrations").doc(child).update({ parentUid: "someone-else" });
  await h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: child }, h.clock);
  const e = await h.entry(a, m, `${child}__${tid(1)}`);
  assert.deepEqual([e.status, e.withdrawnReason], ["withdrawn", "ownership_changed"]);
});
test("account cancellato: proposte ritirate (account_deleted), sostenitori aggiornati, segnalazioni tolte", async () => {
  const gone = await h.actor("gone", { birthDate: "2011-01-01" });
  const { a, m, regs } = await setup({}, [gone, TEEN]);
  const reg = regs[gone.uid];
  await h.propose(gone, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, regs[TEEN.uid], tid(2));
  await h.participate(gone, a.id, { action: "reportSong", momentId: m.id, registrationId: reg, trackId: tid(2), requestId: h.requestId() });
  await h.requestText(gone, a, m, reg, "x", "y").catch(() => {});
  await h.auth.deleteUser(gone.uid);
  await db.doc(`users/${gone.uid}`).delete();
  const out = await h.lib.cleanupMomentsForUser(db, h.auth, gone.uid);
  assert.ok(out.changed >= 2);
  const e = await h.entry(a, m, `${reg}__${tid(1)}`);
  assert.deepEqual([e.status, e.withdrawnReason, e.ownerUids], ["withdrawn", "account_deleted", []]);
  assert.equal((await h.song(a, m, tid(1))).supporters, 0);
  assert.equal((await h.song(a, m, tid(2))).reportCount, 0);
  assert.equal((await a.moment(m.id).collection("songReports").doc(`${tid(2)}__${gone.uid}`).get()).exists, false);
  delete h.actors.gone;
});
test("Spotify giù: la ricerca risponde spotify-unavailable, la richiesta scritta passa lo stesso", async () => {
  const { a, m, reg } = await setup();
  for (const kind of ["unavailable", "rate_limited", "quota", "forbidden", "invalid_grant"]) {
    fake.fail("searchTracks", new h.SpotifyError(kind, { retryAfterMs: 1000 }));
    await h.denied(h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 }), "unavailable", "spotify-unavailable");
    await db.doc(`stakes/${h.stakeId}/integrations/spotify`).update({ pausedUntil: null });
  }
  fake.fail("getTrack", new h.SpotifyError("unavailable"));
  await h.denied(h.propose(TEEN, a, m, reg, tid(35)), "unavailable", "spotify-unavailable");
  const req = await h.requestText(TEEN, a, m, reg, "Non la trovo", "Boh");
  assert.equal(req.entry.status, "active");
});
test("429 e QUOTA_EXCEEDED: pausa condivisa del palo, la ricerca non chiama più Spotify", async () => {
  const { a, m } = await setup();
  fake.fail("searchTracks", new h.SpotifyError("quota"));
  await h.denied(h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 }), "unavailable");
  const integ = (await db.doc(`stakes/${h.stakeId}/integrations/spotify`).get()).data();
  assert.ok(integ.pausedUntil.toMillis() >= h.NOW.getTime() + 3600000);
  const calls = fake.count("searchTracks");
  await h.denied(h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 }), "unavailable");
  assert.equal(fake.count("searchTracks"), calls, "in pausa: nessuna chiamata");
  h.setTime("2030-01-01T13:01:00Z");
  const ok = await h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone", page: 0 });
  assert.ok(ok.results.length);
  await db.doc(`stakes/${h.stakeId}/integrations/spotify`).update({ pausedUntil: null });
});
test("limite di 15 ricerche al minuto per utente", async () => {
  const { a, m } = await setup();
  h.makeHandlers();
  for (let i = 0; i < 15; i += 1) await h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: `Canzone ${i + 1}`, page: 0 });
  await h.denied(h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone 1", page: 0 }), "resource-exhausted", "search-rate-limited");
  h.setTime("2030-01-01T12:02:00Z");
  await h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone 1", page: 0 });
});
test("le risposte ai ragazzi non contengono mai i nomi degli altri; la gestione sì", async () => {
  const { a, m, reg } = await setup({}, [TEEN, TEEN2]);
  await h.propose(TEEN2, a, m, `user_${TEEN2.uid}`, tid(1));
  const mine = await h.propose(TEEN, a, m, reg, tid(1));
  const ctx = await h.participate(TEEN, a.id, { action: "context" });
  for (const payload of [mine, ctx, await h.participate(TEEN, a.id, { action: "searchSongs", momentId: m.id, q: "Canzone 1", page: 0 })])
    assert.doesNotMatch(JSON.stringify(payload), new RegExp(`${TEEN2.uid.split("-")[2]}|Persona sintetica|${TEEN2.uid}`));
  const manage = (await h.admin(ADMIN, a.id, { action: "manage", momentId: m.id })).manage;
  assert.equal(manage.songs[0].supporterList.length, 2);
  assert.ok(manage.songs[0].supporterList.every((s) => s.displayName));
  assert.deepEqual(manage.songs[0].cover, fake.tracks.get(tid(1)).cover);
  assert.equal(manage.hasPlaylist, true);
  assert.equal(manage.connection.status, "connected");
});
test("gestione e azioni dell'admin: solo admin del palo; spotifyUrl ai ragazzi solo se aperta", async () => {
  const { a, m, reg } = await setup();
  await h.denied(h.admin(TEEN, a.id, { action: "manage", momentId: m.id }), "permission-denied");
  await h.denied(h.admin(TEEN, a.id, { action: "setOpenToParticipants", momentId: m.id, open: true, requestId: h.requestId() }), "permission-denied");
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.spotifyUrl, null);
  await h.admin(ADMIN, a.id, { action: "setOpenToParticipants", momentId: m.id, open: true, requestId: h.requestId() });
  assert.match((await ctxMoment(TEEN, a, m)).playlistView.spotifyUrl, /open\.spotify\.com\/playlist/);
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.admin(ADMIN, a.id, { action: "setOpenToParticipants", momentId: m.id, open: false, requestId: h.requestId() });
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.spotifyUrl, null);
});
test("roster di un momento playlist: una riga per persona con il numero di proposte", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, reg, tid(2));
  const roster = await h.admin(ADMIN, a.id, { action: "roster", momentId: m.id });
  assert.deepEqual(roster.entries.map((e) => [e.registrationId, e.proposals]), [[reg, 2]]);
});
test("momento con proposte: non si elimina né torna in bozza", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  const hidden = await h.admin(ADMIN, a.id, { action: "hide", momentId: m.id, requestId: h.requestId(), expectedRevision: m.revision });
  await h.denied(h.admin(ADMIN, a.id, { action: "delete", momentId: m.id, requestId: h.requestId(), expectedRevision: hidden.moment.revision }), "failed-precondition");
});
test("eliminazione dell'attività: sparisce tutto, comprese le nuove sottocollezioni", async () => {
  const { a, m, reg } = await setup();
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.participate(TEEN, a.id, { action: "reportSong", momentId: m.id, registrationId: reg, trackId: tid(1), requestId: h.requestId() });
  await h.runSync(a, m);
  await a.moment(m.id).collection("syncLocks").doc("playlist").set({ holder: "x", fence: 1, expiresAt: h.Timestamp.fromDate(h.NOW) });
  await a.ref.delete();
  assert.equal(await h.lib.cleanupDeletedMomentsActivity(db, { stakeId: h.stakeId, activityId: a.id }), true);
  for (const name of ["entries", "songs", "managedUris", "syncLocks", "syncOps", "receipts", "songReports", "playlistState"])
    assert.equal((await a.moment(m.id).collection(name).limit(1).get()).empty, true, name);
});
test("salvataggio: tetto modificabile, titolo cambiato rimette in sync, tipo non cambia", async () => {
  const { a, m } = await setup();
  const before = (await h.stateData(a, m)).desiredRevision;
  const saved = await h.admin(ADMIN, a.id, { action: "save", momentId: m.id, requestId: h.requestId(), expectedRevision: m.revision, fields: { type: "playlist", title: "Nuovo titolo", startsAt: "2030-01-04T15:00:00+01:00", maxPerPerson: null } });
  assert.equal(saved.moment.playlist.maxPerPerson, null);
  const data = await h.momentData(a, m);
  assert.equal((await h.stateData(a, m)).desiredRevision, before + 1);
  assert.equal(data.playlist.spotifyPlaylistId.startsWith("PL"), true, "lo stato Spotify resta");
  await h.runSync(a, m);
  assert.equal(fake.playlists.get(data.playlist.spotifyPlaylistId).name, "Nuovo titolo");
  await h.denied(h.admin(ADMIN, a.id, { action: "save", momentId: m.id, requestId: h.requestId(), expectedRevision: saved.moment.revision, fields: { type: "turni", title: "x", startsAt: "2030-01-04T15:00:00+01:00", capacity: 3 } }), "failed-precondition");
});
