// Pure rules of the playlist moment: no Firebase, no Spotify.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const core = require("../lib/playlistCore.js");
const momentsCore = require("../lib/momentsCore.js");
const { isAtLeastAge } = require("../lib/adultAge.js");
const T = "T000000000000000000001";
const base = { stakeId: "s", activityId: "a", momentId: "m" };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("id deterministici: stesso input, stesso documento", () => {
  assert.equal(core.entryId("user_x", T), `user_x__${T}`);
  assert.equal(core.requestEntryId("user_x", "req-1"), core.requestEntryId("user_x", "req-1"));
  assert.notEqual(core.requestEntryId("user_x", "req-1"), core.requestEntryId("user_x", "req-2"));
  assert.equal(core.reportId(T, "u1"), `${T}__u1`);
});
test("in playlist solo con decisione auto/approved e sostenitori", () => {
  for (const [decision, supporters, expected] of [["auto", 1, true], ["approved", 2, true], ["auto", 0, false], ["pending", 3, false], ["rejected", 3, false], ["removed", 1, false]])
    assert.equal(core.isInPlaylist({ decision, supporters }), expected, `${decision}/${supporters}`);
  assert.equal(core.isInPlaylist(null), false);
});
test("riproposta: removed/rejected tornano pending con decisionPrevious, mai in playlist", () => {
  assert.deepEqual(core.proposalOutcome(null, false), { decision: "auto", decisionPrevious: null, reproposed: false });
  assert.deepEqual(core.proposalOutcome(null, true), { decision: "pending", decisionPrevious: null, reproposed: false });
  for (const d of ["removed", "rejected"]) {
    const out = core.proposalOutcome({ decision: d }, false);
    assert.deepEqual(out, { decision: "pending", decisionPrevious: d, reproposed: true });
    assert.equal(core.isInPlaylist({ ...out, supporters: 1 }), false);
  }
  assert.equal(core.proposalOutcome({ decision: "pending" }, false).reproposed, false);
  assert.equal(core.proposalOutcome({ decision: "approved" }, true).decision, "approved");
});
test("transizioni admin e i loro inversi", () => {
  assert.equal(core.adminTransition("approve", { decision: "pending" }).decision, "approved");
  assert.equal(core.adminTransition("reject", { decision: "pending" }).decision, "rejected");
  assert.equal(core.adminTransition("backToPending", { decision: "rejected" }).decision, "pending");
  assert.equal(core.adminTransition("backToPending", { decision: "approved" }).decision, "pending");
  assert.equal(core.adminTransition("remove", { decision: "auto" }).decision, "removed");
  assert.equal(core.adminTransition("restore", { decision: "removed", decisionPrevious: "auto" }).decision, "auto");
  assert.equal(core.adminTransition("restore", { decision: "removed", decisionPrevious: null }).decision, "approved");
  for (const [action, decision] of [["approve", "auto"], ["reject", "approved"], ["remove", "pending"], ["restore", "approved"], ["backToPending", "auto"]])
    assert.equal(code(() => core.adminTransition(action, { decision })), "failed-precondition", `${action} da ${decision}`);
});
test("tetto: raggiunto solo con un limite e conta >=", () => {
  assert.equal(core.capReached(4, 5), false);
  assert.equal(core.capReached(5, 5), true);
  assert.equal(core.capReached(999, null), false);
});
test("diff sync: rimozioni solo dei gestiti, i brani a mano restano", () => {
  const d = core.computeSyncDiff({ desired: new Set(["a", "b"]), remote: new Set(["b", "c", "hand"]), managed: new Set(["b", "c", "gone"]) });
  assert.deepEqual(d.toAdd, ["a"]);
  assert.deepEqual(d.toRemove, ["c"]);
  assert.deepEqual(d.staleManaged, ["gone"]);
  assert.deepEqual(d.toClaim, []);
  assert.ok(!d.toRemove.includes("hand"));
});
test("diff sync: idempotente e brano desiderato già remoto viene preso in carico", () => {
  const d = core.computeSyncDiff({ desired: new Set(["a"]), remote: new Set(["a"]), managed: new Set() });
  assert.deepEqual([d.toAdd, d.toRemove, d.toClaim], [[], [], ["a"]]);
  const again = core.computeSyncDiff({ desired: new Set(["a"]), remote: new Set(["a"]), managed: new Set(["a"]) });
  assert.deepEqual([again.toAdd, again.toRemove, again.toClaim, again.staleManaged], [[], [], [], []]);
  assert.deepEqual(core.chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
test("età: data assente o non valida = sotto i 14; 14 compiuti ok", () => {
  const now = new Date("2030-06-15T10:00:00Z");
  assert.equal(isAtLeastAge("2016-06-15", 14, now), true);
  assert.equal(isAtLeastAge("2016-06-16", 14, now), false);
  for (const bad of [undefined, null, "", "2016-13-01", "2016-02-30", "x", 1990]) assert.equal(isAtLeastAge(bad, 14, now), false, String(bad));
  assert.equal(core.canSearchSongs({ profile: { birthDate: "2000-01-01" }, ownRegistration: null, now }), true);
  assert.equal(core.canSearchSongs({ profile: {}, ownRegistration: { birthDate: "2000-01-01" }, now }), true);
  assert.equal(core.canSearchSongs({ profile: { birthDate: "2020-01-01" }, ownRegistration: { birthDate: "2000-01-01" }, now }), false);
  assert.equal(core.canSearchSongs({ profile: { birthDate: "" }, ownRegistration: { birthDate: "2000-01-01" }, now }), true, "data vuota nel profilo: vale quella dell iscrizione");
  assert.equal(core.canSearchSongs({ profile: {}, ownRegistration: null, now }), false);
});
test("query di ricerca: normalizzata, 2-80 caratteri, niente controlli", () => {
  assert.equal(core.normalizeQuery("  ciao   mondo "), "ciao mondo");
  for (const bad of ["a", " a ", "x".repeat(81), "ab\u0000", 5, null]) assert.equal(code(() => core.normalizeQuery(bad)), "invalid-argument");
});
test("maxPerPerson: default 5, null senza limite, solo per playlist", () => {
  assert.equal(core.maxPerPersonField(undefined, "playlist"), 5);
  assert.equal(core.maxPerPersonField(null, "playlist"), null);
  assert.equal(core.maxPerPersonField(3, "playlist"), 3);
  for (const bad of [0, 51, 1.5, "3"]) assert.equal(code(() => core.maxPerPersonField(bad, "playlist")), "invalid-argument");
  assert.equal(code(() => core.maxPerPersonField(3, "info")), "invalid-argument");
  assert.equal(core.maxPerPersonField(undefined, "turni"), undefined);
});
test("momento playlist: campi validati dal core", () => {
  const f = momentsCore.parseMomentFields({ type: "playlist", title: "Playlist", startsAt: "2030-01-04T15:00:00+01:00" });
  assert.equal(f.type, "playlist");
  assert.equal(f.maxPerPerson, 5);
  assert.equal(f.capacity, null);
  assert.equal(momentsCore.parseMomentFields({ type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00", maxPerPerson: null }).maxPerPerson, null);
  assert.equal(code(() => momentsCore.parseMomentFields({ type: "playlist", title: "P", startsAt: "2030-01-04T15:00:00+01:00", capacity: 5 })), "invalid-argument");
  assert.equal(code(() => momentsCore.parseMomentFields({ type: "turni", title: "P", startsAt: "2030-01-04T15:00:00+01:00", capacity: 5, maxPerPerson: 2 })), "invalid-argument");
  const open = { type: "playlist", status: "published", visibleFromTs: { toMillis: () => 1 }, participation: { opensAtTs: { toMillis: () => 1 }, closesAtTs: { toMillis: () => 100 } } };
  assert.equal(momentsCore.isParticipationOpen(open, new Date(50)), true);
  assert.equal(momentsCore.isParticipationOpen(open, new Date(100)), false);
});
test("richieste: payload esatti, chiavi in più rifiutate", () => {
  const ok = momentsCore.parseMomentRequest({ action: "proposeSong", ...base, registrationId: "user_x", trackId: T, requestId: "r1" }, "participant");
  assert.equal(ok.playlist, true);
  assert.equal(code(() => momentsCore.parseMomentRequest({ action: "proposeSong", ...base, registrationId: "user_x", trackId: T, requestId: "r1", extra: 1 }, "participant")), "invalid-argument");
  assert.equal(code(() => momentsCore.parseMomentRequest({ action: "proposeSong", ...base, registrationId: "user_x", trackId: "short", requestId: "r1" }, "participant")), "invalid-argument");
  const undo = momentsCore.parseMomentRequest({ action: "undoPropose", ...base, registrationId: "user_x", undoOf: "r1", requestId: "r2" }, "participant");
  assert.equal(undo.undoOf, "r1");
  const req = momentsCore.parseMomentRequest({ action: "requestSong", ...base, registrationId: "user_x", title: "  Titolo ", artist: "Cantante", requestId: "r3" }, "participant");
  assert.equal(req.title, "Titolo");
  assert.equal(code(() => momentsCore.parseMomentRequest({ action: "approve", ...base, trackId: T, expectedRevision: null, requestId: "r" }, "admin")), "invalid-argument");
  assert.equal(momentsCore.parseMomentRequest({ action: "unmatchRequest", ...base, entryId: "e1", expectedRevision: 2, requestId: "r" }, "admin").playlist, true);
  assert.equal(code(() => momentsCore.parseMomentRequest({ action: "searchSongs", ...base, q: "x" }, "participant")), "invalid-argument");
  assert.equal(code(() => momentsCore.parseMomentRequest({ action: "searchSongs", ...base, q: "ciao", page: 2 }, "participant")), "invalid-argument");
});
test("marcatore della playlist: lega momento e creazione", () => {
  assert.ok(core.playlistDescription("mom1", "abcdef123456").includes("gugd:mom1:abcdef12"));
  assert.notEqual(core.playlistMarker("mom1", "aaaaaaaa1"), core.playlistMarker("mom1", "bbbbbbbb1"));
});
