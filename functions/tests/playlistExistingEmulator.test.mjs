// Playlist esistente (docs/PLAYLIST_SPOTIFY.md, sezione "Playlist esistente"):
// collegamento di una playlist che l'account Spotify ha già, sync senza mai
// toccarne nome o brani altrui, tetto, vista dei ragazzi e di gestione.
// Spotify è il finto in memoria (mai l'API vera).
import { before, after, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHarness } from "./helpers/playlistHarness.mjs";

const h = createHarness("plexist");
const { fake, db, tid } = h;
let ADMIN, TEEN, TEEN2, TEEN3;
const integRef = () => db.doc(`stakes/${h.stakeId}/integrations/spotify`);
const rid = () => h.requestId();
let plSeq = 0;
const plid = () => `E${String(++plSeq).padStart(21, "0")}`; // 22 caratteri alfanumerici
const plUrl = (id) => `https://open.spotify.com/playlist/${id}`;

before(async () => {
  await db.doc(`stakes/${h.stakeId}`).set({ name: "Palo sintetico playlist esistente" });
  ADMIN = await h.actor("admin", { role: "admin" });
  TEEN = await h.actor("teen", { birthDate: "2012-05-05" });
  TEEN2 = await h.actor("teen2", { birthDate: "2011-03-03" });
  TEEN3 = await h.actor("teen3", { birthDate: "2010-06-06" });
  for (let n = 1; n <= 40; n += 1) fake.addTrack(n);
});
beforeEach(async () => {
  h.setTime(h.NOW.toISOString());
  fake.failures.clear();
  fake.hooks.clear();
  fake.loseResponse.clear();
  await h.seedConnection();
  h.makeHandlers(); // limitatore di ricerca nuovo: il clock finto sta fermo tra un test e l'altro
});
after(() => h.close());

// Playlist già presente nell'account collegato.
function seed(trackIds = [], extra = {}) {
  const id = plid();
  fake.seedExistingPlaylist({ id, ownerId: fake.account.id, name: "Galà esistente", trackIds, ...extra });
  return id;
}
const revisionOf = async (a, m) => (await h.momentData(a, m)).revision;
const useExisting = async (a, m, link, rev) =>
  h.admin(ADMIN, a.id, { action: "useExistingPlaylist", momentId: m.id, expectedRevision: rev ?? (await revisionOf(a, m)), link, requestId: rid() });
const useNew = async (a, m, rev) =>
  h.admin(ADMIN, a.id, { action: "useNewPlaylist", momentId: m.id, expectedRevision: rev ?? (await revisionOf(a, m)), requestId: rid() });
const draftMoment = async (a, fields = {}) => {
  const saved = await h.admin(ADMIN, a.id, { action: "save", momentId: `m-${rid()}`, requestId: rid(), expectedRevision: null, fields: { type: "playlist", title: "Playlist del galà", startsAt: "2030-01-04T15:00:00+01:00", ...fields } });
  return saved.moment;
};
// Momento pubblicato con la playlist esistente già collegata.
async function setupExisting({ maxPerPerson = null, trackIds = [], who = [TEEN] } = {}) {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson });
  const regs = {};
  for (const w of who) regs[w.uid] = await h.enroll(a, w);
  const pid = seed(trackIds);
  await useExisting(a, m, plUrl(pid));
  return { a, m, regs, reg: regs[who[0].uid], pid };
}
const managed = async (a, m) => (await a.moment(m.id).collection("managedUris").get()).docs.map((d) => d.id).sort();
const setState = (a, m, patch) => a.moment(m.id).collection("playlistState").doc("sync").set(patch, { merge: true });
const withdraw = (who, a, m, reg, trackId) =>
  h.participate(who, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: `${reg}__${trackId}`, requestId: rid() });
const ctxMoment = async (who, a, m) => (await h.participate(who, a.id, { action: "context" })).moments.find((x) => x.id === m.id);
const manageOf = async (a, m) => (await h.admin(ADMIN, a.id, { action: "manage", momentId: m.id })).manage;
// La lista dei brani remoti nella vista dei ragazzi è `playlist.songs` della risposta
// di `covers` (il contesto non chiama Spotify).
const kidsSongs = async (who, a, m) => (await h.participate(who, a.id, { action: "covers", momentId: m.id })).playlist.songs;
const sameSet = (actual, expected) => assert.deepEqual([...actual].sort(), [...expected].sort());

test("1a. link valido (https con /intl-it/ e ?si=, poi spotify:playlist:) collega la playlist esistente", async () => {
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const first = seed([tid(1)], { name: "Prima" });
  const second = seed([], { name: "Seconda" });
  const before = await h.momentData(a, m);
  const beforeState = await h.stateData(a, m);
  await useExisting(a, m, `https://open.spotify.com/intl-it/playlist/${first}?si=abc123def456`);
  const one = await h.momentData(a, m);
  assert.equal(one.playlist.source, "existing");
  assert.equal(one.playlist.spotifyPlaylistId, first);
  assert.equal(one.playlist.spotifyUrl, plUrl(first), "url canonico, senza /intl-it/ e senza query");
  assert.equal(one.playlist.existingName, "Prima");
  assert.equal(one.playlist.accountId, fake.account.id);
  assert.equal(one.playlist.openToParticipants, true);
  assert.equal(one.playlist.creationRequestId ?? null, null);
  assert.equal(one.revision, before.revision + 1);
  assert.ok((await h.stateData(a, m)).desiredRevision > (beforeState.desiredRevision || 0), "la sync deve riallinearsi");
  // si può cambiare playlist con lo schema spotify:playlist:
  await useExisting(a, m, `spotify:playlist:${second}`);
  const two = await h.momentData(a, m);
  assert.equal(two.playlist.spotifyPlaylistId, second);
  assert.equal(two.playlist.spotifyUrl, plUrl(second));
  assert.equal(two.playlist.existingName, "Seconda");
  assert.equal(two.revision, one.revision + 1);
});
test("1b. link non valido, playlist di un altro owner o inesistente, Spotify non collegato, non admin: nessuna scrittura", async () => {
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const rev = await revisionOf(a, m);
  const before = await h.momentData(a, m);
  const good = seed();
  for (const link of ["", "ciao", "https://example.com/playlist/" + good, `https://open.spotify.com/album/${good}`, "https://open.spotify.com/playlist/corto", `spotify:track:${good}`])
    await h.denied(useExisting(a, m, link, rev), "invalid-argument");
  const foreign = plid();
  fake.seedExistingPlaylist({ id: foreign, ownerId: "acct-altro", name: "Di un altro", trackIds: [] });
  await h.denied(useExisting(a, m, plUrl(foreign), rev), "failed-precondition", "playlist_not_owned");
  await h.denied(useExisting(a, m, plUrl(plid()), rev), "failed-precondition", "playlist_not_found");
  await h.denied(h.admin(TEEN, a.id, { action: "useExistingPlaylist", momentId: m.id, expectedRevision: rev, link: plUrl(good), requestId: rid() }), "permission-denied");
  await integRef().update({ status: "disconnected" });
  // FORMA DA CONFERMARE: il codice dell'errore con Spotify non collegato (la spec dice solo "errore")
  await assert.rejects(useExisting(a, m, plUrl(good), rev));
  await integRef().update({ status: "connected" });
  assert.deepEqual(await h.momentData(a, m), before, "il momento non è cambiato");
  // dopo tutti i rifiuti il collegamento valido funziona ancora con la stessa revisione
  await useExisting(a, m, plUrl(good), rev);
  assert.equal((await h.momentData(a, m)).playlist.spotifyPlaylistId, good);
});
test("1c. lo stesso link due volte: nessuna seconda scrittura", async () => {
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const pid = seed([tid(1)]);
  const first = await useExisting(a, m, plUrl(pid));
  const stamp = async () => (await a.moment(m.id).get()).updateTime.toMillis();
  const stateStamp = async () => (await a.moment(m.id).collection("playlistState").doc("sync").get()).updateTime.toMillis();
  const [t0, s0, rev0] = [await stamp(), await stateStamp(), await revisionOf(a, m)];
  const again = await useExisting(a, m, `https://open.spotify.com/playlist/${pid}?si=zzz`, rev0);
  assert.equal(await stamp(), t0);
  assert.equal(await stateStamp(), s0);
  assert.equal(await revisionOf(a, m), rev0);
  assert.deepEqual(again, first, "stessa risposta");
});

test("2. pubblicare un momento con playlist esistente non crea playlist nuove", async () => {
  const a = await h.activity();
  const draft = await draftMoment(a, { maxPerPerson: null });
  const pid = seed();
  const created = fake.count("createPlaylist");
  await useExisting(a, draft, plUrl(pid)); // vale anche in bozza
  const linked = await h.momentData(a, draft);
  assert.equal(linked.status, "draft");
  assert.equal(linked.playlist.source, "existing");
  await h.admin(ADMIN, a.id, { action: "publish", momentId: draft.id, requestId: rid(), expectedRevision: linked.revision });
  const published = await h.momentData(a, draft);
  assert.equal(published.status, "published");
  assert.equal(published.playlist.spotifyPlaylistId, pid);
  assert.equal(published.playlist.source, "existing");
  assert.equal(fake.count("createPlaylist"), created, "createPlaylist mai chiamato");
});

test("3. sync su playlist esistente: aggiunge le proposte, non rinomina, non tocca i brani seminati né quelli del link", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10), tid(11)] });
  const updates = fake.count("updatePlaylist");
  await h.propose(TEEN, a, m, reg, tid(1));
  const already = await h.propose(TEEN, a, m, reg, tid(10)); // c'era già
  assert.equal(already.alreadyInPlaylist, true);
  fake.externalAdd(pid, tid(12)); // aggiunto da un collaboratore col link
  const r = await h.runSync(a, m);
  assert.equal(r.state, "ok");
  sameSet(fake.remote(pid), [tid(10), tid(11), tid(12), tid(1)]);
  assert.deepEqual(await managed(a, m), [tid(1)], "il brano che c'era già non diventa dell'app");
  // il titolo del momento cambia: la playlist esistente non si rinomina
  await a.moment(m.id).update({ title: "Nuovo nome del momento" });
  await setState(a, m, { desiredRevision: 500, syncState: "pending" });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.equal(fake.playlists.get(pid).name, "Galà esistente");
  assert.equal(fake.count("updatePlaylist"), updates, "updatePlaylist mai chiamato");
  // togliere la proposta di un brano che c'era già: resta su Spotify
  await withdraw(TEEN, a, m, reg, tid(10));
  assert.equal((await h.runSync(a, m)).state, "ok");
  sameSet(fake.remote(pid), [tid(10), tid(11), tid(12), tid(1)]);
  // togliere un brano aggiunto dall'app: sparisce da Spotify, il resto resta
  await withdraw(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  sameSet(fake.remote(pid), [tid(10), tid(11), tid(12)]);
  assert.deepEqual(await managed(a, m), []);
  assert.equal(fake.count("updatePlaylist"), updates);
});

test("4. tetto: l'esenzione vale solo per i brani messi col link; quelli messi dal sito consumano il tetto", async () => {
  const { a, m, reg, regs, pid } = await setupExisting({ maxPerPerson: 2, trackIds: [tid(10)], who: [TEEN, TEEN2] });
  const reg2 = regs[TEEN2.uid];
  // un altro ragazzo mette un brano dal sito: per chi viene dopo NON è "del link"
  await h.propose(TEEN2, a, m, reg2, tid(5));
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, reg, tid(2));
  const seeded = await h.propose(TEEN, a, m, reg, tid(10));
  assert.equal(seeded.alreadyInPlaylist, true);
  assert.equal((await h.entry(a, m, `${reg}__${tid(10)}`)).capExempt, true);
  assert.ok(!(await h.entry(a, m, `${reg}__${tid(1)}`)).capExempt);
  assert.equal((await h.song(a, m, tid(10))).supporters, 1, "il sostenitore viene contato");
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.usage[0].used, 2, "il brano del link non consuma il tetto");
  await h.denied(h.propose(TEEN, a, m, reg, tid(3)), "resource-exhausted", "cap_reached");
  await h.denied(h.propose(TEEN, a, m, reg, tid(5)), "resource-exhausted", "cap_reached"); // dal sito: paga
  await h.runSync(a, m);
  assert.equal(fake.remote(pid).filter((t) => t === tid(10)).length, 1, "su Spotify una copia sola");
});
test("E. A propone un brano dal sito (paga), B propone lo stesso: B consuma il tetto, +1 normale", async () => {
  const { a, m, reg, regs } = await setupExisting({ maxPerPerson: 1, who: [TEEN, TEEN2] });
  const reg2 = regs[TEEN2.uid];
  await h.propose(TEEN, a, m, reg, tid(5));
  const second = await h.propose(TEEN2, a, m, reg2, tid(5));
  assert.ok(!second.alreadyInPlaylist);
  assert.ok(!(await h.entry(a, m, `${reg2}__${tid(5)}`)).capExempt);
  assert.equal((await h.song(a, m, tid(5))).supporters, 2);
  assert.equal((await ctxMoment(TEEN2, a, m)).playlistView.usage[0].used, 1);
  await h.denied(h.propose(TEEN2, a, m, reg2, tid(6)), "resource-exhausted", "cap_reached");
});
test("5. vista dei ragazzi: tutta la playlist di Spotify, nell'ordine di Spotify, senza chi ha aggiunto i brani; Gestisci segna fromLink", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10), tid(11)] });
  await h.propose(TEEN, a, m, reg, tid(1)); // ancora non sincronizzata
  // lettura remota in cache: poi un collaboratore aggiunge col link e la cache scade
  await kidsSongs(TEEN, a, m);
  fake.externalAdd(pid, tid(12));
  h.setTime(new Date(h.NOW.getTime() + 11 * 60 * 1000).toISOString());
  const songs = await kidsSongs(TEEN, a, m);
  // ordine: quello di Spotify, poi i brani dell'app non ancora sincronizzati
  assert.deepEqual(songs.map((s) => s.trackId), [tid(10), tid(11), tid(12), tid(1)]);
  for (const s of songs) {
    assert.ok(s.title && Array.isArray(s.artists) && s.artists.length, `titolo e artisti: ${s.trackId}`);
    assert.deepEqual(Object.keys(s).filter((k) => /added|adder|uid|userId|displayName|ownerUids|owner/iu.test(k)), [], "nessun campo con chi ha aggiunto");
  }
  // `mine` porta solo le iscrizioni di chi guarda (servono a "Tua" e "Togli"): nessun altro id.
  for (const s of songs) for (const id of s.mine || []) assert.equal(id, reg, `mine solo con l'iscrizione di chi guarda: ${s.trackId}`);
  const text = JSON.stringify(songs.map(({ mine, ...rest }) => rest));
  for (const secret of [ADMIN.uid, TEEN.uid, TEEN2.uid, "added_by", "Persona sintetica", fake.account.id]) assert.ok(!text.includes(secret), `non deve comparire ${secret}`);
  // vista Gestisci dopo la sync: i brani del link sono fromLink, quello dell'app no
  assert.equal((await h.runSync(a, m)).state, "ok");
  const manage = await manageOf(a, m);
  const byId = new Map(manage.songs.map((s) => [s.trackId, s]));
  for (const id of [tid(10), tid(11), tid(12)]) assert.equal(byId.get(id)?.fromLink, true, `fromLink su ${id}`);
  assert.ok(byId.get(tid(1)), "la proposta dell'app c'è");
  assert.ok(!byId.get(tid(1)).fromLink, "quella dell'app non è fromLink");
});

test("6. useNewPlaylist: torna a created e chiuso; da pubblicato ne crea una nuova; i brani già messi restano nella vecchia", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  sameSet(fake.remote(pid), [tid(10), tid(1)]);
  const created = fake.count("createPlaylist");
  await useNew(a, m);
  assert.equal(fake.count("createPlaylist"), created + 1, "momento pubblicato: playlist nuova subito");
  const data = await h.momentData(a, m);
  assert.equal(data.playlist.source, "created");
  assert.equal(data.playlist.openToParticipants, false);
  assert.ok(!data.playlist.existingName, "existingName tolto");
  assert.notEqual(data.playlist.spotifyPlaylistId, pid);
  assert.match(data.playlist.spotifyPlaylistId, /^PL\d+$/);
  assert.equal(data.playlist.spotifyUrl, plUrl(data.playlist.spotifyPlaylistId));
  sameSet(fake.remote(pid), [tid(10), tid(1)]); // la vecchia non si tocca
  // nella nuova la sync aggiunge le proposte dell'app (ma non i brani del link)
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.deepEqual(fake.remote(data.playlist.spotifyPlaylistId), [tid(1)]);
  sameSet(fake.remote(pid), [tid(10), tid(1)]);
  // useNewPlaylist su una playlist già "created": rifiutato
  // FORMA DA CONFERMARE: codice dell'errore (la spec dice solo "solo con source existing")
  await h.denied(useNew(a, m), ["failed-precondition", "invalid-argument"]);
});
test("6b. useNewPlaylist in bozza: niente creazione, la crea la pubblicazione", async () => {
  const a = await h.activity();
  const draft = await draftMoment(a, { maxPerPerson: null });
  const pid = seed();
  await useExisting(a, draft, plUrl(pid));
  const created = fake.count("createPlaylist");
  await useNew(a, draft);
  const data = await h.momentData(a, draft);
  assert.equal(data.playlist.source, "created");
  assert.equal(data.playlist.openToParticipants, false);
  assert.ok(!data.playlist.spotifyPlaylistId);
  assert.equal(fake.count("createPlaylist"), created, "in bozza non crea niente");
  await h.admin(ADMIN, a.id, { action: "publish", momentId: draft.id, requestId: rid(), expectedRevision: data.revision });
  assert.equal(fake.count("createPlaylist"), created + 1);
  assert.match((await h.momentData(a, draft)).playlist.spotifyPlaylistId, /^PL\d+$/);
});

test("7. regressione, source created: la sync rinomina ancora la playlist e non c'è nessun brano remoto in vista", async () => {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const reg = await h.enroll(a, TEEN);
  const pid = (await h.momentData(a, m)).playlist.spotifyPlaylistId;
  assert.ok(!(await h.momentData(a, m)).playlist.source || (await h.momentData(a, m)).playlist.source === "created");
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.runSync(a, m);
  await a.moment(m.id).update({ title: "Nuovo nome" });
  await setState(a, m, { desiredRevision: 50, syncState: "pending" });
  const updates = fake.count("updatePlaylist");
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.equal(fake.playlists.get(pid).name, "Nuovo nome");
  assert.equal(fake.count("updatePlaylist"), updates + 1);
  // un brano aggiunto a mano su una playlist creata dall'app non entra nella vista dei ragazzi
  fake.externalAdd(pid, tid(19));
  h.setTime(new Date(h.NOW.getTime() + 11 * 60 * 1000).toISOString());
  const songs = await kidsSongs(TEEN, a, m);
  assert.deepEqual(songs.map((s) => s.trackId), [tid(1)], "vista di sempre");
  // documento già salvato prima del campo `source`: vale created
  const { FieldValue } = h.require("firebase-admin/firestore");
  await a.moment(m.id).update({ "playlist.source": FieldValue.delete() });
  await a.moment(m.id).update({ title: "Ancora un altro" });
  await setState(a, m, { desiredRevision: 60, syncState: "pending" });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.equal(fake.playlists.get(pid).name, "Ancora un altro", "senza source = created");
});

test("8. cambio account con playlist esistente: sync bloccata, useExistingPlaylist con una playlist del nuovo account la sblocca", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  // nuovo account Spotify collegato
  await h.seedConnection({ epoch: 2, accountId: "acct-2", accountName: "Altro account" });
  await setState(a, m, { desiredRevision: 900, syncState: "pending" });
  const blocked = await h.runSync(a, m);
  assert.deepEqual([blocked.state, blocked.error], ["blocked", "account_changed"]);
  const before = [...fake.remote(pid)];
  // la playlist di prima (di acct-1) non è più valida per il nuovo account
  await h.denied(useExisting(a, m, plUrl(pid)), "failed-precondition", "playlist_not_owned");
  // una playlist del nuovo account sblocca
  const mine = plid();
  fake.seedExistingPlaylist({ id: mine, ownerId: "acct-2", name: "Del nuovo account", trackIds: [tid(20)] });
  await useExisting(a, m, plUrl(mine));
  const data = await h.momentData(a, m);
  assert.equal(data.playlist.accountId, "acct-2");
  assert.equal(data.playlist.spotifyPlaylistId, mine);
  const ok = await h.runSync(a, m);
  assert.equal(ok.state, "ok", JSON.stringify(ok));
  sameSet(fake.remote(mine), [tid(20), tid(1)]);
  sameSet(fake.remote(pid), before); // la vecchia non si tocca
  const state = await h.stateData(a, m);
  assert.notEqual(state.syncState, "blocked");
  assert.ok(!state.syncError);
});

test("A. useNewPlaylist con lease occupata o integrazione scaduta fallisce; il nuovo tentativo con requestId nuova completa la creazione", async () => {
  const { a, m, pid } = await setupExisting({ trackIds: [tid(10)] });
  const lock = a.moment(m.id).collection("syncLocks").doc("playlist");
  const created = fake.count("createPlaylist");
  await lock.set({ holder: "altro-worker", fence: 99, expiresAt: h.Timestamp.fromMillis(h.NOW.getTime() + 60000) });
  // FORMA DA CONFERMARE: codice dell'errore con lease occupata (basta che fallisca e non sia not_existing)
  await assert.rejects(useNew(a, m), (e) => e.details?.reason !== "not_existing");
  await integRef().update({ status: "expired" });
  await lock.delete();
  await assert.rejects(useNew(a, m), (e) => e.details?.reason !== "not_existing");
  assert.equal(fake.count("createPlaylist"), created, "nessuna playlist creata nei tentativi falliti");
  await integRef().update({ status: "connected" });
  await useNew(a, m); // requestId nuova (useNew la genera ogni volta)
  const data = await h.momentData(a, m);
  assert.equal(data.playlist.source, "created");
  assert.equal(data.playlist.openToParticipants, false);
  assert.notEqual(data.playlist.spotifyPlaylistId, pid);
  assert.match(data.playlist.spotifyPlaylistId, /^PL\d+$/);
  assert.equal(fake.count("createPlaylist"), created + 1);
});

test("B. cache remota vecchia: dopo un ritiro la riproposta entro il TTL consuma il tetto e la vista non mostra il brano", async () => {
  const { a, m, reg } = await setupExisting({ maxPerPerson: 1, trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok((await kidsSongs(TEEN, a, m)).some((s) => s.trackId === tid(1)), "cache calda con il brano");
  await withdraw(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok(!(await kidsSongs(TEEN, a, m)).some((s) => s.trackId === tid(1)), "subito dopo il ritiro non compare");
  const again = await h.propose(TEEN, a, m, reg, tid(1)); // entro 10 minuti
  assert.ok(!again.alreadyInPlaylist);
  assert.ok(!(await h.entry(a, m, `${reg}__${tid(1)}`)).capExempt);
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.usage[0].used, 1);
  await h.denied(h.propose(TEEN, a, m, reg, tid(2)), "resource-exhausted", "cap_reached");
});

test("C. un dirigente rimuove un brano dell'app: dopo la sync la vista dei ragazzi (entro il TTL) non lo mostra", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok((await kidsSongs(TEEN, a, m)).some((s) => s.trackId === tid(1)));
  await h.moderate(a, m, "remove", tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok(!fake.remote(pid).includes(tid(1)));
  const ids = (await kidsSongs(TEEN, a, m)).map((s) => s.trackId);
  assert.ok(!ids.includes(tid(1)), "rimosso: non compare");
  assert.ok(ids.includes(tid(10)), "il brano del link resta");
});

test("D. brano del link votato solo da entries esenti: tolto dal link la sync non lo rimette, supporters resta il totale", async () => {
  const { a, m, reg, regs, pid } = await setupExisting({ trackIds: [tid(10)], who: [TEEN, TEEN2] });
  await h.propose(TEEN, a, m, reg, tid(10));
  await h.propose(TEEN2, a, m, regs[TEEN2.uid], tid(10));
  assert.equal((await h.song(a, m, tid(10))).supporters, 2, "totale dei voti");
  fake.externalRemove(pid, tid(10));
  h.setTime(new Date(h.NOW.getTime() + 11 * 60 * 1000).toISOString());
  await setState(a, m, { desiredRevision: 700, syncState: "pending" });
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok(!fake.remote(pid).includes(tid(10)), "non rimesso: in playlist solo con un sostenitore non esente");
  assert.deepEqual(await managed(a, m), []);
  assert.equal((await h.song(a, m, tid(10))).supporters, 2, "supporters resta il totale dei voti");
});

test("F. parse del link: forme non ammesse sono invalid-argument, gli spazi attorno si tagliano", async () => {
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const rev = await revisionOf(a, m);
  const pid = seed();
  const getPlaylistBefore = fake.count("getPlaylist"); // il contatore vale per tutto il file
  const bad = [
    `http://open.spotify.com/playlist/${pid}`,
    `https://open.spotify.com/user/x/playlist/${pid}`,
    `https://open.spotify.com/playlist/${pid.slice(0, 21)}`,
    `https://open.spotify.com/playlist/${pid}A`,
    `spotify:playlist:${pid.slice(0, 21)}`,
    `spotify:playlist:${pid}A`,
    `https://open.spotify.com/play list/${pid}`,
    `https://open.spotify.com/playlist/${pid.slice(0, 10)} ${pid.slice(10)}`,
    `spotify:playlist: ${pid}`,
    `https://open.spotify.com/playlist/${pid.slice(0, 21)}\u00e9`,
    `https://open.spotify.com/playlist/${pid.slice(0, 21)}\uff21`,
    `https://open.spotify.com/playlist/${pid}?si=abc#frag`,
    `javascript:alert(1)//open.spotify.com/playlist/${pid}`,
    `javascript:alert(1)`,
  ];
  for (const link of bad) await h.denied(useExisting(a, m, link, rev), "invalid-argument");
  assert.equal(fake.count("getPlaylist") - getPlaylistBefore, 0, "nessuna chiamata a Spotify per link non validi");
  assert.equal(await revisionOf(a, m), rev);
  // FORMA DA CONFERMARE: l'implementazione taglia gli spazi attorno al link (richiesta del coordinatore)
  await useExisting(a, m, `  https://open.spotify.com/playlist/${pid}?si=abc \n`, rev);
  assert.equal((await h.momentData(a, m)).playlist.spotifyPlaylistId, pid);
});

test("G. Gestisci: toSync è 0 dopo una sync riuscita anche con la cache remota vecchia", async () => {
  const { a, m, reg } = await setupExisting({ trackIds: [tid(10)] });
  await manageOf(a, m); // scalda la cache remota (senza il brano nuovo)
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  const view = await manageOf(a, m); // entro il TTL
  assert.equal(view.sync.toSync, 0);
});

const reconcile = (a, reg) => h.lib.reconcileMomentRegistration(db, { stakeId: h.stakeId, activityId: a.id, registrationId: reg }, h.clock);

test("H. brano del link votato solo da 3 esenti: Gestisci lo mostra in playlist con i nomi, la vista ragazzi con il conteggio", async () => {
  const { a, m, reg, regs, pid } = await setupExisting({ trackIds: [tid(10)], who: [TEEN, TEEN2, TEEN3] });
  for (const [who, r] of [[TEEN, reg], [TEEN2, regs[TEEN2.uid]], [TEEN3, regs[TEEN3.uid]]]) await h.propose(who, a, m, r, tid(10));
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  const song = (await manageOf(a, m)).songs.find((s) => s.trackId === tid(10));
  assert.equal(song.inPlaylist, true);
  assert.equal(song.fromLink, true);
  assert.equal(song.supporters, 3);
  assert.equal(song.supporterList.length, 3);
  assert.ok(song.supporterList.every((x) => x.displayName));
  const rows = await kidsSongs(TEEN, a, m);
  assert.equal(rows.find((s) => s.trackId === tid(10)).supporters, 3, "stesso campo delle altre righe");
  assert.equal(rows.find((s) => s.trackId === tid(1)).supporters, 1);
  assert.ok(fake.remote(pid).includes(tid(10)));
});

test("I. tre proposeSong in parallelo sullo stesso brano del link: tutte esenti, usage.used resta 0", async () => {
  const { a, m, reg, regs } = await setupExisting({ maxPerPerson: 1, trackIds: [tid(10)], who: [TEEN, TEEN2, TEEN3] });
  const who = [[TEEN, reg], [TEEN2, regs[TEEN2.uid]], [TEEN3, regs[TEEN3.uid]]];
  const results = await Promise.all(who.map(([u, r]) => h.propose(u, a, m, r, tid(10))));
  for (const res of results) assert.equal(res.alreadyInPlaylist, true);
  for (const [u, r] of who) {
    assert.equal((await h.entry(a, m, `${r}__${tid(10)}`)).capExempt, true);
    assert.equal((await ctxMoment(u, a, m)).playlistView.usage[0].used, 0);
  }
  assert.equal((await h.song(a, m, tid(10))).supporters, 3);
  // il posto è ancora libero per un brano nuovo
  await h.propose(TEEN, a, m, reg, tid(1));
});

test("J. documento senza payingSupporters (momento created): moderazione, ritiro e riconciliatore restano coerenti", async () => {
  h.setTime(h.NOW.toISOString());
  const a = await h.activity();
  const m = await h.playlistMoment(a, { maxPerPerson: null });
  const reg = await h.enroll(a, TEEN);
  const reg2 = await h.enroll(a, TEEN2);
  const pid = (await h.momentData(a, m)).playlist.spotifyPlaylistId;
  const { FieldValue } = h.require("firebase-admin/firestore");
  const songRef = a.moment(m.id).collection("songs").doc(tid(1));
  const legacy = () => songRef.update({ payingSupporters: FieldValue.delete() });
  const expectSong = async (n, inPl, step) => {
    const s = await h.song(a, m, tid(1));
    assert.equal(s.supporters, n, `${step}: supporters`);
    assert.equal(s.payingSupporters, n, `${step}: payingSupporters`);
    assert.equal(s.inPlaylist, inPl, `${step}: inPlaylist`);
  };
  await h.propose(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN2, a, m, reg2, tid(1));
  await expectSong(2, true, "partenza");
  // un brano `auto` non si rifiuta: Rimuovi e Ripristina (reject vale solo per `pending`)
  await legacy();
  await h.moderate(a, m, "remove", tid(1));
  await expectSong(0, false, "remove");
  await h.moderate(a, m, "restore", tid(1));
  await expectSong(2, true, "restore");
  await legacy();
  await withdraw(TEEN, a, m, reg, tid(1));
  await expectSong(1, true, "withdraw di uno");
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok(fake.remote(pid).includes(tid(1)), "finché c'è un sostenitore resta in playlist");
  await legacy();
  await a.ref.collection("registrations").doc(reg2).update({ registrationStatus: "cancelled" });
  await reconcile(a, reg2);
  await expectSong(0, false, "iscrizione disattivata");
  await h.runSync(a, m);
  assert.ok(!fake.remote(pid).includes(tid(1)));
  await legacy();
  await a.ref.collection("registrations").doc(reg2).update({ registrationStatus: "confirmed" });
  await reconcile(a, reg2);
  await expectSong(1, true, "iscrizione riattivata");
});

test("K. la sync toglie un brano e poi fallisce: la vista ragazzi con cache calda non lo mostra più", async () => {
  const { a, m, reg, pid } = await setupExisting({ trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(1));
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok((await kidsSongs(TEEN, a, m)).some((s) => s.trackId === tid(1)), "cache calda con il brano");
  await withdraw(TEEN, a, m, reg, tid(1));
  await h.propose(TEEN, a, m, reg, tid(3));
  fake.fail("addItems", new h.SpotifyError("unavailable")); // la remove è già andata
  const r = await h.runSync(a, m);
  assert.equal(r.state, "retry");
  assert.ok(!fake.remote(pid).includes(tid(1)), "la remove è andata a buon fine");
  const ids = (await kidsSongs(TEEN, a, m)).map((s) => s.trackId);
  assert.ok(!ids.includes(tid(1)), "tolto dalla vista");
});

test("L. undoWithdraw di una entry esente su un brano tolto dal link: resta esente e la sync non lo aggiunge", async () => {
  const { a, m, reg, pid } = await setupExisting({ maxPerPerson: 1, trackIds: [tid(10)] });
  await h.propose(TEEN, a, m, reg, tid(10));
  const wid = rid();
  await h.participate(TEEN, a.id, { action: "withdrawSong", momentId: m.id, registrationId: reg, entryId: `${reg}__${tid(10)}`, requestId: wid });
  fake.externalRemove(pid, tid(10));
  h.setTime(new Date(h.NOW.getTime() + 11 * 60 * 1000).toISOString());
  const back = await h.participate(TEEN, a.id, { action: "undoWithdraw", momentId: m.id, registrationId: reg, undoOf: wid, requestId: rid() });
  assert.equal(back.entry.status, "active");
  const entry = await h.entry(a, m, `${reg}__${tid(10)}`);
  assert.equal(entry.capExempt, true, "resta esente");
  assert.equal((await ctxMoment(TEEN, a, m)).playlistView.usage[0].used, 0);
  assert.equal((await h.runSync(a, m)).state, "ok");
  assert.ok(!fake.remote(pid).includes(tid(10)), "nessuna aggiunta su Spotify");
});
