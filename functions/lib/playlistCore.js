// Pure rules of the `playlist` moment: ids, decisions, cap, sync diff, request
// parsing. No I/O here: every function is unit-tested without Firebase.
// Contract: docs/PLAYLIST_SPOTIFY.md.
const { HttpsError } = require("firebase-functions/v2/https");
const { createHash } = require("node:crypto");
const { assertExactKeys, pathId, cleanLine } = require("./recordNight");
const { isAtLeastAge } = require("./adultAge");

const DEFAULT_MAX_PER_PERSON = 5;
const MAX_MAX_PER_PERSON = 50;
const MIN_SEARCH_AGE = 14;
const MAX_ACTIVE_REQUESTS = 30;
const MAX_REQUESTS_PER_HOUR_UNCAPPED = 10;
const MAX_PLAYLIST_SONGS = 1000;
const SEARCH_MIN_LENGTH = 2;
const SEARCH_MAX_LENGTH = 80;
const SEARCH_MAX_PAGE = 1; // at most 2 pages of 10
const REQUIRED_SCOPES = [
  "playlist-modify-private",
  "playlist-modify-public",
  "playlist-read-private",
];
const TRACK_ID = /^[A-Za-z0-9]{22}$/u;
const DECISIONS = ["auto", "pending", "approved", "rejected", "removed"];
const SONG_ADMIN_ACTIONS = [
  "approve",
  "backToPending",
  "reject",
  "remove",
  "restore",
];
const REQUEST_ADMIN_ACTIONS = [
  "matchRequest",
  "unmatchRequest",
  "dismissRequest",
  "reopenRequest",
];
const PLAYLIST_ADMIN_ACTIONS = [
  "manage",
  ...SONG_ADMIN_ACTIONS,
  ...REQUEST_ADMIN_ACTIONS,
  "setOpenToParticipants",
  "recreatePlaylist",
  "useExistingPlaylist",
  "useNewPlaylist",
  "searchSongs",
];
const PLAYLIST_PARTICIPANT_ACTIONS = [
  "searchSongs",
  "proposeSong",
  "requestSong",
  "withdrawSong",
  "undoWithdraw",
  "undoPropose",
  "reportSong",
  "unreportSong",
  "covers",
];

const PLAYLIST_ID = /^[A-Za-z0-9]{22}$/u;
const LINK_MAX_LENGTH = 300;
// Link of a playlist the account already has: https://open.spotify.com/playlist/{id}
// (also /intl-xx/ and ?si=...) or spotify:playlist:{id}. Returns the id.
function parsePlaylistLink(value) {
  const bad = () => new HttpsError("invalid-argument", "Incolla il link di una playlist di Spotify.", { reason: "invalid_link" });
  if (typeof value !== "string" || value.length > LINK_MAX_LENGTH) throw bad();
  // Only the spaces a copy and paste leaves around the link are dropped; the
  // rest must be one of the two canonical forms, ASCII only: no other host or
  // scheme, no /user/ paths, no fragment, nothing between the id and the query.
  const text = value.trim();
  const uri = /^spotify:playlist:([A-Za-z0-9]{22})$/.exec(text);
  const web = /^https:\/\/open\.spotify\.com\/(?:intl-[a-z]{2}(?:-[A-Za-z]{2})?\/)?playlist\/([A-Za-z0-9]{22})\/?(?:\?[A-Za-z0-9._~%=&-]*)?$/.exec(text);
  const id = uri?.[1] || web?.[1];
  if (!id || !PLAYLIST_ID.test(id)) throw bad();
  return id;
}
const playlistUrlOf = (id) => `https://open.spotify.com/playlist/${id}`;
// Where the Spotify playlist comes from: created by the app, or one the account
// already had (pasted link). Missing on moments saved before the field.
function playlistSource(pl) {
  return pl?.source === "existing" ? "existing" : "created";
}

function trackId(value) {
  if (typeof value !== "string" || !TRACK_ID.test(value))
    throw new HttpsError("invalid-argument", "Canzone non valida.");
  return value;
}
function entryId(registrationId, track) {
  return `${registrationId}__${track}`;
}
function reportId(track, uid) {
  return `${track}__${uid}`;
}
// Deterministic: a retry with the same requestId lands on the same document.
function requestEntryId(registrationId, requestId) {
  const n = createHash("sha256").update(requestId).digest("hex").slice(0, 12);
  return `${registrationId}__req_${n}`;
}
// Supporters whose entry uses the cap (`capExempt` entries do not). Songs
// saved before the field never had exempt entries: all their supporters pay.
function payingOf(song) {
  if (!song) return 0;
  return Number.isFinite(song.payingSupporters) ? song.payingSupporters : song.supporters || 0;
}
// Wanted in the Spotify playlist: a decision that lets it in and at least one
// active supporter who is not exempt. `supporters` stays the total of the
// votes (most voted); a track supported only by exempt entries (added through
// the link) is never put back by the app.
function isInPlaylist(song) {
  return !!song && (song.decision === "auto" || song.decision === "approved") && payingOf(song) > 0;
}
// An entry's song as its owner sees it: in the playlist when the app wants it
// there or, for an exempt entry (a track added through the link), while it was
// not rejected or removed. The view refines the second case with Spotify.
function entryInPlaylist(entry, song) {
  if (isInPlaylist(song)) return true;
  return !!entry && !!song && entry.capExempt === true && entry.status === "active" && countsTowardCap(song.decision);
}
function countsTowardCap(decision) {
  return decision !== "rejected" && decision !== "removed";
}
function capReached(used, max) {
  return max !== null && max !== undefined && used >= max;
}

// Search and proposals by track are for users aged 14+ (Spotify policy III.8).
// The age is the ACTING user's: profile birthDate, else own registration
// birthDate. A missing or invalid date counts as under 14: a parent account
// with no date uses the free-text request instead.
function canSearchSongs({ profile, ownRegistration, now }) {
  return isAtLeastAge(profile?.birthDate || ownRegistration?.birthDate, MIN_SEARCH_AGE, now);
}

// New proposal on a song (existing doc or null). Re-proposing a removed or
// rejected song puts it back to `pending`, never straight in the playlist.
function proposalOutcome(song, explicit) {
  if (!song)
    return {
      decision: explicit ? "pending" : "auto",
      decisionPrevious: null,
      reproposed: false,
    };
  if (song.decision === "removed" || song.decision === "rejected")
    return {
      decision: "pending",
      decisionPrevious: song.decision,
      reproposed: true,
    };
  return {
    decision: song.decision,
    decisionPrevious: song.decisionPrevious ?? null,
    reproposed: false,
  };
}
// Admin decision on a song. Returns the patch or throws failed-precondition.
function adminTransition(action, song) {
  const from = song.decision;
  const bad = () => {
    throw new HttpsError(
      "failed-precondition",
      "La decisione sulla canzone è cambiata. Ricarica la gestione.",
      { reason: "decision_changed" },
    );
  };
  switch (action) {
    case "approve":
      if (from !== "pending") bad();
      return { decision: "approved", decisionPrevious: from };
    case "backToPending":
      if (from !== "approved" && from !== "rejected") bad();
      return { decision: "pending", decisionPrevious: from };
    case "reject":
      if (from !== "pending") bad();
      return { decision: "rejected", decisionPrevious: from };
    case "remove":
      if (from !== "auto" && from !== "approved") bad();
      return { decision: "removed", decisionPrevious: from };
    case "restore": {
      if (from !== "removed") bad();
      const back = ["auto", "approved"].includes(song.decisionPrevious)
        ? song.decisionPrevious
        : "approved";
      return { decision: back, decisionPrevious: from };
    }
    default:
      return bad();
  }
}

// Sync diff. `desired`, `remote`, `managed` are Sets of track ids.
// Removals only touch tracks the app manages; anything Claudio added by hand
// and the app never wanted stays. A desired track already on the playlist is
// claimed as managed so a later removal works, except with `claim: false` (a
// playlist the account already had): a track that was there before the app
// never becomes the app's, so withdrawing it in the app leaves it on Spotify.
function computeSyncDiff({ desired, remote, managed, claim = true }) {
  const toRemove = [],
    toAdd = [],
    toClaim = [],
    staleManaged = [];
  for (const id of managed) {
    if (desired.has(id)) continue;
    if (remote.has(id)) toRemove.push(id);
    else staleManaged.push(id);
  }
  for (const id of desired) {
    if (!remote.has(id)) toAdd.push(id);
    else if (claim && !managed.has(id)) toClaim.push(id);
  }
  return { toRemove, toAdd, toClaim, staleManaged };
}
// Tracklist of a playlist the account already had, as the kids see it: the
// remote tracks in Spotify's order (once each), then the app's songs that are
// wanted but not synced yet. `appSongs` are the app's wanted rows (already
// sorted); `remoteItems` come from the remote read and never carry who added
// them. A remote track without an app row is `fromLink`: no actions on it
// except the viewer's own (`mineOf`); its votes (`supportersOf`) are the +1s
// of exempt proposals. `hide` lists remote tracks the read may
// show only because it is older than the app's last change.
function mergeRemoteTracklist(appSongs, remoteItems, { mineOf = () => [], supportersOf = () => 0, hide = new Set() } = {}) {
  const byId = new Map(appSongs.map((s) => [s.trackId, s]));
  const seen = new Set();
  const out = [];
  for (const item of remoteItems) {
    if (!item?.trackId || seen.has(item.trackId)) continue;
    const app = byId.get(item.trackId);
    if (!app && hide.has(item.trackId)) continue;
    seen.add(item.trackId);
    if (app) {
      out.push({ ...app, cover: app.cover || item.cover || null, fromLink: false });
      continue;
    }
    out.push({
      trackId: item.trackId,
      title: String(item.title || ""),
      artists: Array.isArray(item.artists) ? item.artists.map(String) : [],
      explicit: item.explicit === true,
      spotifyUrl: `https://open.spotify.com/track/${item.trackId}`,
      durationMs: Number.isFinite(item.durationMs) ? item.durationMs : null,
      supporters: supportersOf(item.trackId),
      mine: [...mineOf(item.trackId)],
      reportedByMe: false,
      cover: item.cover || null,
      fromLink: true,
    });
  }
  for (const s of appSongs) if (!seen.has(s.trackId)) out.push({ ...s, fromLink: false });
  return out;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function normalizeQuery(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value))
    throw new HttpsError("invalid-argument", "Ricerca non valida.");
  const q = value.replace(/\s+/gu, " ").trim();
  if (q.length < SEARCH_MIN_LENGTH || q.length > SEARCH_MAX_LENGTH)
    throw new HttpsError(
      "invalid-argument",
      `Scrivi da ${SEARCH_MIN_LENGTH} a ${SEARCH_MAX_LENGTH} caratteri.`,
    );
  return q;
}

function maxPerPersonField(raw, type) {
  if (type !== "playlist") {
    if (raw !== undefined && raw !== null)
      throw new HttpsError(
        "invalid-argument",
        "Le canzoni a testa valgono solo per la playlist.",
      );
    return undefined;
  }
  if (raw === undefined) return DEFAULT_MAX_PER_PERSON;
  if (raw === null) return null;
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_MAX_PER_PERSON)
    throw new HttpsError(
      "invalid-argument",
      `Indica da 1 a ${MAX_MAX_PER_PERSON} canzoni a testa, oppure nessun limite.`,
    );
  return raw;
}

function revisionOrNull(value, label = "Revisione") {
  if (value !== null && (!Number.isInteger(value) || value < 0))
    throw new HttpsError("invalid-argument", `${label} non valida.`);
  return value;
}
function parsePlaylistRequest(data, actor) {
  const action = data?.action;
  const base = ["action", "stakeId", "activityId", "momentId"];
  let extra = [];
  if (actor === "admin") {
    if (action === "manage") extra = [];
    else if (action === "searchSongs") extra = ["q", "page"];
    else if (SONG_ADMIN_ACTIONS.includes(action))
      extra = ["trackId", "expectedRevision", "requestId"];
    else if (action === "matchRequest")
      extra = ["entryId", "trackId", "expectedRevision", "requestId"];
    else if (REQUEST_ADMIN_ACTIONS.includes(action))
      extra = ["entryId", "expectedRevision", "requestId"];
    else if (action === "setOpenToParticipants")
      extra = ["open", "requestId"];
    else if (action === "recreatePlaylist" || action === "useNewPlaylist")
      extra = ["expectedRevision", "requestId"];
    else if (action === "useExistingPlaylist")
      extra = ["link", "expectedRevision", "requestId"];
  } else {
    if (action === "searchSongs") extra = ["q", "page"];
    else if (action === "covers") extra = [];
    else if (["proposeSong", "reportSong", "unreportSong"].includes(action))
      extra = ["registrationId", "trackId", "requestId"];
    else if (action === "requestSong")
      extra = ["registrationId", "title", "artist", "requestId"];
    else if (action === "withdrawSong")
      extra = ["registrationId", "entryId", "requestId"];
    else if (action === "undoWithdraw" || action === "undoPropose")
      extra = ["registrationId", "undoOf", "requestId"];
  }
  assertExactKeys(data, [...base, ...extra], "Richiesta");
  const out = {
    action,
    stakeId: pathId(data.stakeId, "Palo"),
    activityId: pathId(data.activityId, "Attività"),
    momentId: pathId(data.momentId, "Momento"),
  };
  if (extra.includes("registrationId"))
    out.registrationId = pathId(data.registrationId, "Partecipante");
  if (extra.includes("requestId"))
    out.requestId = pathId(data.requestId, "Richiesta");
  if (extra.includes("trackId")) out.trackId = trackId(data.trackId);
  if (extra.includes("link")) out.playlistId = parsePlaylistLink(data.link);
  if (extra.includes("entryId")) out.entryId = pathId(data.entryId, "Proposta");
  if (extra.includes("undoOf")) out.undoOf = pathId(data.undoOf, "Richiesta");
  if (extra.includes("expectedRevision"))
    out.expectedRevision = revisionOrNull(data.expectedRevision);
  if (extra.includes("title"))
    out.title = cleanLine(data.title, "Titolo", 80, true);
  if (extra.includes("artist"))
    out.artist = cleanLine(data.artist, "Cantante", 80, true);
  if (action === "searchSongs") {
    out.q = normalizeQuery(data.q);
    const page = data.page === undefined ? 0 : data.page;
    if (!Number.isInteger(page) || page < 0 || page > SEARCH_MAX_PAGE)
      throw new HttpsError("invalid-argument", "Pagina non valida.");
    out.page = page;
  }
  if (action === "setOpenToParticipants") {
    if (typeof data.open !== "boolean")
      throw new HttpsError("invalid-argument", "Valore non valido.");
    out.open = data.open;
  }
  if (actor === "admin" && extra.includes("expectedRevision")) {
    if (out.expectedRevision === undefined || out.expectedRevision === null)
      throw new HttpsError("invalid-argument", "Revisione non valida.");
  }
  return out;
}

function initialPlaylistField(maxPerPerson) {
  return {
    maxPerPerson,
    spotifyPlaylistId: null,
    spotifyUrl: null,
    creationRequestId: null,
    accountId: null,
    openToParticipants: false,
    source: "created",
    existingName: null,
  };
}
// The marker carries the creation id: a recreated playlist never matches the
// marker of the one it replaces.
function playlistMarker(momentId, creationRequestId) {
  return `gugd:${momentId}:${String(creationRequestId).slice(0, 8)}`;
}
function playlistDescription(momentId, creationRequestId) {
  return `Playlist del galà GUGD. ${playlistMarker(momentId, creationRequestId)}`;
}

function authUid(request) {
  if (!request.auth)
    throw new HttpsError("unauthenticated", "Accedi per aprire il programma.");
  if (request.auth.token?.firebase?.sign_in_provider === "anonymous")
    throw new HttpsError("permission-denied", "Serve un account personale.");
  return request.auth.uid;
}
function isAdmin(profile, stakeId) {
  return (
    profile?.role === "super_admin" ||
    (profile?.role === "admin" && profile.stakeId === stakeId)
  );
}

module.exports = {
  DEFAULT_MAX_PER_PERSON,
  MAX_MAX_PER_PERSON,
  MIN_SEARCH_AGE,
  MAX_ACTIVE_REQUESTS,
  MAX_REQUESTS_PER_HOUR_UNCAPPED,
  REQUEST_ADMIN_ACTIONS,
  MAX_PLAYLIST_SONGS,
  REQUIRED_SCOPES,
  DECISIONS,
  SONG_ADMIN_ACTIONS,
  PLAYLIST_ADMIN_ACTIONS,
  PLAYLIST_PARTICIPANT_ACTIONS,
  trackId,
  parsePlaylistLink,
  playlistUrlOf,
  playlistSource,
  entryId,
  reportId,
  requestEntryId,
  isInPlaylist,
  payingOf,
  entryInPlaylist,
  countsTowardCap,
  capReached,
  canSearchSongs,
  proposalOutcome,
  adminTransition,
  computeSyncDiff,
  mergeRemoteTracklist,
  chunk,
  normalizeQuery,
  maxPerPersonField,
  parsePlaylistRequest,
  initialPlaylistField,
  playlistMarker,
  playlistDescription,
  authUid,
  isAdmin,
};
