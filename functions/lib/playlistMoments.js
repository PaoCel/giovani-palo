// Operations of the `playlist` moment: participant proposals, admin
// moderation, manage view, Spotify playlist creation. Firestore is the truth;
// Spotify is aligned by playlistSync.js. Contract: docs/PLAYLIST_SPOTIFY.md
// (v2 + "Decisioni tecniche dopo la seconda review").
const { Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { randomUUID } = require("node:crypto");
const { runTransactionWithRetry } = require("./transactionRetry");
const { participantNameFromRegistration } = require("./recordNight");
const {
  isMomentRegistrationActive,
  registrationOwnerUid,
  isParticipationOpen,
} = require("./momentsCore");
const { readPeopleRows, peopleFromRows, plainReader } = require("./momentPeople");
const core = require("./playlistCore");
const sync = require("./playlistSync");
const { connectionView } = require("./spotifyConnect");

const PAGE = 200;
const MAX_ENTRIES_READ = 2000;
const SEARCH_LIMIT = 15;
const SEARCH_WINDOW_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_SONG_ENTRIES = 500;
const COVERS_BUDGET_MS = 1500;

const spotifyUrlOf = (id) => `https://open.spotify.com/track/${id}`;
const activityPath = (i) => `stakes/${i.stakeId}/activities/${i.activityId}`;
const visibleActivity = (a) => a.status !== "draft" && a.status !== "cancelled";
const iso = (v) => v?.toDate?.().toISOString() || null;
const maxOf = (moment) =>
  moment.playlist?.maxPerPerson === undefined ? core.DEFAULT_MAX_PER_PERSON : moment.playlist.maxPerPerson;
const changedError = () =>
  new HttpsError("aborted", "Non si può più annullare: è cambiata nel frattempo.", { reason: "changed" });

function unavailable() {
  return new HttpsError("unavailable", "Spotify non risponde, riprova tra poco.", { reason: "spotify-unavailable" });
}
// Maps a SpotifyError to a clean error the client can turn into the
// "write it yourself" fallback.
function mapSpotify(error) {
  if (error?.name !== "SpotifyError") throw error;
  if (error.kind === "not_found" || error.kind === "bad_request")
    throw new HttpsError("not-found", "Canzone non trovata.", { reason: "track-not-found" });
  throw unavailable();
}
// Spotify call from a participant/admin path: respects the stake-wide pause and
// writes it after a 429 / QUOTA_EXCEEDED.
async function guardedSpotify(deps, stakeId, fn) {
  const now = deps.clock().getTime();
  if ((await sync.pausedUntilMs(deps.db, stakeId)) > now) throw unavailable();
  try {
    return await fn();
  } catch (error) {
    if (error?.name === "SpotifyError") {
      if (error.kind === "rate_limited") await sync.pauseIntegration(deps.db, stakeId, now + (error.retryAfterMs || 30000)).catch(() => {});
      if (error.kind === "quota") await sync.pauseIntegration(deps.db, stakeId, now + HOUR_MS).catch(() => {});
    }
    throw error;
  }
}

function createSearchLimiter({ limit = SEARCH_LIMIT, windowMs = SEARCH_WINDOW_MS, clock = () => new Date() } = {}) {
  const hits = new Map();
  return (uid) => {
    const now = clock().getTime();
    const recent = (hits.get(uid) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(uid, recent);
      throw new HttpsError("resource-exhausted", "Troppe ricerche. Riprova tra un minuto.", { reason: "search-rate-limited" });
    }
    recent.push(now);
    hits.set(uid, recent);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
  };
}

async function readProfile(reader, db, uid, stakeId, adminOnly = false) {
  const snap = await reader.get(db.doc(`users/${uid}`));
  if (!snap.exists) throw new HttpsError("permission-denied", "Il profilo non è più disponibile.");
  if (adminOnly && !core.isAdmin(snap.data(), stakeId))
    throw new HttpsError("permission-denied", "Solo un admin del palo può gestire il programma.");
  return snap.data();
}
function playlistOrThrow(snap) {
  if (!snap.exists || snap.data().type !== "playlist")
    throw new HttpsError("not-found", "Momento non più disponibile.");
  return snap.data();
}
function visibleToParticipants(moment, now) {
  return moment.status === "published" && moment.visibleFromTs?.toMillis() <= now.getTime();
}
function songFields(meta) {
  return {
    title: meta.title,
    artists: meta.artists,
    albumId: meta.albumId,
    explicit: meta.explicit,
    uri: meta.uri,
    durationMs: meta.durationMs,
  };
}
function entryResult(id, entry, song) {
  return {
    entryId: id,
    kind: entry.kind,
    trackId: entry.trackId || null,
    revision: entry.revision,
    status: entry.status,
    requestState: entry.kind === "request" ? entry.requestState || "open" : null,
    decision: song?.decision || null,
    inPlaylist: core.entryInPlaylist(entry, song),
  };
}
// Every page of a query (pagination: no 101-entry cliff).
async function readAll(reader, query, max = MAX_ENTRIES_READ) {
  const out = [];
  let cursor = null;
  for (;;) {
    const page = await reader.get(cursor ? query.limit(PAGE).startAfter(cursor) : query.limit(PAGE));
    out.push(...page.docs);
    if (page.size < PAGE) break;
    if (out.length >= max) throw new HttpsError("resource-exhausted", "Troppe proposte da mostrare. Contatta un admin.");
    cursor = page.docs[page.docs.length - 1];
  }
  return out;
}
// Entries on a song that was already in the playlist (`capExempt`) count as
// supporters, never toward the cap.
const countsAsUsed = (e) =>
  e.status === "active" && e.capExempt !== true && (e.kind === "track" || (e.kind === "request" && (e.requestState || "open") === "open"));

// --- views ------------------------------------------------------------------
// What a participant sees: songs in the playlist (no names), own proposals.
// `privateOnly` (hidden moment): only the caller's own proposals.
async function buildParticipantView(reader, { momentRef, moment, allowedRegistrationIds, uid, canSearch, privateOnly = false }) {
  const pl = moment.playlist || {};
  const [songDocs, entryDocs, reportDocs, stateSnap] = await Promise.all([
    privateOnly ? [] : readAll(reader, momentRef.collection("songs").where("inPlaylist", "==", true), core.MAX_PLAYLIST_SONGS),
    readAll(reader, momentRef.collection("entries").where("ownerUids", "array-contains", uid)),
    privateOnly ? [] : readAll(reader, momentRef.collection("songReports").where("uid", "==", uid)),
    reader.get(sync.stateRefOf(momentRef)),
  ]);
  const syncState = stateSnap.exists ? stateSnap.data().syncState : "ok";
  const remoteChangedAt = stateSnap.exists ? millisOf(stateSnap.data().remoteChangedAt) : null;
  // Own proposals: the active ones and the ones a leader took out (shown in
  // "Non approvate" / "Tolte da un dirigente", with Ritira).
  const own = entryDocs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => allowedRegistrationIds.has(e.registrationId))
    .filter((e) => e.status === "active" || (e.status === "withdrawn" && e.withdrawnReason === "moderated"));
  const songs = new Map(songDocs.map((d) => [d.id, d.data()]));
  const needed = [
    ...new Set(
      own
        .flatMap((e) => (e.kind === "track" ? [e.trackId] : e.matchedTrackId ? [e.matchedTrackId] : []))
        .filter((id) => !songs.has(id)),
    ),
  ];
  const extra = needed.length ? await reader.getAll(...needed.map((id) => momentRef.collection("songs").doc(id))) : [];
  const allSongs = new Map(songs);
  for (const s of extra) if (s.exists) allSongs.set(s.id, s.data());

  const mineBy = new Map();
  for (const e of own)
    if (e.kind === "track" && e.status === "active") mineBy.set(e.trackId, [...(mineBy.get(e.trackId) || []), e.registrationId]);
  const reported = new Set(reportDocs.map((d) => d.data().trackId));
  const usage = new Map([...allowedRegistrationIds].map((id) => [id, 0]));
  const mine = [];
  for (const e of own) {
    if (countsAsUsed(e)) usage.set(e.registrationId, (usage.get(e.registrationId) || 0) + 1);
    const song = e.kind === "track" ? allSongs.get(e.trackId) : null;
    const matched = e.kind === "request" && e.matchedTrackId ? allSongs.get(e.matchedTrackId) : null;
    mine.push({
      entryId: e.id,
      registrationId: e.registrationId,
      kind: e.kind,
      trackId: e.kind === "track" ? e.trackId : null,
      title: e.kind === "request" ? e.request?.title || "" : song?.title || "",
      artists: e.kind === "request" ? [e.request?.artist || ""] : song?.artists || [],
      explicit: song?.explicit === true,
      decision: song?.decision || null,
      inPlaylist: e.kind === "track" ? core.entryInPlaylist(e, song) : false,
      requestState: e.kind === "request" ? e.requestState || "open" : null,
      matchedTrackId: e.kind === "request" ? e.matchedTrackId || null : null,
      matchedTitle: matched?.title || null,
      revision: e.revision || 0,
      spotifyUrl: e.kind === "track" ? spotifyUrlOf(e.trackId) : null,
      cover: null,
    });
  }
  const max = maxOf(moment);
  const source = core.playlistSource(pl);
  const view = {
    source,
    // false while the tracks added through the Spotify link are unknown (the
    // context never calls Spotify): the client must not say "no songs yet".
    remoteLoaded: source === "created" || privateOnly,
    maxPerPerson: max,
    openToParticipants: pl.openToParticipants === true,
    spotifyUrl: pl.openToParticipants === true ? pl.spotifyUrl || null : null,
    canSearch,
    syncDelayed: syncState === "retry" || syncState === "blocked",
    usage: [...usage].map(([registrationId, used]) => ({ registrationId, used, limit: max })),
    songs: songDocs
      .map((d) => ({
        trackId: d.id,
        title: d.data().title,
        artists: d.data().artists,
        explicit: d.data().explicit === true,
        spotifyUrl: spotifyUrlOf(d.id),
        durationMs: d.data().durationMs ?? null,
        supporters: d.data().supporters || 0,
        mine: mineBy.get(d.id) || [],
        reportedByMe: reported.has(d.id),
        cover: null,
        fromLink: false,
      }))
      .sort((a, b) => b.supporters - a.supporters || a.title.localeCompare(b.title, "it")),
    mine,
  };
  // Server-only hints: not enumerable, never serialised.
  Object.defineProperty(view, "playlistId", { value: pl.spotifyPlaylistId || null, enumerable: false });
  Object.defineProperty(view, "remoteChangedAt", { value: remoteChangedAt, enumerable: false });
  Object.defineProperty(view, "mineBy", { value: mineBy, enumerable: false });
  // Own exempt entries (tracks added through the link): the view checks them
  // against Spotify.
  Object.defineProperty(view, "exemptMine", {
    value: new Set(own.filter((e) => e.kind === "track" && e.status === "active" && e.capExempt === true).map((e) => e.id)),
    enumerable: false,
  });
  Object.defineProperty(view, "snapshot", {
    value: own[0] ? { title: own[0].titleSnapshot, startsAt: own[0].startsAtSnapshot } : null,
    enumerable: false,
  });
  return view;
}

// Covers are mandatory wherever a Spotify song is shown, but they never hold an
// action up: fetched on demand (cached ~10 minutes server side, never stored),
// within a fixed budget, and skipped while the stake is paused. On timeout the
// client shows its neutral placeholder.
async function attachCovers(deps, { stakeId, playlistId }, ...lists) {
  const items = lists.flat().filter((i) => i && i.trackId);
  if (!items.length || !playlistId) return;
  const trackIds = [...new Set(items.map((i) => i.trackId))];
  let timer;
  const budget = new Promise((resolve) => {
    timer = setTimeout(() => resolve(new Map()), COVERS_BUDGET_MS);
  });
  const work = (async () => {
    if ((await sync.pausedUntilMs(deps.db, stakeId)) > deps.clock().getTime()) return new Map();
    const accessToken = await sync.tryAccessToken({ db: deps.db, spotify: deps.spotify, stakeId, clock: deps.clock });
    return deps.spotify.getCovers({ trackIds, playlistId, accessToken });
  })().catch(() => new Map());
  const covers = await Promise.race([work, budget]);
  clearTimeout(timer);
  for (const item of items) item.cover = covers.get(item.trackId) || item.cover || null;
}

// Remote tracklist of the moment's Spotify playlist (cached ~10 minutes by the
// client, never stored, never `added_by`), within the covers budget:
// { items, fetchedAt } (ms, when the read was sent). `fresh` skips the cache.
// Best effort: null when Spotify is paused, slow or unreachable.
async function remoteTracks(deps, { stakeId, playlistId, fresh = false }) {
  if (!playlistId || typeof deps.spotify?.getPlaylistTracks !== "function") return null;
  let timer;
  const budget = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), COVERS_BUDGET_MS);
  });
  const work = (async () => {
    if ((await sync.pausedUntilMs(deps.db, stakeId)) > deps.clock().getTime()) return null;
    const accessToken = await sync.tryAccessToken({ db: deps.db, spotify: deps.spotify, stakeId, clock: deps.clock });
    if (!accessToken) return null;
    return deps.spotify.getPlaylistTracks({ accessToken, playlistId, fresh });
  })().catch(() => null);
  const out = await Promise.race([work, budget]);
  clearTimeout(timer);
  return out && Array.isArray(out.items) && Number.isFinite(out.fetchedAt) ? out : null;
}
// Managed rows of this playlist (the app put them there): the generation is
// `${accountId}:${playlistId}`.
const managedFor = (snap, playlistId) => !!snap?.exists && String(snap.data().generation || "").endsWith(`:${playlistId}`);
async function managedOf(momentRef, playlistId) {
  const snap = await momentRef.collection("managedUris").get();
  return new Set(snap.docs.filter((d) => managedFor(d, playlistId)).map((d) => d.id));
}
const millisOf = (ts) => (ts && typeof ts.toMillis === "function" ? ts.toMillis() : null);

function actorCanSearch(profile, rows, uid, now) {
  return core.canSearchSongs({ profile, ownRegistration: rows.get(`user_${uid}`)?.data || null, now });
}

// Used by the participant context. `reader` is the context transaction.
async function participantPlaylistView(reader, { momentRef, moment, rows, people, uid, profile, now, privateOnly = false }) {
  const allowed = new Set(people.map((p) => p.registrationId));
  return buildParticipantView(reader, { momentRef, moment, allowedRegistrationIds: allowed, uid, canSearch: actorCanSearch(profile, rows, uid, now), privateOnly });
}

async function buildManageView(deps, { stakeId, momentRef, moment }) {
  const { db, clock } = deps;
  const pl = moment.playlist || {};
  const reader = plainReader(db);
  const [songDocs, entryDocs, managedSnap, integSnap, stateSnap] = await Promise.all([
    readAll(reader, momentRef.collection("songs"), core.MAX_PLAYLIST_SONGS),
    readAll(reader, momentRef.collection("entries").where("status", "==", "active")),
    momentRef.collection("managedUris").get(),
    db.doc(`stakes/${stakeId}/integrations/spotify`).get(),
    sync.stateRefOf(momentRef).get(),
  ]);
  const st = stateSnap.exists ? stateSnap.data() : {};
  const entries = entryDocs.map((d) => ({ id: d.id, ...d.data() }));
  const regIds = [...new Set(entries.map((e) => e.registrationId))].slice(0, 1500);
  const parent = momentRef.parent.parent;
  const regSnaps = regIds.length ? await db.getAll(...regIds.map((id) => parent.collection("registrations").doc(id))) : [];
  const names = new Map(regSnaps.map((s, i) => [regIds[i], s.exists ? participantNameFromRegistration(s.data()) : "Iscrizione non più disponibile"]));
  const supportersOf = new Map();
  for (const e of entries)
    if (e.kind === "track")
      supportersOf.set(e.trackId, [...(supportersOf.get(e.trackId) || []), { registrationId: e.registrationId, displayName: names.get(e.registrationId) }]);
  const desired = new Set(songDocs.filter((d) => d.data().inPlaylist === true).map((d) => d.id));
  const source = core.playlistSource(pl);
  const playlistId = pl.spotifyPlaylistId || null;
  const managed = new Set(
    managedSnap.docs.filter((d) => source !== "existing" || String(d.data().generation || "").endsWith(`:${playlistId}`)).map((d) => d.id),
  );
  // A playlist the account already had: tracks added through the link are part
  // of it ("fromLink": they come off Spotify only from Spotify). A cached read
  // older than the last time the app wrote to the playlist is read again.
  let remote = source === "existing" ? await remoteTracks(deps, { stakeId, playlistId }) : null;
  if (remote && (millisOf(st.remoteChangedAt) ?? -Infinity) > remote.fetchedAt)
    remote = await remoteTracks(deps, { stakeId, playlistId, fresh: true });
  const remoteIds = remote ? new Set(remote.items.map((i) => i.trackId)) : null;
  // Still to write: wanted and neither on Spotify nor put there by the app,
  // plus what the app put there and is no longer wanted. A stale read never
  // counts a track the app already added.
  const toSync =
    [...desired].filter((id) => !managed.has(id) && !(remoteIds && remoteIds.has(id))).length +
    [...managed].filter((id) => !desired.has(id)).length;
  const integ = integSnap.exists ? integSnap.data() : null;
  const connection = connectionView(integ, clock());
  const songs = songDocs.map((d) => {
    const s = d.data();
    const fromLink = !!remoteIds && remoteIds.has(d.id) && !managed.has(d.id);
    return {
      trackId: d.id,
      title: s.title,
      artists: s.artists,
      explicit: s.explicit === true,
      spotifyUrl: spotifyUrlOf(d.id),
      decision: s.decision,
      decisionPrevious: s.decisionPrevious || null,
      reproposed: s.reproposed === true,
      // A track added through the link is in the playlist while it is on
      // Spotify, whatever the app wants: its +1s show in the playlist tab.
      inPlaylist: s.inPlaylist === true || (fromLink && core.countsTowardCap(s.decision)),
      durationMs: s.durationMs ?? null,
      supporters: s.supporters || 0,
      supporterList: supportersOf.get(d.id) || [],
      reportCount: s.reportCount || 0,
      revision: s.revision || 0,
      cover: null,
      fromLink,
    };
  });
  if (remote) {
    // Remote-only tracks (nobody proposed them in the app): never who added them.
    const known = new Set(songs.map((x) => x.trackId));
    for (const item of remote.items) {
      if (known.has(item.trackId)) continue;
      known.add(item.trackId);
      songs.push({
        trackId: item.trackId,
        title: item.title || "",
        artists: item.artists || [],
        explicit: item.explicit === true,
        spotifyUrl: spotifyUrlOf(item.trackId),
        decision: "auto",
        decisionPrevious: null,
        reproposed: false,
        inPlaylist: true,
        durationMs: item.durationMs ?? null,
        supporters: 0,
        supporterList: [],
        reportCount: 0,
        revision: 0,
        cover: item.cover || null,
        fromLink: true,
      });
    }
  }
  // Requests stay visible after they are matched or dismissed (undoable).
  const requestDocs = await readAll(reader, momentRef.collection("entries").where("kind", "==", "request"));
  const requests = requestDocs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.status === "active")
    .map((e) => ({
      entryId: e.id,
      registrationId: e.registrationId,
      displayName: names.get(e.registrationId) || "Iscrizione",
      title: e.request?.title || "",
      artist: e.request?.artist || "",
      requestState: e.requestState || "open",
      matchedTrackId: e.matchedTrackId || null,
      revision: e.revision || 0,
      createdAt: iso(e.createdAt),
    }));
  const view = {
    // Admin actions that need `expectedRevision` (recreatePlaylist) read it here.
    momentRevision: moment.revision || 0,
    source,
    existingName: source === "existing" ? pl.existingName || null : null,
    remoteLoaded: source === "created" || !!remote,
    maxPerPerson: maxOf(moment),
    openToParticipants: pl.openToParticipants === true,
    spotifyUrl: pl.spotifyUrl || null,
    hasPlaylist: !!pl.spotifyPlaylistId,
    connection: { ...connection, accountMatches: !pl.accountId || pl.accountId === integ?.accountId },
    sync: { state: st.syncState || "ok", error: st.syncError || null, nextSyncAt: iso(st.nextSyncAt), toSync },
    songs,
    requests,
  };
  await attachCovers(deps, { stakeId, playlistId: pl.spotifyPlaylistId || null }, songs);
  return view;
}

// --- Spotify playlist creation ----------------------------------------------
// Authorization first, then the lease: nobody who is not an admin of the stake
// touches the lease or Spotify. Runs under the same lease as the sync worker,
// so two creations (or a creation and a sync) never overlap. The creation id is
// stored BEFORE the Spotify call and the description carries
// `gugd:<momentId>:<id>`: a retry finds the playlist by marker instead of
// creating a second one. For a re-creation the creation id IS the caller's
// requestId, so a retry with the same request is idempotent too. The ids are
// persisted on the moment while the lease is still held.
async function ensureSpotifyPlaylist(deps, { uid, stakeId, momentRef, recreate = false, expectedRevision = null, requestId = null }) {
  const { db, spotify, clock } = deps;
  const integRef = db.doc(`stakes/${stakeId}/integrations/spotify`);
  const stateRef = sync.stateRefOf(momentRef);
  await readProfile(plainReader(db), db, uid, stakeId, true);
  if (!recreate) {
    const [m, i] = await Promise.all([momentRef.get(), integRef.get()]);
    const pl = m.exists ? m.data().playlist : null;
    // A playlist the account already had is never replaced from here: after an
    // account change the admin links another one or asks for a new one.
    if (pl?.spotifyPlaylistId && core.playlistSource(pl) === "existing") return { reused: true };
    if (pl?.spotifyPlaylistId && i.exists && i.data().status === "connected" && i.data().accountId === pl.accountId) return { reused: true };
  }
  const result = await sync.withLease(db, momentRef, clock, async (lease) => {
    const prep = await runTransactionWithRetry(db, async (tx) => {
      await readProfile(tx, db, uid, stakeId, true);
      const [momentSnap, integSnap] = await tx.getAll(momentRef, integRef);
      const moment = playlistOrThrow(momentSnap);
      const pl = moment.playlist || {};
      const integ = integSnap.exists ? integSnap.data() : null;
      if (!recreate && pl.spotifyPlaylistId && core.playlistSource(pl) === "existing") return { reuse: true };
      if (!integ || integ.status !== "connected")
        throw new HttpsError("failed-precondition", "Collega Spotify per pubblicarla.", {
          reason: integ?.status === "expired" ? "spotify_expired" : "spotify_not_connected",
        });
      if (recreate && pl.creationRequestId === requestId && pl.spotifyPlaylistId) return { reuse: true };
      if (recreate && moment.revision !== expectedRevision)
        throw new HttpsError("aborted", "Il momento è cambiato. Ricarica il programma prima di salvare.");
      if (!recreate && pl.spotifyPlaylistId && pl.accountId === integ.accountId) return { reuse: true };
      const hadId = recreate
        ? pl.creationRequestId === requestId && !pl.spotifyPlaylistId
        : !!pl.creationRequestId && !pl.spotifyPlaylistId;
      const creationRequestId = hadId ? pl.creationRequestId : recreate ? requestId : randomUUID();
      // A new playlist is always the app's own: private, closed to the kids
      // until the admin opens it, renamed with the moment.
      const fromExisting = core.playlistSource(pl) === "existing";
      if (!hadId)
        tx.update(momentRef, {
          "playlist.creationRequestId": creationRequestId,
          "playlist.spotifyPlaylistId": null,
          "playlist.spotifyUrl": null,
          "playlist.source": "created",
          "playlist.existingName": null,
          ...(fromExisting ? { "playlist.openToParticipants": false } : {}),
        });
      return { reuse: false, hadId, creationRequestId, accountId: integ.accountId, title: moment.title, integ };
    });
    if (prep.reuse) return { reused: true };
    try {
      if (!(await sync.renewLease(db, sync.lockRefOf(momentRef), lease, clock))) throw new HttpsError("aborted", "Operazione in corso, riprova.");
      const token = await sync.accessTokenFor({ db, spotify, stakeId, integration: prep.integ, ref: integRef, clock });
      const marker = core.playlistMarker(momentRef.id, prep.creationRequestId);
      let found = prep.hadId ? await spotify.findPlaylistByMarker(token, marker) : null;
      if (!found)
        found = await spotify.createPlaylist(token, {
          name: prep.title,
          description: core.playlistDescription(momentRef.id, prep.creationRequestId),
        });
      await runTransactionWithRetry(db, async (tx) => {
        const [snap, stateSnap] = await tx.getAll(momentRef, stateRef);
        const moment = playlistOrThrow(snap);
        const st = stateSnap.exists ? stateSnap.data() : {};
        tx.update(momentRef, {
          "playlist.spotifyPlaylistId": found.id,
          "playlist.spotifyUrl": found.url,
          "playlist.accountId": prep.accountId,
          "playlist.source": "created",
          "playlist.existingName": null,
          ...(core.playlistSource(moment.playlist) === "existing" ? { "playlist.openToParticipants": false } : {}),
          ...(recreate ? { revision: moment.revision + 1, updatedAt: Timestamp.fromDate(clock()), updatedBy: uid, lastRequestId: requestId } : {}),
        });
        tx.set(
          stateRef,
          {
            syncedRevision: 0,
            syncedName: null,
            syncState: "pending",
            syncError: null,
            nextSyncAt: Timestamp.fromDate(clock()),
            desiredRevision: (st.desiredRevision || 0) + 1,
          },
          { merge: true },
        );
      });
      return { created: true, spotifyUrl: found.url };
    } catch (error) {
      if (error?.name !== "SpotifyError") throw error;
      if (error.kind === "invalid_grant") throw new HttpsError("failed-precondition", "Ricollega Spotify.", { reason: "spotify_expired" });
      throw unavailable();
    }
  });
  if (result === null) throw new HttpsError("aborted", "Operazione in corso, riprova tra poco.", { reason: "busy" });
  return result;
}

// --- admin ------------------------------------------------------------------
// Admin actions are idempotent through their own receipts: the same requestId
// returns the original result even after later actions changed the target.
const adminReceiptRef = (momentRef, requestId) => momentRef.collection("receipts").doc(`admin_${requestId}`);
function replayAdmin(receiptSnap, uid, input, target) {
  if (!receiptSnap.exists) return null;
  const r = receiptSnap.data();
  if (r.uid !== uid || r.action !== input.action || r.target !== target)
    throw new HttpsError("invalid-argument", "La stessa richiesta non può cambiare contenuto.");
  return r.result;
}

function createPlaylistAdmin(deps) {
  const { db, clock, spotify } = deps;
  const adminLimiter = deps.searchLimiter || createSearchLimiter({ clock });

  // Entries of a song (track kind), for moderation. Bounded.
  async function songEntries(tx, momentRef, trackId) {
    const q = await tx.get(momentRef.collection("entries").where("trackId", "==", trackId).where("kind", "==", "track").limit(MAX_SONG_ENTRIES + 1));
    if (q.size > MAX_SONG_ENTRIES) throw new HttpsError("failed-precondition", "Troppe proposte su questa canzone.");
    return q.docs;
  }
  // Moderation moves supporters, never decisions: rejecting/removing withdraws
  // the active entries (`moderated`), leaving the moderation reactivates them.
  const isOut = (d) => d === "rejected" || d === "removed";
  // Entries a leader's decision may bring back: still withdrawn as `moderated`
  // AND whose registration is still active and still owned by an owner of the
  // entry (re-read here, like the participant actions do).
  async function reactivable(tx, momentRef, entries) {
    const candidates = entries.filter((e) => e.data().status === "withdrawn" && e.data().withdrawnReason === "moderated");
    const regIds = [...new Set(candidates.map((e) => e.data().registrationId))];
    const parent = momentRef.parent.parent;
    const snaps = regIds.length ? await tx.getAll(...regIds.map((id) => parent.collection("registrations").doc(id))) : [];
    const owner = new Map(
      snaps.map((snap, i) => [regIds[i], snap.exists && isMomentRegistrationActive(snap.data()) ? registrationOwnerUid(regIds[i], snap.data()) : null]),
    );
    return new Set(
      candidates
        .filter((e) => {
          const uid = owner.get(e.data().registrationId);
          return uid && (e.data().ownerUids || []).includes(uid);
        })
        .map((e) => e.id),
    );
  }
  // Returns how many supporters move: all of them, and the paying ones (an
  // exempt entry stays exempt when it comes back).
  function moderate(tx, entries, from, to, ts, canReactivate) {
    const delta = { total: 0, paying: 0 };
    const move = (e, step) => {
      delta.total += step;
      if (e.data().capExempt !== true) delta.paying += step;
    };
    if (!isOut(from) && isOut(to))
      for (const e of entries) {
        if (e.data().status !== "active") continue;
        tx.update(e.ref, { status: "withdrawn", withdrawnReason: "moderated", revision: (e.data().revision || 0) + 1, updatedAt: ts });
        move(e, -1);
      }
    else if (isOut(from) && !isOut(to))
      for (const e of entries) {
        if (!canReactivate.has(e.id)) continue;
        tx.update(e.ref, { status: "active", withdrawnReason: null, revision: (e.data().revision || 0) + 1, updatedAt: ts });
        move(e, 1);
      }
    return delta;
  }

  const playlistAnswer = (m) => ({
    revision: m.revision || 0,
    spotifyUrl: m.playlist?.spotifyUrl || null,
    source: core.playlistSource(m.playlist),
    existingName: core.playlistSource(m.playlist) === "existing" ? m.playlist?.existingName || null : null,
    openToParticipants: m.playlist?.openToParticipants === true,
  });
  const momentChanged = () => new HttpsError("aborted", "Il momento è cambiato. Ricarica il programma prima di salvare.");
  const notConnected = (integ, message) =>
    new HttpsError("failed-precondition", message, { reason: integ?.status === "expired" ? "spotify_expired" : "spotify_not_connected" });

  // A playlist the connected account already has (pasted link). Owner checked
  // on Spotify; name, description, visibility and collaborators never change.
  // Runs under the sync lease, like a creation: a creation or a sync in flight
  // cannot overwrite it, and a running worker stops at its generation check.
  async function useExistingPlaylist(uid, input, parent, momentRef) {
    const integRef = db.doc(`stakes/${input.stakeId}/integrations/spotify`);
    const stateRef = sync.stateRefOf(momentRef);
    await readProfile(plainReader(db), db, uid, input.stakeId, true);
    const [activity, momentSnap, integSnap] = await Promise.all([parent.get(), momentRef.get(), integRef.get()]);
    if (!activity.exists) throw new HttpsError("not-found", "Attività non trovata.");
    const moment = playlistOrThrow(momentSnap);
    if (moment.lastRequestId === input.requestId && moment.updatedBy === uid) return playlistAnswer(moment);
    const pl = moment.playlist || {};
    const integ = integSnap.exists ? integSnap.data() : null;
    if (!integ || integ.status !== "connected") throw notConnected(integ, "Collega Spotify per usare una playlist che hai già.");
    // Same playlist of the same account already linked: no write, same answer.
    if (core.playlistSource(pl) === "existing" && pl.spotifyPlaylistId === input.playlistId && pl.accountId === integ.accountId)
      return playlistAnswer(moment);
    if (moment.revision !== input.expectedRevision) throw momentChanged();
    const result = await sync.withLease(db, momentRef, clock, async (lease) => {
      let found;
      try {
        const token = await guardedSpotify(deps, input.stakeId, () =>
          sync.accessTokenFor({ db, spotify, stakeId: input.stakeId, integration: integ, ref: integRef, clock }),
        );
        found = await guardedSpotify(deps, input.stakeId, () => spotify.getPlaylist(token, input.playlistId));
      } catch (error) {
        if (error?.name !== "SpotifyError") throw error;
        if (error.kind === "not_found")
          throw new HttpsError("failed-precondition", "Non trovo questa playlist su Spotify: controlla il link.", { reason: "playlist_not_found" });
        if (error.kind === "invalid_grant") throw new HttpsError("failed-precondition", "Ricollega Spotify.", { reason: "spotify_expired" });
        throw unavailable();
      }
      if (!found?.ownerId || found.ownerId !== integ.accountId)
        throw new HttpsError("failed-precondition", "La playlist deve essere dell'account Spotify collegato.", { reason: "playlist_not_owned" });
      if (!(await sync.renewLease(db, sync.lockRefOf(momentRef), lease, clock)))
        throw new HttpsError("aborted", "Operazione in corso, riprova tra poco.", { reason: "busy" });
      return runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const [snap, integNow, stateSnap] = await tx.getAll(momentRef, integRef, stateRef);
        const current = playlistOrThrow(snap);
        if (current.lastRequestId === input.requestId && current.updatedBy === uid) return playlistAnswer(current);
        if (current.revision !== input.expectedRevision) throw momentChanged();
        const i = integNow.exists ? integNow.data() : null;
        if (!i || i.status !== "connected" || i.epoch !== integ.epoch || i.accountId !== found.ownerId)
          throw new HttpsError("aborted", "Il collegamento a Spotify è cambiato. Riprova.", { reason: "busy" });
        const clockNow = clock();
        const now = Timestamp.fromDate(clockNow);
        const playlist = {
          ...(current.playlist || {}),
          spotifyPlaylistId: input.playlistId,
          spotifyUrl: core.playlistUrlOf(input.playlistId),
          accountId: i.accountId,
          source: "existing",
          existingName: found.name || null,
          creationRequestId: null,
          openToParticipants: true,
        };
        const revision = current.revision + 1;
        tx.update(momentRef, {
          "playlist.spotifyPlaylistId": playlist.spotifyPlaylistId,
          "playlist.spotifyUrl": playlist.spotifyUrl,
          "playlist.accountId": playlist.accountId,
          "playlist.source": "existing",
          "playlist.existingName": playlist.existingName,
          "playlist.creationRequestId": null,
          "playlist.openToParticipants": true,
          revision,
          updatedAt: now,
          updatedBy: uid,
          lastRequestId: input.requestId,
        });
        // New generation: the worker drops the old managed rows and adds the
        // proposals already made; a block of the previous playlist is gone.
        const st = stateSnap.exists ? stateSnap.data() : {};
        tx.set(
          stateRef,
          {
            syncedRevision: 0,
            syncedName: null,
            syncState: "pending",
            syncError: null,
            nextSyncAt: now,
            desiredRevision: (st.desiredRevision || 0) + 1,
          },
          { merge: true },
        );
        return playlistAnswer({ ...current, revision, playlist });
      });
    });
    if (result === null) throw new HttpsError("aborted", "Operazione in corso, riprova tra poco.", { reason: "busy" });
    return result;
  }

  // Back to a playlist made by the app. In a draft the publication creates it;
  // otherwise it is created now. The tracks already added stay on the playlist
  // of before (new generation: managedUris restart). A retry with the same
  // requestId finishes a creation that failed after the switch.
  async function useNewPlaylist(uid, input, parent, momentRef) {
    const integRef = db.doc(`stakes/${input.stakeId}/integrations/spotify`);
    await readProfile(plainReader(db), db, uid, input.stakeId, true);
    const activity = await parent.get();
    if (!activity.exists) throw new HttpsError("not-found", "Attività non trovata.");
    await runTransactionWithRetry(db, async (tx) => {
      await readProfile(tx, db, uid, input.stakeId, true);
      const [snap, integSnap] = await tx.getAll(momentRef, integRef);
      const moment = playlistOrThrow(snap);
      if (moment.lastRequestId === input.requestId && moment.updatedBy === uid) return;
      const integ = integSnap.exists ? integSnap.data() : null;
      const needsSpotify = () => {
        if (!integ || integ.status !== "connected") throw notConnected(integ, "Collega Spotify per creare la playlist.");
      };
      if (core.playlistSource(moment.playlist) !== "existing") {
        // An earlier attempt already switched to a new playlist but the
        // creation did not finish (lease busy, Spotify down): carry on with it,
        // nothing to write. A published moment is never left without one.
        if (moment.status !== "draft" && !moment.playlist?.spotifyPlaylistId) return needsSpotify();
        throw new HttpsError("failed-precondition", "La playlist è già una playlist nuova del sito.", { reason: "not_existing" });
      }
      if (moment.revision !== input.expectedRevision) throw momentChanged();
      if (moment.status !== "draft") needsSpotify();
      tx.update(momentRef, {
        "playlist.spotifyPlaylistId": null,
        "playlist.spotifyUrl": null,
        "playlist.accountId": null,
        "playlist.source": "created",
        "playlist.existingName": null,
        "playlist.creationRequestId": null,
        "playlist.openToParticipants": false,
        revision: moment.revision + 1,
        updatedAt: Timestamp.fromDate(clock()),
        updatedBy: uid,
        lastRequestId: input.requestId,
      });
    });
    const after = playlistOrThrow(await momentRef.get());
    if (after.status !== "draft" && !after.playlist?.spotifyPlaylistId)
      await ensureSpotifyPlaylist(deps, { uid, stakeId: input.stakeId, momentRef });
    return playlistAnswer(playlistOrThrow(await momentRef.get()));
  }

  return async function handleAdmin({ uid, input }) {
    const parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);

    if (input.action === "manage") {
      await readProfile(plainReader(db), db, uid, input.stakeId, true);
      const [activity, momentSnap] = await Promise.all([parent.get(), momentRef.get()]);
      if (!activity.exists) throw new HttpsError("not-found", "Attività non trovata.");
      const moment = playlistOrThrow(momentSnap);
      return { manage: await buildManageView(deps, { stakeId: input.stakeId, momentRef, moment }) };
    }

    if (input.action === "recreatePlaylist") {
      await readProfile(plainReader(db), db, uid, input.stakeId, true);
      const replay = await momentRef.get();
      if (replay.exists && replay.data().lastRequestId === input.requestId && replay.data().updatedBy === uid)
        return { revision: replay.data().revision, spotifyUrl: replay.data().playlist?.spotifyUrl || null };
      // Managed rows of the old playlist belong to another generation: the sync
      // worker drops them under the lease, nothing is deleted from here.
      await ensureSpotifyPlaylist(deps, {
        uid,
        stakeId: input.stakeId,
        momentRef,
        recreate: true,
        expectedRevision: input.expectedRevision,
        requestId: input.requestId,
      });
      const after = (await momentRef.get()).data();
      return { revision: after.revision, spotifyUrl: after.playlist?.spotifyUrl || null };
    }

    if (input.action === "useExistingPlaylist") return useExistingPlaylist(uid, input, parent, momentRef);
    if (input.action === "useNewPlaylist") return useNewPlaylist(uid, input, parent, momentRef);

    if (input.action === "searchSongs") {
      // Admin search (match flow): same proxy, cache, pause and rate limit as the
      // participants', but no enrollment and no age rule.
      await readProfile(plainReader(db), db, uid, input.stakeId, true);
      adminLimiter(uid);
      let found;
      try {
        found = await guardedSpotify(deps, input.stakeId, () => spotify.searchTracks({ q: input.q, page: input.page }));
      } catch (error) {
        if (error?.name === "SpotifyError") throw unavailable();
        throw error;
      }
      const songs = found.tracks.length ? await db.getAll(...found.tracks.map((t) => momentRef.collection("songs").doc(t.trackId))) : [];
      return {
        results: found.tracks.map((t, i) => {
          const song = songs[i].exists ? songs[i].data() : null;
          return {
            trackId: t.trackId,
            title: t.title,
            artists: t.artists,
            explicit: t.explicit,
            spotifyUrl: t.spotifyUrl,
            durationMs: t.durationMs ?? null,
            cover: t.cover,
            inPlaylist: core.isInPlaylist(song),
            supporters: song ? song.supporters || 0 : 0,
            needsReview: t.explicit || (!!song && ["pending", "rejected", "removed"].includes(song.decision)),
            alreadyAdded: [],
          };
        }),
        hasMore: found.hasMore,
        page: input.page,
      };
    }

    if (input.action === "setOpenToParticipants") {
      return runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const moment = playlistOrThrow(await tx.get(momentRef));
        if (input.open && !moment.playlist?.spotifyUrl)
          throw new HttpsError("failed-precondition", "La playlist non è ancora stata creata.", { reason: "no_playlist" });
        if ((moment.playlist?.openToParticipants === true) !== input.open) tx.update(momentRef, { "playlist.openToParticipants": input.open });
        return { openToParticipants: input.open, spotifyUrl: input.open ? moment.playlist.spotifyUrl : null };
      });
    }

    if (core.REQUEST_ADMIN_ACTIONS.includes(input.action)) {
      let meta = null;
      if (input.action === "matchRequest") {
        // Nothing reaches Spotify before the caller is known to be an admin and
        // the request to be matchable.
        await readProfile(plainReader(db), db, uid, input.stakeId, true);
        const [existing, reqSnap, receipt] = await Promise.all([
          momentRef.collection("songs").doc(input.trackId).get(),
          momentRef.collection("entries").doc(input.entryId).get(),
          adminReceiptRef(momentRef, input.requestId).get(),
        ]);
        const req = reqSnap.exists ? reqSnap.data() : null;
        const matchable = req && req.kind === "request" && req.status === "active" && (req.requestState || "open") === "open";
        if (!existing.exists && matchable && !receipt.exists) {
          adminLimiter(uid);
          meta = await guardedSpotify(deps, input.stakeId, () => spotify.getTrack(input.trackId)).catch(mapSpotify);
        }
      }
      return runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const reqRef = momentRef.collection("entries").doc(input.entryId);
        const receiptRef = adminReceiptRef(momentRef, input.requestId);
        const [momentSnap, reqSnap, receiptSnap, stateSnap] = await tx.getAll(momentRef, reqRef, receiptRef, sync.stateRefOf(momentRef));
        const moment = playlistOrThrow(momentSnap);
        const replayed = replayAdmin(receiptSnap, uid, input, input.entryId);
        if (replayed) return replayed;
        const req = reqSnap.exists ? reqSnap.data() : null;
        if (!req || req.kind !== "request") throw new HttpsError("not-found", "Richiesta non trovata.");
        const clockNow = clock();
        const now = Timestamp.fromDate(clockNow);
        const state = req.requestState || "open";
        const target = { matchRequest: "matched", unmatchRequest: "open", dismissRequest: "dismissed", reopenRequest: "open" }[input.action];
        const result = (r) => ({ entryId: input.entryId, requestState: r.requestState, revision: r.revision, matchedTrackId: r.matchedTrackId || null });
        const finish = (r) => {
          const out = result(r);
          tx.create(receiptRef, { uid, action: input.action, target: input.entryId, result: out, createdAt: now });
          return out;
        };
        if ((req.revision || 0) !== input.expectedRevision)
          throw new HttpsError("aborted", "La richiesta è cambiata. Ricarica la gestione.", { reason: "request_changed" });
        if (req.status !== "active") throw new HttpsError("failed-precondition", "La richiesta è stata ritirata.", { reason: "request_closed" });
        const okFrom = { matchRequest: "open", unmatchRequest: "matched", dismissRequest: "open", reopenRequest: "dismissed" }[input.action];
        if (state !== okFrom) throw new HttpsError("failed-precondition", "La richiesta è già stata gestita.", { reason: "request_closed" });
        const base = { requestState: target, revision: (req.revision || 0) + 1, lastRequestId: input.requestId, lastRequestAction: input.action, updatedAt: now };

        if (input.action === "dismissRequest" || input.action === "reopenRequest") {
          tx.update(reqRef, base);
          return finish({ ...req, ...base });
        }

        if (input.action === "matchRequest") {
          const songRef = momentRef.collection("songs").doc(input.trackId),
            trackRef = momentRef.collection("entries").doc(core.entryId(req.registrationId, input.trackId));
          const [songSnap, trackSnap] = await tx.getAll(songRef, trackRef);
          const song = songSnap.exists ? songSnap.data() : null;
          if (!song && !meta) throw new HttpsError("aborted", "Riprova.");
          const entries = song ? await songEntries(tx, momentRef, input.trackId) : [];
          const canReactivate = await reactivable(tx, momentRef, entries);
          const track = trackSnap.exists ? trackSnap.data() : null;
          const createdEntry = !track || track.status !== "active";
          let supporters = song?.supporters || 0;
          let paying = core.payingOf(song);
          // An explicit decision: leaving a rejection/removal also brings back its supporters.
          if (song) {
            const moved = moderate(tx, entries.filter((e) => e.id !== trackRef.id), song.decision, "approved", now, canReactivate);
            supporters += moved.total;
            paying += moved.paying;
          }
          // The track entry born from a request uses the cap like the request did.
          if (createdEntry) {
            supporters += 1;
            paying += 1;
          }
          const before = { existed: !!song, decision: song?.decision || null, decisionPrevious: song?.decisionPrevious || null };
          const nextSong = {
            ...(song || { ...songFields(meta), trackId: input.trackId, reportCount: 0, createdAt: now }),
            decision: "approved",
            decisionPrevious: song && song.decision !== "approved" ? song.decision : song?.decisionPrevious || null,
            reproposed: false,
            decidedBy: uid,
            decidedAt: now,
            supporters,
            payingSupporters: paying,
            revision: (song?.revision || 0) + 1,
            updatedAt: now,
          };
          nextSong.inPlaylist = core.isInPlaylist(nextSong);
          if (song) tx.update(songRef, nextSong);
          else tx.create(songRef, nextSong);
          let trackRevision = track?.revision || 0;
          if (createdEntry) {
            trackRevision += 1;
            const patch = {
              registrationId: req.registrationId,
              ownerUids: req.ownerUids,
              kind: "track",
              trackId: input.trackId,
              status: "active",
              withdrawnReason: null,
              capExempt: false,
              revision: trackRevision,
              lastRequestId: input.requestId,
              lastRequestAction: input.action,
              titleSnapshot: moment.title,
              startsAtSnapshot: moment.startsAt,
              createdAt: track?.createdAt || now,
              updatedAt: now,
            };
            if (track) tx.update(trackRef, patch);
            else tx.create(trackRef, patch);
          }
          const requestPatch = {
            ...base,
            matchedTrackId: input.trackId,
            matchedEntryId: trackRef.id,
            matchedEntryCreated: createdEntry,
            matchEntryRevisionAfter: trackRevision,
            matchSongBefore: before,
            matchSongRevisionAfter: nextSong.revision,
          };
          tx.update(reqRef, requestPatch);
          if (core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, momentRef, stateSnap, clockNow);
          return finish({ ...req, ...requestPatch });
        }

        // unmatchRequest: atomic inverse of the match.
        const songRef = momentRef.collection("songs").doc(req.matchedTrackId),
          trackRef = momentRef.collection("entries").doc(req.matchedEntryId);
        const [songSnap, trackSnap] = await tx.getAll(songRef, trackRef);
        const song = songSnap.exists ? songSnap.data() : null;
        if (!song || (song.revision || 0) !== req.matchSongRevisionAfter) throw changedError();
        if (req.matchedEntryCreated && (!trackSnap.exists || (trackSnap.data().revision || 0) !== req.matchEntryRevisionAfter)) throw changedError();
        const entries = await songEntries(tx, momentRef, req.matchedTrackId);
        const canReactivate = await reactivable(tx, momentRef, entries);
        let supporters = song.supporters || 0;
        let paying = core.payingOf(song);
        if (req.matchedEntryCreated) {
          tx.update(trackRef, { status: "withdrawn", withdrawnReason: "unmatched", revision: (trackSnap.data().revision || 0) + 1, updatedAt: now });
          supporters = Math.max(0, supporters - 1);
          if (trackSnap.data().capExempt !== true) paying = Math.max(0, paying - 1);
        }
        const restored = req.matchSongBefore.existed ? req.matchSongBefore.decision : "pending";
        const moved = moderate(tx, entries.filter((e) => e.id !== trackRef.id), "approved", restored, now, canReactivate);
        supporters += moved.total;
        paying += moved.paying;
        const nextSong = {
          ...song,
          decision: restored,
          decisionPrevious: req.matchSongBefore.decisionPrevious,
          supporters,
          payingSupporters: Math.max(0, paying),
          revision: (song.revision || 0) + 1,
          updatedAt: now,
        };
        nextSong.inPlaylist = core.isInPlaylist(nextSong);
        tx.update(songRef, nextSong);
        tx.update(reqRef, { ...base, matchedTrackId: null, matchedEntryId: null, matchedEntryCreated: false });
        if (core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, momentRef, stateSnap, clockNow);
        return finish({ ...req, ...base, matchedTrackId: null });
      });
    }

    // approve / backToPending / reject / remove / restore
    return runTransactionWithRetry(db, async (tx) => {
      await readProfile(tx, db, uid, input.stakeId, true);
      const songRef = momentRef.collection("songs").doc(input.trackId);
      const receiptRef = adminReceiptRef(momentRef, input.requestId);
      const [momentSnap, songSnap, receiptSnap, stateSnap] = await tx.getAll(momentRef, songRef, receiptRef, sync.stateRefOf(momentRef));
      playlistOrThrow(momentSnap);
      const replayed = replayAdmin(receiptSnap, uid, input, input.trackId);
      if (replayed) return replayed;
      if (!songSnap.exists) throw new HttpsError("not-found", "Canzone non trovata.");
      const song = songSnap.data();
      if ((song.revision || 0) !== input.expectedRevision)
        throw new HttpsError("aborted", "La canzone è cambiata. Ricarica la gestione.", { reason: "decision_changed" });
      const change = core.adminTransition(input.action, song);
      const clockNow = clock();
      const now = Timestamp.fromDate(clockNow);
      const entries = isOut(song.decision) !== isOut(change.decision) ? await songEntries(tx, momentRef, input.trackId) : [];
      const canReactivate = await reactivable(tx, momentRef, entries);
      const moved = moderate(tx, entries, song.decision, change.decision, now, canReactivate);
      const supporters = Math.max(0, (song.supporters || 0) + moved.total);
      const next = {
        ...change,
        supporters,
        payingSupporters: Math.max(0, core.payingOf(song) + moved.paying),
        reproposed: false,
        decidedBy: uid,
        decidedAt: now,
        revision: (song.revision || 0) + 1,
        updatedAt: now,
      };
      next.inPlaylist = core.isInPlaylist({ ...song, ...next });
      tx.update(songRef, next);
      if ((song.inPlaylist === true) !== next.inPlaylist) sync.bumpDesired(tx, momentRef, stateSnap, clockNow);
      const result = { trackId: input.trackId, decision: next.decision, revision: next.revision, inPlaylist: next.inPlaylist, supporters };
      tx.create(receiptRef, { uid, action: input.action, target: input.trackId, result, createdAt: now });
      return result;
    });
  };
}

// --- participant ------------------------------------------------------------
function createPlaylistParticipant(deps) {
  const { db, clock, spotify } = deps;
  const limiter = deps.searchLimiter || createSearchLimiter({ clock });

  function assertOwnership(input, uid, registration) {
    if (!registration.exists || registrationOwnerUid(input.registrationId, registration.data()) !== uid)
      throw new HttpsError("permission-denied", "Puoi gestire solo la tua iscrizione o quella dei tuoi figli.");
  }

  async function view(uid, input, now) {
    const reader = plainReader(db),
      parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const [momentSnap, profile, rows] = await Promise.all([momentRef.get(), readProfile(reader, db, uid, input.stakeId), readPeopleRows(reader, parent, uid)]);
    const moment = playlistOrThrow(momentSnap);
    const people = peopleFromRows(rows, uid);
    const privateOnly = !visibleToParticipants(moment, now);
    const v = await participantPlaylistView(reader, { momentRef, moment, rows, people, uid, profile, now, privateOnly });
    const playlistId = moment.playlist?.spotifyPlaylistId || null;
    if (!privateOnly && v.source === "existing") await mergeRemote(v, momentRef, input.stakeId, playlistId);
    await attachCovers(deps, { stakeId: input.stakeId, playlistId }, v.songs, v.mine);
    return v;
  }

  // The whole Spotify playlist, the tracks added through the link included. A
  // cached read older than the app's last write to the playlist
  // (`remoteChangedAt`, stamped by the sync) is read again; a track the app
  // still manages but no longer wants is about to come off: not shown.
  async function mergeRemote(v, momentRef, stakeId, playlistId) {
    let remote = await remoteTracks(deps, { stakeId, playlistId });
    if (remote && (v.remoteChangedAt ?? -Infinity) > remote.fetchedAt) remote = await remoteTracks(deps, { stakeId, playlistId, fresh: true });
    if (!remote) return;
    const wanted = new Set(v.songs.map((s) => s.trackId));
    // Songs the app does not want (supported only by exempt +1s, or out):
    // a link row shows the votes of its song.
    const [managed, unwanted] = await Promise.all([
      managedOf(momentRef, playlistId),
      readAll(plainReader(db), momentRef.collection("songs").where("inPlaylist", "==", false), core.MAX_PLAYLIST_SONGS).catch(() => []),
    ]);
    const votes = new Map(
      unwanted.filter((d) => core.countsTowardCap(d.data().decision)).map((d) => [d.id, d.data().supporters || 0]),
    );
    const hide = new Set([...managed].filter((id) => !wanted.has(id)));
    v.songs = core.mergeRemoteTracklist(v.songs, remote.items, {
      mineOf: (id) => v.mineBy.get(id) || [],
      supportersOf: (id) => votes.get(id) || 0,
      hide,
    });
    const onSpotify = new Set(v.songs.map((s) => s.trackId));
    for (const e of v.mine) if (v.exemptMine.has(e.entryId) && e.inPlaylist && !onSpotify.has(e.trackId)) e.inPlaylist = false;
    v.remoteLoaded = true;
  }

  async function searchSongs(uid, input, now) {
    const reader = plainReader(db),
      parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const [activity, momentSnap, profile, rows] = await Promise.all([parent.get(), momentRef.get(), readProfile(reader, db, uid, input.stakeId), readPeopleRows(reader, parent, uid)]);
    const moment = playlistOrThrow(momentSnap);
    if (!activity.exists || !visibleActivity(activity.data()) || !visibleToParticipants(moment, now))
      throw new HttpsError("not-found", "Momento non più disponibile.");
    const people = peopleFromRows(rows, uid).filter((p) => p.eligible);
    if (!people.length) throw new HttpsError("permission-denied", "Serve un'iscrizione attiva all'attività.");
    if (!isParticipationOpen(moment, now)) throw new HttpsError("failed-precondition", "Le proposte sono chiuse.", { reason: "closed" });
    if (!actorCanSearch(profile, rows, uid, now))
      throw new HttpsError("failed-precondition", "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante.", { reason: "under_age" });
    limiter(uid);
    let found;
    try {
      found = await guardedSpotify(deps, input.stakeId, () => spotify.searchTracks({ q: input.q, page: input.page }));
    } catch (error) {
      if (error?.name === "SpotifyError") throw unavailable();
      throw error;
    }
    const songs = found.tracks.length ? await reader.getAll(...found.tracks.map((t) => momentRef.collection("songs").doc(t.trackId))) : [];
    const mine = people.slice(0, 10);
    const entries = found.tracks.length
      ? await reader.getAll(...mine.flatMap((p) => found.tracks.map((t) => momentRef.collection("entries").doc(core.entryId(p.registrationId, t.trackId)))))
      : [];
    const results = found.tracks.map((t, i) => {
      const song = songs[i].exists ? songs[i].data() : null;
      return {
        trackId: t.trackId,
        title: t.title,
        artists: t.artists,
        explicit: t.explicit,
        spotifyUrl: t.spotifyUrl,
        cover: t.cover,
        inPlaylist: core.isInPlaylist(song),
        supporters: song ? song.supporters || 0 : 0,
        needsReview: t.explicit || (!!song && ["pending", "rejected", "removed"].includes(song.decision)),
        alreadyAdded: mine.filter((p, pi) => entries[pi * found.tracks.length + i].exists && entries[pi * found.tracks.length + i].data().status === "active").map((p) => p.registrationId),
      };
    });
    return { results, hasMore: found.hasMore, page: input.page };
  }

  // Shared preamble. `visible: false` lets the owner withdraw from a hidden or
  // closed moment (always possible, spec 4).
  async function loadBase(tx, uid, input, now, { visible }) {
    const parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const receiptRef = momentRef.collection("receipts").doc(input.requestId);
    const profile = await readProfile(tx, db, uid, input.stakeId);
    const [activity, registration, momentSnap, receipt, stateSnap, fenceSnap] = await tx.getAll(
      parent,
      parent.collection("registrations").doc(input.registrationId),
      momentRef,
      receiptRef,
      sync.stateRefOf(momentRef),
      sync.fenceRefOf(momentRef, input.registrationId),
    );
    if (!activity.exists) throw new HttpsError("not-found", "Momento non più disponibile.");
    const moment = playlistOrThrow(momentSnap);
    assertOwnership(input, uid, registration);
    if (visible && (!visibleToParticipants(moment, now) || !visibleActivity(activity.data())))
      throw new HttpsError("not-found", "Momento non più disponibile.");
    if (receipt.exists) {
      const r = receipt.data();
      if (r.uid !== uid || r.action !== input.action || r.registrationId !== input.registrationId)
        throw new HttpsError("invalid-argument", "La stessa richiesta non può cambiare contenuto.");
    }
    return { parent, momentRef, receiptRef, receipt: receipt.exists ? receipt.data() : null, profile, activity, registration, moment, stateSnap, fenceSnap, now };
  }
  const assertOpen = (base, now) => {
    if (!isMomentRegistrationActive(base.registration.data()))
      throw new HttpsError("failed-precondition", "L'iscrizione all'attività non è attiva.");
    if (!isParticipationOpen(base.moment, now) || !visibleToParticipants(base.moment, now))
      throw new HttpsError("failed-precondition", "Le proposte sono chiuse.", { reason: "closed" });
  };
  // Cap in the transaction that writes: only ACTIVE proposals count.
  async function usageOf(tx, momentRef, registrationId) {
    const docs = await readAll(tx, momentRef.collection("entries").where("registrationId", "==", registrationId).where("status", "==", "active"));
    return docs.map((d) => d.data()).filter(countsAsUsed).length;
  }
  const assertCap = async (tx, base, registrationId) => {
    const max = maxOf(base.moment);
    if (max === null) return;
    if (core.capReached(await usageOf(tx, base.momentRef, registrationId), max))
      throw new HttpsError("resource-exhausted", `Hai usato le tue ${max} canzoni: togline una per aggiungerne un'altra.`, { reason: "cap_reached" });
  };
  function writeReceipt(tx, base, uid, input, fields) {
    tx.create(base.receiptRef, {
      uid,
      action: input.action,
      registrationId: input.registrationId,
      noop: false,
      createdAt: Timestamp.fromDate(clock()),
      ...fields,
    });
  }

  // Plain reads, no writes, no Spotify: who is asking, may they add, is it open.
  // The transaction re-verifies everything; this only keeps a stranger from
  // costing a Spotify lookup.
  async function precheckAdd(uid, input, now) {
    const reader = plainReader(db),
      parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const [profile, activity, registration, momentSnap, receipt, rows] = await Promise.all([
      readProfile(reader, db, uid, input.stakeId),
      parent.get(),
      parent.collection("registrations").doc(input.registrationId).get(),
      momentRef.get(),
      momentRef.collection("receipts").doc(input.requestId).get(),
      readPeopleRows(reader, parent, uid),
    ]);
    if (receipt.exists) return { replay: true };
    if (!activity.exists) throw new HttpsError("not-found", "Momento non più disponibile.");
    const moment = playlistOrThrow(momentSnap);
    assertOwnership(input, uid, registration);
    if (!visibleToParticipants(moment, now) || !visibleActivity(activity.data()))
      throw new HttpsError("not-found", "Momento non più disponibile.");
    if (!actorCanSearch(profile, rows, uid, now))
      throw new HttpsError("failed-precondition", "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante.", { reason: "under_age" });
    if (!isMomentRegistrationActive(registration.data()))
      throw new HttpsError("failed-precondition", "L'iscrizione all'attività non è attiva.");
    if (!isParticipationOpen(moment, now)) throw new HttpsError("failed-precondition", "Le proposte sono chiuse.", { reason: "closed" });
    return { replay: false, moment };
  }

  // Cap exemption, only for a track added through the link of a playlist the
  // account already had: on Spotify, never put there by the app (not in
  // `managedUris`), seen by a read sent after the managed row was found
  // missing. The cached read only picks the candidates; a candidate costs one
  // fresh read. Unknown (Spotify slow or paused) = not exempt.
  async function linkCandidate(input, moment) {
    const pl = moment?.playlist || {};
    const playlistId = pl.spotifyPlaylistId || null;
    if (core.playlistSource(pl) !== "existing" || !playlistId) return null;
    const has = (r) => !!r && r.items.some((i) => i.trackId === input.trackId);
    const cached = await remoteTracks(deps, { stakeId: input.stakeId, playlistId });
    if (!has(cached)) return null;
    const checkedAt = clock().getTime();
    const momentRef = db.doc(`${activityPath(input)}/moments/${input.momentId}`);
    if (managedFor(await momentRef.collection("managedUris").doc(input.trackId).get(), playlistId)) return null;
    const fresh = await remoteTracks(deps, { stakeId: input.stakeId, playlistId, fresh: true });
    if (!has(fresh) || fresh.fetchedAt < checkedAt) return null;
    return { playlistId, checkedAt };
  }
  // Same check inside the transaction: same playlist and still not managed.
  // Other +1s on the same track (or a retry of this transaction) do not
  // matter: the app puts a track there only through `managedUris`.
  async function linkStillHolds(tx, base, link, trackId) {
    if (!link) return false;
    const pl = base.moment.playlist || {};
    if (core.playlistSource(pl) !== "existing" || pl.spotifyPlaylistId !== link.playlistId) return false;
    const managedSnap = await tx.get(base.momentRef.collection("managedUris").doc(trackId));
    return !managedFor(managedSnap, link.playlistId);
  }

  async function proposeSong(uid, input, now) {
    const pre = await precheckAdd(uid, input, now);
    const songDoc = await db.doc(`${activityPath(input)}/moments/${input.momentId}/songs/${input.trackId}`).get();
    let meta = null;
    if (!songDoc.exists && !pre.replay) {
      limiter(uid); // unknown songs cost a Spotify lookup: same limit as the search
      meta = await guardedSpotify(deps, input.stakeId, () => spotify.getTrack(input.trackId)).catch(mapSpotify);
    }
    const link = pre.replay ? null : await linkCandidate(input, pre.moment);
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { visible: true });
      if (base.receipt) return base.receipt.result;
      const entryRef = base.momentRef.collection("entries").doc(core.entryId(input.registrationId, input.trackId)),
        songRef = base.momentRef.collection("songs").doc(input.trackId);
      const [entrySnap, songSnap] = await tx.getAll(entryRef, songRef);
      const current = entrySnap.exists ? entrySnap.data() : null,
        song = songSnap.exists ? songSnap.data() : null;
      // Server age guard on the ACTING user (missing birth date = under 14).
      const rows = await readPeopleRows(tx, base.parent, uid);
      if (!actorCanSearch(base.profile, rows, uid, now))
        throw new HttpsError("failed-precondition", "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante.", { reason: "under_age" });
      if (current?.status === "active") {
        // Already supporting: a no-op, never a second +1.
        const result = { entry: entryResult(entryRef.id, current, song), alreadyInPlaylist: current.capExempt === true };
        writeReceipt(tx, base, uid, input, { entryId: entryRef.id, trackId: input.trackId, noop: true, result });
        return result;
      }
      assertOpen(base, now);
      if (!song && !meta) throw new HttpsError("aborted", "Riprova.");
      // Added through the link (re-checked here): the proposal is a +1 that
      // never uses the cap and never makes the app want the track.
      const alreadyInPlaylist = await linkStillHolds(tx, base, link, input.trackId);
      if (!alreadyInPlaylist) await assertCap(tx, base, input.registrationId);
      const outcome = core.proposalOutcome(song, (song || meta).explicit === true);
      const ts = Timestamp.fromDate(now);
      const nextSong = {
        ...(song || { ...songFields(meta), trackId: input.trackId, reportCount: 0, createdAt: ts, decidedBy: null, decidedAt: null, lastRequestId: null, lastRequestAction: null }),
        decision: outcome.decision,
        decisionPrevious: outcome.decisionPrevious,
        reproposed: outcome.reproposed ? true : song?.reproposed === true,
        supporters: (song?.supporters || 0) + 1,
        payingSupporters: core.payingOf(song) + (alreadyInPlaylist ? 0 : 1),
        revision: (song?.revision || 0) + (!song || outcome.reproposed ? 1 : 0),
        updatedAt: ts,
      };
      nextSong.inPlaylist = core.isInPlaylist(nextSong);
      if (song) tx.update(songRef, nextSong);
      else tx.create(songRef, nextSong);
      const patch = {
        registrationId: input.registrationId,
        ownerUids: [uid],
        kind: "track",
        trackId: input.trackId,
        status: "active",
        withdrawnReason: null,
        capExempt: alreadyInPlaylist,
        revision: (current?.revision || 0) + 1,
        lastRequestId: input.requestId,
        lastRequestAction: "proposeSong",
        titleSnapshot: base.moment.title,
        startsAtSnapshot: base.moment.startsAt,
        createdAt: current?.createdAt || ts,
        updatedAt: ts,
      };
      if (current) tx.update(entryRef, patch);
      else tx.create(entryRef, patch);
      sync.fenceRegistration(tx, base.momentRef, input.registrationId);
      if (core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.stateSnap, now);
      const result = { entry: entryResult(entryRef.id, patch, nextSong), alreadyInPlaylist };
      writeReceipt(tx, base, uid, input, { entryId: entryRef.id, trackId: input.trackId, entryAfter: patch.revision, songRevisionAfter: nextSong.revision, result });
      return result;
    });
  }

  async function requestSong(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { visible: true });
      if (base.receipt) return base.receipt.result;
      assertOpen(base, now);
      const entryRef = base.momentRef.collection("entries").doc(core.requestEntryId(input.registrationId, input.requestId));
      const mineDocs = await readAll(tx, base.momentRef.collection("entries").where("registrationId", "==", input.registrationId).where("kind", "==", "request"));
      const mine = mineDocs.map((d) => d.data());
      if (mine.filter((e) => e.status === "active" && (e.requestState || "open") === "open").length >= core.MAX_ACTIVE_REQUESTS)
        throw new HttpsError("resource-exhausted", "Hai già molte richieste in attesa.", { reason: "too_many_requests" });
      if (maxOf(base.moment) === null) {
        // No cap: at most 10 hand-written requests per hour per registration.
        const recent = mine.filter((e) => now.getTime() - (e.createdAt?.toMillis?.() || 0) < HOUR_MS).length;
        if (recent >= core.MAX_REQUESTS_PER_HOUR_UNCAPPED)
          throw new HttpsError("resource-exhausted", "Troppe richieste in poco tempo. Riprova più tardi.", { reason: "too_many_requests" });
      } else await assertCap(tx, base, input.registrationId);
      const ts = Timestamp.fromDate(now);
      const doc = {
        registrationId: input.registrationId,
        ownerUids: [uid],
        kind: "request",
        request: { title: input.title, artist: input.artist },
        requestState: "open",
        status: "active",
        withdrawnReason: null,
        revision: 1,
        lastRequestId: input.requestId,
        lastRequestAction: "requestSong",
        titleSnapshot: base.moment.title,
        startsAtSnapshot: base.moment.startsAt,
        createdAt: ts,
        updatedAt: ts,
      };
      tx.create(entryRef, doc);
      sync.fenceRegistration(tx, base.momentRef, input.registrationId);
      const result = { entry: entryResult(entryRef.id, doc, null) };
      writeReceipt(tx, base, uid, input, { entryId: entryRef.id, trackId: null, entryAfter: 1, result });
      return result;
    });
  }

  // Active -> withdrawn. Allowed on closed and hidden moments too.
  function applyWithdraw(tx, base, { entryRef, current, songRef, song, ts }) {
    const patch = { status: "withdrawn", withdrawnReason: "participant", revision: (current.revision || 0) + 1, ownerUids: current.ownerUids, updatedAt: ts };
    tx.update(entryRef, patch);
    let nextSong = song;
    if (song) {
      const supporters = Math.max(0, (song.supporters || 0) - 1);
      const payingSupporters = Math.max(0, core.payingOf(song) - (current.capExempt === true ? 0 : 1));
      // A re-proposal that loses its only supporter goes back to its old decision.
      const revert = song.reproposed === true && supporters === 0 && song.decision === "pending";
      nextSong = {
        ...song,
        supporters,
        payingSupporters,
        ...(revert ? { decision: song.decisionPrevious, decisionPrevious: song.decision, reproposed: false, revision: (song.revision || 0) + 1 } : {}),
        updatedAt: ts,
      };
      nextSong.inPlaylist = core.isInPlaylist(nextSong);
      tx.update(songRef, {
        supporters,
        payingSupporters,
        decision: nextSong.decision,
        decisionPrevious: nextSong.decisionPrevious ?? null,
        reproposed: nextSong.reproposed === true,
        revision: nextSong.revision || 0,
        inPlaylist: nextSong.inPlaylist,
        updatedAt: ts,
      });
    }
    if (song && core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.stateSnap, base.now);
    return { patch, nextSong };
  }
  async function loadEntry(tx, base, input, entryId) {
    if (!entryId.startsWith(`${input.registrationId}__`)) throw new HttpsError("permission-denied", "Proposta non valida.");
    const entryRef = base.momentRef.collection("entries").doc(entryId);
    const entrySnap = await tx.get(entryRef);
    if (!entrySnap.exists) throw new HttpsError("not-found", "Proposta non trovata.");
    const current = entrySnap.data();
    if (current.registrationId !== input.registrationId || !["track", "request"].includes(current.kind))
      throw new HttpsError("invalid-argument", "Proposta non valida.");
    const songRef = current.kind === "track" ? base.momentRef.collection("songs").doc(current.trackId) : null;
    const songSnap = songRef ? await tx.get(songRef) : null;
    return { entryRef, current, songRef, song: songSnap?.exists ? songSnap.data() : null };
  }

  async function withdrawSong(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { visible: false });
      if (base.receipt) return base.receipt.result;
      const loaded = await loadEntry(tx, base, input, input.entryId);
      if (loaded.current.status === "withdrawn" && loaded.current.withdrawnReason === "moderated") {
        // Ritira on a proposal a leader took out: it is gone for good, a later
        // Ripristina of the song does not bring it back. No supporter moves.
        const patch = { withdrawnReason: "participant", revision: (loaded.current.revision || 0) + 1, updatedAt: Timestamp.fromDate(now) };
        tx.update(loaded.entryRef, patch);
        const result = { entry: entryResult(loaded.entryRef.id, { ...loaded.current, ...patch }, loaded.song) };
        writeReceipt(tx, base, uid, input, { entryId: loaded.entryRef.id, trackId: loaded.current.trackId || null, noop: true, result });
        return result;
      }
      if (loaded.current.status === "withdrawn") {
        const result = { entry: entryResult(loaded.entryRef.id, loaded.current, loaded.song) };
        writeReceipt(tx, base, uid, input, { entryId: loaded.entryRef.id, trackId: loaded.current.trackId || null, noop: true, result });
        return result;
      }
      const { patch, nextSong } = applyWithdraw(tx, base, { ...loaded, ts: Timestamp.fromDate(now) });
      const result = { entry: entryResult(loaded.entryRef.id, { ...loaded.current, ...patch }, nextSong) };
      writeReceipt(tx, base, uid, input, { entryId: loaded.entryRef.id, trackId: loaded.current.trackId || null, entryAfter: patch.revision, songRevisionAfter: nextSong?.revision ?? null, result });
      return result;
    });
  }

  // Undo = inverse of a receipt, only if every touched entity is still at the
  // revision the action left it.
  async function undo(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { visible: false });
      if (base.receipt) return base.receipt.result;
      const targetSnap = await tx.get(base.momentRef.collection("receipts").doc(input.undoOf));
      const t = targetSnap.exists ? targetSnap.data() : null;
      const okAction = input.action === "undoWithdraw" ? ["withdrawSong"] : ["proposeSong", "requestSong"];
      if (!t || t.uid !== uid || t.registrationId !== input.registrationId || t.noop || !okAction.includes(t.action)) throw changedError();
      const loaded = await loadEntry(tx, base, input, t.entryId);
      if ((loaded.current.revision || 0) !== t.entryAfter) throw changedError();
      if (loaded.current.kind === "track" && (loaded.song?.revision ?? null) !== t.songRevisionAfter) throw changedError();
      const ts = Timestamp.fromDate(now);
      let result;
      if (input.action === "undoPropose") {
        if (loaded.current.status !== "active") throw changedError();
        const { patch, nextSong } = applyWithdraw(tx, base, { ...loaded, ts });
        result = { entry: entryResult(loaded.entryRef.id, { ...loaded.current, ...patch }, nextSong) };
        writeReceipt(tx, base, uid, input, { entryId: loaded.entryRef.id, noop: true, result });
        return result;
      }
      if (loaded.current.status !== "withdrawn" || loaded.current.withdrawnReason !== "participant") throw changedError();
      assertOpen(base, now);
      // Never a way around the cap; an entry born on a song already in the
      // playlist keeps its exemption.
      if (loaded.current.capExempt !== true) await assertCap(tx, base, input.registrationId);
      const patch = { status: "active", withdrawnReason: null, revision: (loaded.current.revision || 0) + 1, updatedAt: ts };
      tx.update(loaded.entryRef, patch);
      let nextSong = loaded.song;
      if (loaded.song) {
        // Coming back is a new proposal: on a rejected or removed song it is a
        // re-proposal (pending, never straight into the playlist).
        const outcome = core.proposalOutcome(loaded.song, loaded.song.explicit === true);
        nextSong = {
          ...loaded.song,
          decision: outcome.decision,
          decisionPrevious: outcome.decisionPrevious,
          reproposed: outcome.reproposed ? true : loaded.song.reproposed === true,
          supporters: (loaded.song.supporters || 0) + 1,
          payingSupporters: core.payingOf(loaded.song) + (loaded.current.capExempt === true ? 0 : 1),
          revision: (loaded.song.revision || 0) + (outcome.reproposed ? 1 : 0),
        };
        nextSong.inPlaylist = core.isInPlaylist(nextSong);
        tx.update(loaded.songRef, {
          supporters: nextSong.supporters,
          payingSupporters: nextSong.payingSupporters,
          decision: nextSong.decision,
          decisionPrevious: nextSong.decisionPrevious ?? null,
          reproposed: nextSong.reproposed === true,
          revision: nextSong.revision,
          inPlaylist: nextSong.inPlaylist,
          updatedAt: ts,
        });
      }
      sync.fenceRegistration(tx, base.momentRef, input.registrationId);
      if (loaded.song && core.isInPlaylist(loaded.song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.stateSnap, now);
      result = { entry: entryResult(loaded.entryRef.id, { ...loaded.current, ...patch }, nextSong) };
      writeReceipt(tx, base, uid, input, { entryId: loaded.entryRef.id, noop: true, result });
      return result;
    });
  }

  // Reports live apart from entries: they use no cap and no supporter.
  async function report(uid, input, now, on) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { visible: true });
      if (base.receipt) return base.receipt.result;
      if (!isMomentRegistrationActive(base.registration.data()))
        throw new HttpsError("failed-precondition", "L'iscrizione all'attività non è attiva.");
      const reportRef = base.momentRef.collection("songReports").doc(core.reportId(input.trackId, uid)),
        songRef = base.momentRef.collection("songs").doc(input.trackId);
      const [existing, songSnap] = await tx.getAll(reportRef, songRef);
      const song = songSnap.exists ? songSnap.data() : null;
      const result = { reported: on };
      if (existing.exists === on) {
        writeReceipt(tx, base, uid, input, { noop: true, result });
        return result;
      }
      if (!song || (on && !core.isInPlaylist(song))) throw new HttpsError("not-found", "Canzone non più in playlist.");
      const ts = Timestamp.fromDate(now);
      if (on) tx.create(reportRef, { uid, trackId: input.trackId, createdAt: ts });
      else tx.delete(reportRef);
      tx.update(songRef, { reportCount: Math.max(0, (song.reportCount || 0) + (on ? 1 : -1)), updatedAt: ts });
      writeReceipt(tx, base, uid, input, { result });
      return result;
    });
  }

  return async function handleParticipant({ uid, input }) {
    const now = clock();
    if (input.action === "searchSongs") return searchSongs(uid, input, now);
    if (input.action === "covers") return { playlist: await view(uid, input, now) };
    let result;
    if (input.action === "proposeSong") result = await proposeSong(uid, input, now);
    else if (input.action === "requestSong") result = await requestSong(uid, input, now);
    else if (input.action === "withdrawSong") result = await withdrawSong(uid, input, now);
    else if (input.action === "undoWithdraw" || input.action === "undoPropose") result = await undo(uid, input, now);
    else result = await report(uid, input, now, input.action === "reportSong");
    return { ...result, playlist: await view(uid, input, now) };
  };
}

// --- system paths (registration reconciler, account deletion) ----------------
// Withdraws (or restores) entries inside one transaction, keeping `supporters`
// and the desired revision in step. Entries restored on a rejected/removed
// song stay withdrawn as `moderated` (they come back with the song). Entries
// already out as `moderated` are re-tagged with the new reason when the person
// goes away, so a later Ripristina of the song can never bring them back.
async function setEntriesActive(tx, { momentRef, moment, entries, active, reason, ownerUids, now }) {
  const trackIds = [...new Set(entries.filter((e) => e.data().kind === "track").map((e) => e.data().trackId))];
  const [stateSnap, ...songSnaps] = await tx.getAll(sync.stateRefOf(momentRef), ...trackIds.map((id) => momentRef.collection("songs").doc(id)));
  const songs = new Map(songSnaps.filter((s) => s.exists).map((s) => [s.id, { ...s.data() }]));
  const before = new Map([...songs].map(([id, s]) => [id, core.isInPlaylist(s)]));
  const ts = Timestamp.fromDate(now);
  const touched = new Set();
  let changed = false;
  for (const entry of entries) {
    const data = entry.data();
    if (!active && data.status === "withdrawn" && data.withdrawnReason === "moderated") {
      tx.update(entry.ref, {
        withdrawnReason: reason,
        ...(ownerUids ? { ownerUids } : {}),
        revision: (data.revision || 0) + 1,
        updatedAt: ts,
      });
      changed = true;
      continue;
    }
    const isActive = data.status === "active";
    if (active === isActive) continue;
    changed = true;
    const song = data.kind === "track" ? songs.get(data.trackId) : null;
    const parked = active && song && (song.decision === "rejected" || song.decision === "removed");
    tx.update(entry.ref, {
      status: active && !parked ? "active" : "withdrawn",
      withdrawnReason: active ? (parked ? "moderated" : null) : reason,
      restoreBlockedReason: null,
      ...(ownerUids ? { ownerUids } : {}),
      revision: (data.revision || 0) + 1,
      lastRequestId: null,
      lastRequestAction: null,
      updatedAt: ts,
    });
    if (song && !parked) {
      const paying = core.payingOf(song);
      song.supporters = Math.max(0, (song.supporters || 0) + (active ? 1 : -1));
      song.payingSupporters = Math.max(0, paying + (data.capExempt === true ? 0 : active ? 1 : -1));
      touched.add(data.trackId);
    }
  }
  if (!changed) return false;
  let setChanged = false;
  for (const id of touched) {
    const song = songs.get(id);
    song.inPlaylist = core.isInPlaylist(song);
    tx.update(momentRef.collection("songs").doc(id), {
      supporters: song.supporters,
      payingSupporters: song.payingSupporters,
      inPlaylist: song.inPlaylist,
      updatedAt: ts,
    });
    if (song.inPlaylist !== before.get(id)) setChanged = true;
  }
  if (setChanged) sync.bumpDesired(tx, momentRef, stateSnap, now);
  return true;
}

// Registration changed (cancelled, reactivated, ownership moved): playlist moments.
// Ownership is judged on the ACTIVE entries only; the owner list of entries
// that are already withdrawn is never rewritten (it would poison later checks).
async function reconcilePlaylistRegistration(tx, db, { parent, momentRef, registrationId, clock }) {
  const [registration, momentSnap] = await tx.getAll(parent.collection("registrations").doc(registrationId), momentRef);
  if (!momentSnap.exists || momentSnap.data().type !== "playlist") return;
  const moment = momentSnap.data();
  const entries = await readAll(tx, momentRef.collection("entries").where("registrationId", "==", registrationId));
  if (!entries.length) return;
  const owner = registration.exists ? registrationOwnerUid(registrationId, registration.data()) : null;
  const ownerProfile = owner ? await tx.get(db.doc(`users/${owner}`)) : null;
  const now = clock();
  const active = ownerProfile?.exists && isMomentRegistrationActive(registration.data());
  const sameOwner = owner && entries.filter((e) => e.data().status === "active").every((e) => (e.data().ownerUids || []).includes(owner));
  if (!active || !sameOwner) {
    await setEntriesActive(tx, {
      momentRef,
      moment,
      entries,
      active: false,
      reason: sameOwner ? "registration_inactive" : "ownership_changed",
      now,
    });
    return;
  }
  const restorable = entries.filter(
    (e) => e.data().status === "withdrawn" && e.data().withdrawnReason === "registration_inactive" && (e.data().ownerUids || []).includes(owner),
  );
  if (!restorable.length) return;
  const activity = await tx.get(parent);
  if (activity.exists && visibleActivity(activity.data()) && isParticipationOpen(moment, now))
    // Restored even above the cap: the cap only gates new additions.
    await setEntriesActive(tx, { momentRef, moment, entries: restorable, active: true, now });
}

// Account deleted: one entry. Returns true when something changed.
async function cleanupPlaylistEntry(tx, { entryRef, uid, now }) {
  const momentRef = entryRef.parent.parent;
  const [entry, momentSnap] = await tx.getAll(entryRef, momentRef);
  if (!entry.exists || !(entry.data().ownerUids || []).includes(uid)) return false;
  const remaining = entry.data().ownerUids.filter((id) => id !== uid);
  if (!momentSnap.exists) {
    tx.update(entry.ref, { ownerUids: remaining, status: "withdrawn", withdrawnReason: "account_deleted" });
    return true;
  }
  const changed = await setEntriesActive(tx, {
    momentRef,
    moment: momentSnap.data(),
    entries: [entry],
    active: false,
    reason: "account_deleted",
    ownerUids: remaining,
    now,
  });
  if (!changed) tx.update(entry.ref, { ownerUids: remaining, updatedAt: Timestamp.fromDate(now) });
  return true;
}

module.exports = {
  createPlaylistAdmin,
  createPlaylistParticipant,
  createSearchLimiter,
  ensureSpotifyPlaylist,
  participantPlaylistView,
  attachCovers,
  reconcilePlaylistRegistration,
  cleanupPlaylistEntry,
  readProfile,
  unavailable,
  readAll,
};
