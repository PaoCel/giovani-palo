import test from "node:test";
import assert from "node:assert/strict";
import {
  canApplyUndo,
  capState,
  countMyEntries,
  createIntentStore,
  groupMyEntries,
  inverseSongAction,
  isSpotifyAuthorizeUrl,
  isUncertainFailure,
  mosaicCovers,
  otherTheme,
  pageContextKey,
  formatTotalDuration,
  proposalOutcome,
  readPlaylistTheme,
  readSpotifyReturn,
  safeAdminReturn,
  safeCoverUrl,
  safePlaylistUrl,
  trackUrl,
  undoAction,
  writePlaylistTheme,
  writeSpotifyReturn,
} from "../src/utils/playlistLogic.ts";

// Logica pura della playlist Spotify (docs/PLAYLIST_SPOTIFY.md).
// Comando: node --test tests/playlistLogic.test.mjs

const entry = (over) => ({
  entryId: "e", registrationId: "A", kind: "track", trackId: "t", title: "T",
  artists: [], explicit: false, decision: "auto", inPlaylist: true,
  requestState: null, matchedTrackId: null, matchedTitle: null, revision: 1,
  spotifyUrl: null, cover: null, ...over,
});
const memory = () => {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => void data.set(k, v),
  };
};

test("proposte proprie: gruppi per stato, solo della persona scelta", () => {
  const entries = [
    entry({ entryId: "1" }),
    entry({ entryId: "2", decision: "pending", inPlaylist: false }),
    entry({ entryId: "3", decision: "rejected", inPlaylist: false }),
    entry({ entryId: "4", decision: "removed", inPlaylist: false }),
    entry({ entryId: "5", kind: "request", trackId: null, decision: null, inPlaylist: false, requestState: "open" }),
    entry({ entryId: "6", registrationId: "B" }),
  ];
  const groups = groupMyEntries(entries, "A");
  assert.deepEqual(groups.map((g) => g.key), ["playlist", "pending", "requests", "rejected", "removed"]);
  assert.deepEqual(groups.map((g) => g.entries.map((e) => e.entryId)), [["1"], ["2"], ["5"], ["3"], ["4"]]);
  assert.equal(countMyEntries(entries, "A"), 5);
  assert.equal(countMyEntries(entries, "B"), 1);
  assert.deepEqual(groupMyEntries(entries, "Z"), []);
});

test("tetto: etichetta, raggiunto, nessun limite, persona sconosciuta", () => {
  const view = { maxPerPerson: 5, usage: [
    { registrationId: "A", used: 2, limit: 5 },
    { registrationId: "B", used: 5, limit: 5 },
    { registrationId: "C", used: 40, limit: null },
  ] };
  assert.deepEqual(capState(view, "A"), { used: 2, limit: 5, reached: false, label: "2 di 5" });
  assert.equal(capState(view, "B").reached, true);
  assert.deepEqual(capState(view, "C"), { used: 40, limit: null, reached: false, label: null });
  assert.equal(capState(view, "Z").label, "0 di 5");
  assert.equal(capState(null, "A").reached, false);
});

test("tema: scuro di default, scelta salvata, archivio rotto", () => {
  const storage = memory();
  assert.equal(readPlaylistTheme(storage), "dark");
  assert.equal(readPlaylistTheme(null), "dark");
  assert.equal(writePlaylistTheme(storage, "light"), true);
  assert.equal(readPlaylistTheme(storage), "light");
  writePlaylistTheme(storage, otherTheme("light"));
  assert.equal(readPlaylistTheme(storage), "dark");
  storage.setItem("gugd.playlist.theme", "rosa");
  assert.equal(readPlaylistTheme(storage), "dark");
  const broken = { getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } };
  assert.equal(readPlaylistTheme(broken), "dark");
  assert.equal(writePlaylistTheme(broken, "light"), false);
});

test("annulla: legato all'iscrizione che ha ricevuto la canzone e al contesto", () => {
  const page = pageContextKey({ uid: "u1", stakeId: "s", activityId: "a", momentId: "m" });
  const receipt = { pageKey: page, registrationId: "A", kind: "propose", undoOf: "req-1" };
  // Cambio persona (A → B): la ricevuta resta di A.
  assert.equal(canApplyUndo(receipt, page), true);
  assert.equal(receipt.registrationId, "A");
  // Altro account, palo, attività o momento: si scarta.
  for (const other of [
    { uid: "u2", stakeId: "s", activityId: "a", momentId: "m" },
    { uid: "u1", stakeId: "s2", activityId: "a", momentId: "m" },
    { uid: "u1", stakeId: "s", activityId: "a2", momentId: "m" },
    { uid: "u1", stakeId: "s", activityId: "a", momentId: "m2" },
  ])
    assert.equal(canApplyUndo(receipt, pageContextKey(other)), false);
  assert.equal(undoAction("propose"), "undoPropose");
  assert.equal(undoAction("withdraw"), "undoWithdraw");
});

test("ritenti: stessa requestId finché l'esito è incerto", () => {
  let n = 0;
  const store = createIntentStore(() => `id-${++n}`);
  assert.equal(store.idFor("propose|A|t"), "id-1");
  assert.equal(store.idFor("propose|A|t"), "id-1");
  assert.equal(store.idFor("propose|B|t"), "id-2");
  store.settle("propose|A|t");
  assert.equal(store.idFor("propose|A|t"), "id-3");
  assert.equal(isUncertainFailure("functions/deadline-exceeded"), true);
  assert.equal(isUncertainFailure("functions/failed-precondition"), false);
});

test("proposta: esito per il toast", () => {
  assert.equal(proposalOutcome({ kind: "request", decision: null, inPlaylist: false }), "request");
  assert.equal(proposalOutcome({ kind: "track", decision: "pending", inPlaylist: false }), "pending");
  assert.equal(proposalOutcome({ kind: "track", decision: "auto", inPlaylist: true }), "added");
});

test("link e copertine: solo indirizzi di Spotify, costruiti dall'id", () => {
  assert.equal(trackUrl("abc"), "https://open.spotify.com/track/abc");
  assert.equal(trackUrl("a/b?c"), "https://open.spotify.com/track/a%2Fb%3Fc");
  assert.equal(safePlaylistUrl("https://open.spotify.com/playlist/xyz"), "https://open.spotify.com/playlist/xyz");
  for (const bad of ["http://open.spotify.com/p", "https://evil.example/p", "javascript:alert(1)", "", null])
    assert.equal(safePlaylistUrl(bad), null);
  assert.equal(safeCoverUrl("https://i.scdn.co/image/x"), "https://i.scdn.co/image/x");
  assert.equal(safeCoverUrl("javascript:x"), null);
  assert.equal(safeCoverUrl("https://evil.example/x.jpg"), null);
  assert.equal(safeCoverUrl("http://i.scdn.co/image/x"), null);
  assert.equal(safeCoverUrl("http://127.0.0.1:8790/img/a.svg"), null);
  assert.equal(safeCoverUrl("http://127.0.0.1:8790/img/a.svg", true), "http://127.0.0.1:8790/img/a.svg");
  assert.equal(safeCoverUrl("http://localhost:8790/img/a.svg", true), null);
  assert.equal(isSpotifyAuthorizeUrl("https://accounts.spotify.com/authorize?x=1"), true);
  assert.equal(isSpotifyAuthorizeUrl("https://accounts.spotify.com.evil.io/a"), false);
  assert.equal(isSpotifyAuthorizeUrl("http://127.0.0.1:8790/authorize"), false);
  assert.equal(isSpotifyAuthorizeUrl("http://127.0.0.1:8790/authorize", true), true);
  assert.equal(isSpotifyAuthorizeUrl("http://localhost:8790/authorize", true), false);
});

test("mosaico: quattro album diversi, altrimenti la prima copertina da sola", () => {
  const c = (id) => ({ small: null, large: `https://i.scdn.co/${id}` });
  assert.deepEqual(mosaicCovers([{ cover: c("a") }, { cover: null }]), [c("a")]);
  assert.deepEqual(mosaicCovers(Array.from({ length: 9 }, () => ({ cover: c("a") }))), [c("a")]);
  assert.deepEqual(mosaicCovers([]), [null]);
  assert.deepEqual(
    mosaicCovers(["a", "a", "b", "c", "b", "d", "e"].map((id) => ({ cover: c(id) }))),
    [c("a"), c("b"), c("c"), c("d")],
  );
});

test("durata totale: minuti arrotondati, ore sopra i 60", () => {
  assert.equal(formatTotalDuration([]), null);
  assert.equal(formatTotalDuration([null, undefined]), null);
  assert.equal(formatTotalDuration([200_000, 190_000]), "7 min");
  assert.equal(formatTotalDuration([10_000]), "1 min");
  assert.equal(formatTotalDuration([65 * 60_000]), "1 h 5 min");
  assert.equal(formatTotalDuration([120 * 60_000]), "2 h");
});

test("ritorno da Spotify: solo indirizzi admin, legato allo state, scade", () => {
  assert.equal(safeAdminReturn("/admin/events/abc?tab=program"), "/admin/events/abc?tab=program");
  assert.equal(safeAdminReturn("/admin"), "/admin");
  for (const bad of ["https://evil.example", "//evil.example", "/me", "/admin/../x", "/admin?next=http://x", "javascript:x", 5])
    assert.equal(safeAdminReturn(bad), null);
  const storage = memory();
  assert.equal(writeSpotifyReturn(storage, "S1", "/admin/events/abc?tab=program", 1000), true);
  assert.equal(writeSpotifyReturn(storage, "S1", "https://evil.example", 1000), false);
  assert.equal(readSpotifyReturn(storage, "S1", 2000), "/admin/events/abc?tab=program");
  assert.equal(readSpotifyReturn(storage, "ALTRO", 2000), null);
  assert.equal(readSpotifyReturn(storage, "S1", 1000 + 16 * 60 * 1000), null);
  assert.equal(readSpotifyReturn(null, "S1", 2000), null);
});

test("azioni dei dirigenti: l'inverso riporta com'era", () => {
  assert.equal(inverseSongAction("approve", "pending"), "backToPending");
  assert.equal(inverseSongAction("reject", "pending"), "backToPending");
  assert.equal(inverseSongAction("remove", "approved"), "restore");
  assert.equal(inverseSongAction("restore", "removed"), "remove");
  assert.equal(inverseSongAction("backToPending", "rejected"), "reject");
  assert.equal(inverseSongAction("backToPending", "approved"), "approve");
});
