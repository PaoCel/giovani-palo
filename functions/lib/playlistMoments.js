// Operations of the `playlist` moment: participant proposals, admin
// moderation, manage view, Spotify playlist creation. Firestore is the truth;
// Spotify is aligned by playlistSync.js. Contract: docs/PLAYLIST_SPOTIFY.md.
const { Timestamp, FieldValue } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { randomUUID } = require("node:crypto");
const { runTransactionWithRetry } = require("./transactionRetry");
const { participantNameFromRegistration } = require("./recordNight");
const {
  MAX_PEOPLE,
  isMomentRegistrationActive,
  registrationOwnerUid,
  isParticipationOpen,
} = require("./momentsCore");
const { readPeopleRows, peopleFromRows, plainReader } = require("./momentPeople");
const core = require("./playlistCore");
const sync = require("./playlistSync");
const { connectionView } = require("./spotifyConnect");

const MAX_ENTRIES_READ = 1000;
const SEARCH_LIMIT = 15;
const SEARCH_WINDOW_MS = 60 * 1000;

const spotifyUrlOf = (id) => `https://open.spotify.com/track/${id}`;
const activityPath = (i) => `stakes/${i.stakeId}/activities/${i.activityId}`;
const visibleActivity = (a) => a.status !== "draft" && a.status !== "cancelled";
const iso = (v) => v?.toDate?.().toISOString() || null;

function unavailable() {
  return new HttpsError("unavailable", "Spotify non risponde, riprova tra poco.", {
    reason: "spotify-unavailable",
  });
}
// Maps a SpotifyError to a clean error the client can turn into the
// "write it yourself" fallback. Anything but not_found counts as unavailable.
function mapSpotify(error) {
  if (error?.name !== "SpotifyError") throw error;
  if (error.kind === "not_found" || error.kind === "bad_request")
    throw new HttpsError("not-found", "Canzone non trovata.", { reason: "track-not-found" });
  throw unavailable();
}

function createSearchLimiter({ limit = SEARCH_LIMIT, windowMs = SEARCH_WINDOW_MS, clock = () => new Date() } = {}) {
  const hits = new Map();
  return (uid) => {
    const now = clock().getTime();
    const recent = (hits.get(uid) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(uid, recent);
      throw new HttpsError("resource-exhausted", "Troppe ricerche. Riprova tra un minuto.", {
        reason: "search-rate-limited",
      });
    }
    recent.push(now);
    hits.set(uid, recent);
    if (hits.size > 5000) hits.delete(hits.keys().next().value);
  };
}

async function readProfile(reader, db, uid, stakeId, adminOnly = false) {
  const snap = await reader.get(db.doc(`users/${uid}`));
  if (!snap.exists)
    throw new HttpsError("permission-denied", "Il profilo non è più disponibile.");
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
    decision: song?.decision || null,
    inPlaylist: core.isInPlaylist(song),
  };
}

// --- views ------------------------------------------------------------------
// What a participant sees: songs in the playlist (no names), own proposals.
async function buildParticipantView(reader, { momentRef, moment, allowedRegistrationIds, uid, canSearch }) {
  const pl = moment.playlist || {};
  const [songsSnap, entriesSnap] = await Promise.all([
    reader.get(momentRef.collection("songs").where("inPlaylist", "==", true).limit(core.MAX_PLAYLIST_SONGS)),
    reader.get(momentRef.collection("entries").where("ownerUids", "array-contains", uid).limit(MAX_ENTRIES_READ)),
  ]);
  const own = entriesSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => allowedRegistrationIds.has(e.registrationId));
  const songs = new Map(songsSnap.docs.map((d) => [d.id, d.data()]));
  const missing = [
    ...new Set(own.filter((e) => e.kind === "track" && e.status === "active" && !songs.has(e.trackId)).map((e) => e.trackId)),
  ];
  const extra = missing.length ? await reader.getAll(...missing.map((id) => momentRef.collection("songs").doc(id))) : [];
  const allSongs = new Map(songs);
  for (const s of extra) if (s.exists) allSongs.set(s.id, s.data());

  const mineBy = new Map(),
    reportedBy = new Map();
  for (const e of own) {
    if (e.kind === "report") {
      reportedBy.set(e.trackId, [...(reportedBy.get(e.trackId) || []), e.registrationId]);
    } else if (e.kind === "track" && e.status === "active") {
      mineBy.set(e.trackId, [...(mineBy.get(e.trackId) || []), e.registrationId]);
    }
  }
  const usage = new Map([...allowedRegistrationIds].map((id) => [id, 0]));
  const mine = [];
  for (const e of own) {
    if (e.status !== "active" || e.kind === "report") continue;
    const song = e.kind === "track" ? allSongs.get(e.trackId) : null;
    if (e.kind === "request" || (song && core.countsTowardCap(song.decision)))
      usage.set(e.registrationId, (usage.get(e.registrationId) || 0) + 1);
    mine.push({
      entryId: e.id,
      registrationId: e.registrationId,
      kind: e.kind,
      trackId: e.trackId || null,
      title: e.kind === "request" ? e.request?.title || "" : song?.title || "",
      artists: e.kind === "request" ? [e.request?.artist || ""] : song?.artists || [],
      explicit: song?.explicit === true,
      decision: song?.decision || null,
      inPlaylist: core.isInPlaylist(song),
      revision: e.revision || 0,
      spotifyUrl: e.kind === "track" ? spotifyUrlOf(e.trackId) : null,
      cover: null,
    });
  }
  const max = pl.maxPerPerson === undefined ? core.DEFAULT_MAX_PER_PERSON : pl.maxPerPerson;
  const view = {
    maxPerPerson: max,
    openToParticipants: pl.openToParticipants === true,
    spotifyUrl: pl.openToParticipants === true ? pl.spotifyUrl || null : null,
    canSearch,
    syncDelayed: pl.syncState === "retry" || pl.syncState === "blocked",
    usage: [...usage].map(([registrationId, used]) => ({ registrationId, used, limit: max })),
    songs: songsSnap.docs
      .map((d) => ({
        trackId: d.id,
        title: d.data().title,
        artists: d.data().artists,
        explicit: d.data().explicit === true,
        spotifyUrl: spotifyUrlOf(d.id),
        supporters: d.data().supporters || 0,
        mine: mineBy.get(d.id) || [],
        reportedByMe: reportedBy.get(d.id) || [],
        cover: null,
      }))
      .sort((a, b) => b.supporters - a.supporters || a.title.localeCompare(b.title, "it")),
    mine,
  };
  // Server-only hint for the cover lookup: not enumerable, never serialised.
  Object.defineProperty(view, "playlistId", { value: pl.spotifyPlaylistId || null, enumerable: false });
  return view;
}

// Covers are mandatory wherever a Spotify song is shown. They are fetched on
// demand (cached ~10 minutes server side) and never stored in Firestore.
async function attachCovers(deps, { stakeId, playlistId }, ...lists) {
  const items = lists.flat().filter((i) => i && i.trackId);
  if (!items.length) return;
  const trackIds = [...new Set(items.map((i) => i.trackId))];
  const accessToken = playlistId
    ? await sync.tryAccessToken({ db: deps.db, spotify: deps.spotify, stakeId, clock: deps.clock })
    : null;
  let covers = new Map();
  try {
    covers = await deps.spotify.getCovers({ trackIds, playlistId, accessToken });
  } catch {
    /* best effort: the client shows a neutral placeholder */
  }
  for (const item of items) item.cover = covers.get(item.trackId) || null;
}

async function callerCanSearch(reader, db, parent, uid, profile, rows, now) {
  const own = rows.get(`user_${uid}`)?.data || null;
  return core.canSearchSongs({
    profile,
    ownRegistration: own,
    managesChildren: [...rows.keys()].some((id) => id !== `user_${uid}`),
    now,
  });
}

// Used by the participant context. `reader` is the context transaction.
async function participantPlaylistView(reader, { db, momentRef, moment, rows, people, uid, profile, now }) {
  const allowed = new Set(people.map((p) => p.registrationId));
  const canSearch = await callerCanSearch(reader, db, null, uid, profile, rows, now);
  return buildParticipantView(reader, { momentRef, moment, allowedRegistrationIds: allowed, uid, canSearch });
}

async function buildManageView(deps, { stakeId, momentRef, moment }) {
  const { db, clock } = deps;
  const pl = moment.playlist || {};
  const [songsSnap, entriesSnap, managedSnap, integSnap] = await Promise.all([
    momentRef.collection("songs").limit(core.MAX_PLAYLIST_SONGS + 1).get(),
    momentRef.collection("entries").where("status", "==", "active").limit(MAX_ENTRIES_READ * 2).get(),
    momentRef.collection("managedUris").get(),
    db.doc(`stakes/${stakeId}/integrations/spotify`).get(),
  ]);
  const entries = entriesSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((e) => e.kind !== "report");
  const regIds = [...new Set(entries.map((e) => e.registrationId))].slice(0, 1500);
  const parent = momentRef.parent.parent;
  const regSnaps = regIds.length ? await db.getAll(...regIds.map((id) => parent.collection("registrations").doc(id))) : [];
  const names = new Map(
    regSnaps.map((s, i) => [regIds[i], s.exists ? participantNameFromRegistration(s.data()) : "Iscrizione non più disponibile"]),
  );
  const supportersOf = new Map();
  for (const e of entries)
    if (e.kind === "track")
      supportersOf.set(e.trackId, [...(supportersOf.get(e.trackId) || []), { registrationId: e.registrationId, displayName: names.get(e.registrationId) }]);
  const desired = new Set(songsSnap.docs.filter((d) => d.data().inPlaylist === true).map((d) => d.id));
  const managed = new Set(managedSnap.docs.map((d) => d.id));
  const toSync = [...desired].filter((id) => !managed.has(id)).length + [...managed].filter((id) => !desired.has(id)).length;
  const integ = integSnap.exists ? integSnap.data() : null;
  const connection = connectionView(integ, clock());
  const songs = songsSnap.docs.map((d) => {
    const s = d.data();
    return {
      trackId: d.id,
      title: s.title,
      artists: s.artists,
      explicit: s.explicit === true,
      spotifyUrl: spotifyUrlOf(d.id),
      decision: s.decision,
      decisionPrevious: s.decisionPrevious || null,
      reproposed: s.reproposed === true,
      inPlaylist: s.inPlaylist === true,
      supporters: s.supporters || 0,
      supporterList: supportersOf.get(d.id) || [],
      reportCount: s.reportCount || 0,
      revision: s.revision || 0,
      cover: null,
    };
  });
  const requests = entries
    .filter((e) => e.kind === "request")
    .map((e) => ({
      entryId: e.id,
      registrationId: e.registrationId,
      displayName: names.get(e.registrationId),
      title: e.request?.title || "",
      artist: e.request?.artist || "",
      revision: e.revision || 0,
      createdAt: iso(e.createdAt),
    }));
  const view = {
    maxPerPerson: pl.maxPerPerson === undefined ? core.DEFAULT_MAX_PER_PERSON : pl.maxPerPerson,
    openToParticipants: pl.openToParticipants === true,
    spotifyUrl: pl.spotifyUrl || null,
    hasPlaylist: !!pl.spotifyPlaylistId,
    connection: { ...connection, accountMatches: !pl.accountId || pl.accountId === integ?.accountId },
    sync: {
      state: pl.syncState || "ok",
      error: pl.syncError || null,
      nextSyncAt: iso(pl.nextSyncAt),
      toSync,
    },
    songs,
    requests,
  };
  await attachCovers(deps, { stakeId, playlistId: pl.spotifyPlaylistId || null }, songs);
  return view;
}

// --- Spotify playlist creation ----------------------------------------------
// Idempotent: the creation id is stored BEFORE the Spotify call and the
// description carries `gugd:<momentId>:<id>`; a retry finds the playlist by
// marker instead of creating a second one.
async function ensureSpotifyPlaylist(deps, { uid, stakeId, momentRef, recreate = false }) {
  const { db, spotify, clock } = deps;
  const integRef = db.doc(`stakes/${stakeId}/integrations/spotify`);
  const prep = await runTransactionWithRetry(db, async (tx) => {
    await readProfile(tx, db, uid, stakeId, true);
    const [momentSnap, integSnap] = await tx.getAll(momentRef, integRef);
    const moment = playlistOrThrow(momentSnap);
    const pl = moment.playlist || {};
    const integ = integSnap.exists ? integSnap.data() : null;
    if (!integ || integ.status !== "connected")
      throw new HttpsError("failed-precondition", "Collega Spotify per pubblicarla.", {
        reason: integ?.status === "expired" ? "spotify_expired" : "spotify_not_connected",
      });
    const reusable = !recreate && pl.spotifyPlaylistId && pl.accountId === integ.accountId;
    if (reusable) return { reuse: true };
    const hadId = !recreate && !!pl.creationRequestId && !pl.spotifyPlaylistId;
    const creationRequestId = hadId ? pl.creationRequestId : randomUUID();
    if (!hadId)
      tx.update(momentRef, {
        "playlist.creationRequestId": creationRequestId,
        "playlist.spotifyPlaylistId": null,
        "playlist.spotifyUrl": null,
      });
    return { reuse: false, hadId, creationRequestId, epoch: integ.epoch, accountId: integ.accountId, title: moment.title, integ };
  });
  if (prep.reuse) return null;
  try {
    const token = await sync.accessTokenFor({ db, spotify, stakeId, integration: prep.integ, ref: integRef, clock });
    const marker = core.playlistMarker(momentRef.id, prep.creationRequestId);
    let found = prep.hadId ? await spotify.findPlaylistByMarker(token, marker) : null;
    if (!found)
      found = await spotify.createPlaylist(token, {
        name: prep.title,
        description: core.playlistDescription(momentRef.id, prep.creationRequestId),
      });
    return { spotifyPlaylistId: found.id, spotifyUrl: found.url, accountId: prep.accountId, epoch: prep.epoch };
  } catch (error) {
    if (error?.name !== "SpotifyError") throw error;
    if (error.kind === "invalid_grant")
      throw new HttpsError("failed-precondition", "Ricollega Spotify.", { reason: "spotify_expired" });
    throw unavailable();
  }
}
// Patch (dotted paths) applied by the publish/recreate transactions.
function playlistAssignment(moment, created) {
  const pl = moment.playlist || {};
  return {
    "playlist.spotifyPlaylistId": created.spotifyPlaylistId,
    "playlist.spotifyUrl": created.spotifyUrl,
    "playlist.accountId": created.accountId,
    "playlist.syncedRevision": 0,
    "playlist.syncedName": null,
    "playlist.syncState": "pending",
    "playlist.syncError": null,
    "playlist.nextSyncAt": null,
    "playlist.desiredRevision": (pl.desiredRevision || 0) + 1,
  };
}

// --- admin ------------------------------------------------------------------
function createPlaylistAdmin(deps) {
  const { db, clock, spotify } = deps;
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
      const created = await ensureSpotifyPlaylist(deps, { uid, stakeId: input.stakeId, momentRef, recreate: true });
      const result = await runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const snap = await tx.get(momentRef);
        const moment = playlistOrThrow(snap);
        if (moment.lastRequestId === input.requestId && moment.updatedBy === uid) return { revision: moment.revision, replay: true };
        if (moment.revision !== input.expectedRevision)
          throw new HttpsError("aborted", "Il momento è cambiato. Ricarica il programma prima di salvare.");
        tx.update(momentRef, {
          ...playlistAssignment(moment, created),
          revision: moment.revision + 1,
          updatedAt: Timestamp.fromDate(clock()),
          updatedBy: uid,
          lastRequestId: input.requestId,
        });
        return { revision: moment.revision + 1, replay: false };
      });
      // Old managed rows belong to the previous playlist; stale ones are harmless.
      const old = await momentRef.collection("managedUris").limit(500).get();
      await Promise.all(old.docs.map((d) => d.ref.delete()));
      sync.syncPlaylistMoment({ db, spotify, momentRef, clock }).catch(() => {});
      return { revision: result.revision, spotifyUrl: created.spotifyUrl };
    }

    if (input.action === "setOpenToParticipants") {
      return runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const moment = playlistOrThrow(await tx.get(momentRef));
        if (input.open && !moment.playlist?.spotifyUrl)
          throw new HttpsError("failed-precondition", "La playlist non è ancora stata creata.", { reason: "no_playlist" });
        if ((moment.playlist?.openToParticipants === true) !== input.open)
          tx.update(momentRef, { "playlist.openToParticipants": input.open });
        return { openToParticipants: input.open, spotifyUrl: input.open ? moment.playlist.spotifyUrl : null };
      });
    }

    if (input.action === "dismissRequest" || input.action === "matchRequest") {
      let meta = null;
      if (input.action === "matchRequest") {
        const existing = await momentRef.collection("songs").doc(input.trackId).get();
        if (!existing.exists) meta = await spotify.getTrack(input.trackId).catch(mapSpotify);
      }
      return runTransactionWithRetry(db, async (tx) => {
        await readProfile(tx, db, uid, input.stakeId, true);
        const reqRef = momentRef.collection("entries").doc(input.entryId);
        const refs = [momentRef, reqRef];
        const [momentSnap, reqSnap] = await tx.getAll(...refs);
        const moment = playlistOrThrow(momentSnap);
        const req = reqSnap.exists ? reqSnap.data() : null;
        if (!req || req.kind !== "request") throw new HttpsError("not-found", "Richiesta non trovata.");
        const now = Timestamp.fromDate(clock());
        const reason = input.action === "matchRequest" ? "matched" : "dismissed";
        if (req.status === "withdrawn" && req.lastRequestId === input.requestId && req.withdrawnReason === reason)
          return { entryId: input.entryId, status: "withdrawn", withdrawnReason: reason };
        if (req.status !== "active") throw new HttpsError("failed-precondition", "La richiesta è già stata gestita.", { reason: "request_closed" });
        if ((req.revision || 0) !== input.expectedRevision)
          throw new HttpsError("aborted", "La richiesta è cambiata. Ricarica la gestione.");
        if (input.action === "dismissRequest") {
          tx.update(reqRef, { status: "withdrawn", withdrawnReason: "dismissed", revision: (req.revision || 0) + 1, lastRequestId: input.requestId, lastRequestAction: input.action, updatedAt: now });
          return { entryId: input.entryId, status: "withdrawn", withdrawnReason: "dismissed" };
        }
        const songRef = momentRef.collection("songs").doc(input.trackId),
          newEntryRef = momentRef.collection("entries").doc(core.entryId(req.registrationId, input.trackId));
        const [songSnap, newEntrySnap] = await tx.getAll(songRef, newEntryRef);
        const song = songSnap.exists ? songSnap.data() : null;
        if (!song && !meta) throw new HttpsError("aborted", "Riprova.");
        const entry = newEntrySnap.exists ? newEntrySnap.data() : null;
        const gainsSupporter = !entry || entry.status !== "active";
        const supporters = (song?.supporters || 0) + (gainsSupporter ? 1 : 0);
        const wasIn = core.isInPlaylist(song);
        const next = {
          ...(song || { ...songFields(meta), trackId: input.trackId, reportCount: 0, decisionPrevious: null, createdAt: now }),
          decision: "approved",
          decisionPrevious: song && song.decision !== "approved" ? song.decision : song?.decisionPrevious || null,
          reproposed: false,
          decidedBy: uid,
          decidedAt: now,
          supporters,
          revision: (song?.revision || 0) + 1,
          updatedAt: now,
        };
        next.inPlaylist = core.isInPlaylist(next);
        if (song) tx.update(songRef, next);
        else tx.create(songRef, next);
        if (gainsSupporter) {
          const patch = {
            registrationId: req.registrationId,
            ownerUids: req.ownerUids,
            kind: "track",
            trackId: input.trackId,
            status: "active",
            withdrawnReason: null,
            revision: (entry?.revision || 0) + 1,
            lastRequestId: input.requestId,
            lastRequestAction: input.action,
            titleSnapshot: moment.title,
            startsAtSnapshot: moment.startsAt,
            createdAt: entry?.createdAt || now,
            updatedAt: now,
          };
          if (entry) tx.update(newEntryRef, patch);
          else tx.create(newEntryRef, patch);
        }
        tx.update(reqRef, { status: "withdrawn", withdrawnReason: "matched", matchedTrackId: input.trackId, revision: (req.revision || 0) + 1, lastRequestId: input.requestId, lastRequestAction: input.action, updatedAt: now });
        sync.fenceMoment(tx, momentRef);
        if (!wasIn && next.inPlaylist) sync.bumpDesired(tx, momentRef, moment);
        return { entryId: core.entryId(req.registrationId, input.trackId), trackId: input.trackId, decision: "approved", revision: next.revision, inPlaylist: next.inPlaylist };
      });
    }

    // approve / backToPending / reject / remove / restore
    return runTransactionWithRetry(db, async (tx) => {
      await readProfile(tx, db, uid, input.stakeId, true);
      const songRef = momentRef.collection("songs").doc(input.trackId);
      const [momentSnap, songSnap] = await tx.getAll(momentRef, songRef);
      const moment = playlistOrThrow(momentSnap);
      if (!songSnap.exists) throw new HttpsError("not-found", "Canzone non trovata.");
      const song = songSnap.data();
      if (song.lastRequestId === input.requestId && song.lastRequestAction === input.action)
        return { trackId: input.trackId, decision: song.decision, revision: song.revision, inPlaylist: song.inPlaylist === true };
      if ((song.revision || 0) !== input.expectedRevision)
        throw new HttpsError("aborted", "La canzone è cambiata. Ricarica la gestione.", { reason: "decision_changed" });
      const change = core.adminTransition(input.action, song);
      const now = Timestamp.fromDate(clock());
      const next = {
        ...change,
        reproposed: false,
        decidedBy: uid,
        decidedAt: now,
        revision: (song.revision || 0) + 1,
        lastRequestId: input.requestId,
        lastRequestAction: input.action,
        updatedAt: now,
      };
      next.inPlaylist = core.isInPlaylist({ ...song, ...next });
      tx.update(songRef, next);
      sync.fenceMoment(tx, momentRef);
      if ((song.inPlaylist === true) !== next.inPlaylist) sync.bumpDesired(tx, momentRef, moment);
      return { trackId: input.trackId, decision: next.decision, revision: next.revision, inPlaylist: next.inPlaylist };
    });
  };
}

// --- participant ------------------------------------------------------------
function createPlaylistParticipant(deps) {
  const { db, clock, spotify } = deps;
  const limiter = deps.searchLimiter || createSearchLimiter({ clock });

  // Re-validated at every call: registration exists and belongs to the caller.
  function assertOwnership(input, uid, registration) {
    if (!registration.exists || registrationOwnerUid(input.registrationId, registration.data()) !== uid)
      throw new HttpsError("permission-denied", "Puoi gestire solo la tua iscrizione o quella dei tuoi figli.");
  }
  // Proposals counted against the cap: active requests and active tracks whose
  // song is not rejected/removed. Runs in the same transaction as the write.
  async function activeUsage(tx, momentRef, registrationId) {
    const q = await tx.get(
      momentRef.collection("entries").where("registrationId", "==", registrationId).where("status", "==", "active").limit(MAX_ENTRIES_READ),
    );
    const rows = q.docs.map((d) => d.data()).filter((e) => e.kind === "track" || e.kind === "request");
    const ids = [...new Set(rows.filter((e) => e.kind === "track").map((e) => e.trackId))];
    const songs = ids.length ? await tx.getAll(...ids.map((id) => momentRef.collection("songs").doc(id))) : [];
    const decision = new Map(songs.map((s) => [s.id, s.exists ? s.data().decision : "removed"]));
    const requests = rows.filter((e) => e.kind === "request").length;
    return { used: requests + rows.filter((e) => e.kind === "track" && core.countsTowardCap(decision.get(e.trackId))).length, requests };
  }

  async function view(uid, input, now) {
    const reader = plainReader(db),
      parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const [momentSnap, profile, rows] = await Promise.all([
      momentRef.get(),
      readProfile(reader, db, uid, input.stakeId),
      readPeopleRows(reader, parent, uid),
    ]);
    const moment = playlistOrThrow(momentSnap);
    const people = peopleFromRows(rows, uid);
    const v = await participantPlaylistView(reader, { db, momentRef, moment, rows, people, uid, profile, now });
    await attachCovers(deps, { stakeId: input.stakeId, playlistId: moment.playlist?.spotifyPlaylistId || null }, v.songs, v.mine);
    return v;
  }

  async function searchSongs(uid, input, now) {
    const reader = plainReader(db),
      parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const [activity, momentSnap, profile, rows] = await Promise.all([
      parent.get(),
      momentRef.get(),
      readProfile(reader, db, uid, input.stakeId),
      readPeopleRows(reader, parent, uid),
    ]);
    const moment = playlistOrThrow(momentSnap);
    if (!activity.exists || !visibleActivity(activity.data()) || !visibleToParticipants(moment, now))
      throw new HttpsError("not-found", "Momento non più disponibile.");
    const people = peopleFromRows(rows, uid).filter((p) => p.eligible);
    if (!people.length) throw new HttpsError("permission-denied", "Serve un'iscrizione attiva all'attività.");
    if (!isParticipationOpen(moment, now))
      throw new HttpsError("failed-precondition", "Le proposte sono chiuse.", { reason: "closed" });
    if (!(await callerCanSearch(reader, db, parent, uid, profile, rows, now)))
      throw new HttpsError("failed-precondition", "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante.", { reason: "under_age" });
    limiter(uid);
    let found;
    try {
      found = await spotify.searchTracks({ q: input.q, page: input.page });
    } catch (error) {
      if (error?.name === "SpotifyError") throw unavailable();
      throw error;
    }
    const songRefs = found.tracks.map((t) => momentRef.collection("songs").doc(t.trackId));
    const songs = await reader.getAll(...songRefs);
    const mine = people.slice(0, 10);
    const entryRefs = mine.flatMap((p) => found.tracks.map((t) => momentRef.collection("entries").doc(core.entryId(p.registrationId, t.trackId))));
    const entries = await reader.getAll(...entryRefs);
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
        alreadyAdded: mine
          .filter((p, pi) => {
            const e = entries[pi * found.tracks.length + i];
            return e.exists && e.data().status === "active";
          })
          .map((p) => p.registrationId),
      };
    });
    return { results, hasMore: found.hasMore, page: input.page };
  }

  // Shared preamble for every mutating action.
  async function loadBase(tx, uid, input, now, { requireWindow }) {
    const parent = db.doc(activityPath(input)),
      momentRef = parent.collection("moments").doc(input.momentId);
    const regRef = parent.collection("registrations").doc(input.registrationId);
    const profile = await readProfile(tx, db, uid, input.stakeId);
    const [activity, registration, momentSnap] = await tx.getAll(parent, regRef, momentRef);
    if (!activity.exists) throw new HttpsError("not-found", "Momento non più disponibile.");
    const moment = playlistOrThrow(momentSnap);
    assertOwnership(input, uid, registration);
    if (!visibleToParticipants(moment, now) || !visibleActivity(activity.data()))
      throw new HttpsError("not-found", "Momento non più disponibile.");
    return { parent, momentRef, regRef, profile, activity, registration, moment, requireWindow };
  }
  const assertOpen = (base, now) => {
    if (!isMomentRegistrationActive(base.registration.data()))
      throw new HttpsError("failed-precondition", "L'iscrizione all'attività non è attiva.");
    if (!isParticipationOpen(base.moment, now))
      throw new HttpsError("failed-precondition", "Le proposte sono chiuse.", { reason: "closed" });
  };
  const assertCap = async (tx, base, registrationId) => {
    const max = base.moment.playlist?.maxPerPerson === undefined ? core.DEFAULT_MAX_PER_PERSON : base.moment.playlist.maxPerPerson;
    if (max === null) return;
    const { used } = await activeUsage(tx, base.momentRef, registrationId);
    if (core.capReached(used, max))
      throw new HttpsError("resource-exhausted", `Hai usato le tue ${max} canzoni: togline una per aggiungerne un'altra.`, { reason: "cap_reached" });
  };

  async function proposeSong(uid, input, now) {
    const songDoc = await db.doc(`${activityPath(input)}/moments/${input.momentId}/songs/${input.trackId}`).get();
    const meta = songDoc.exists ? null : await spotify.getTrack(input.trackId).catch(mapSpotify);
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { requireWindow: true });
      const entryRef = base.momentRef.collection("entries").doc(core.entryId(input.registrationId, input.trackId)),
        songRef = base.momentRef.collection("songs").doc(input.trackId);
      const [entrySnap, songSnap] = await tx.getAll(entryRef, songRef);
      const current = entrySnap.exists ? entrySnap.data() : null,
        song = songSnap.exists ? songSnap.data() : null;
      if (current?.status === "active") return { entry: entryResult(entryRef.id, current, song) }; // replay or already added
      assertOpen(base, now);
      const rows = await readPeopleRows(tx, base.parent, uid);
      if (!(await callerCanSearch(tx, db, base.parent, uid, base.profile, rows, now)))
        throw new HttpsError("failed-precondition", "Spotify permette la ricerca da 14 anni in su: scrivi titolo e cantante.", { reason: "under_age" });
      if (!song && !meta) throw new HttpsError("aborted", "Riprova.");
      await assertCap(tx, base, input.registrationId);
      const outcome = core.proposalOutcome(song, (song || meta).explicit === true);
      const ts = Timestamp.fromDate(now);
      const nextSong = {
        ...(song || { ...songFields(meta), trackId: input.trackId, reportCount: 0, createdAt: ts, decidedBy: null, decidedAt: null, lastRequestId: null, lastRequestAction: null }),
        decision: outcome.decision,
        decisionPrevious: outcome.decisionPrevious,
        reproposed: outcome.reproposed ? true : song?.reproposed === true,
        supporters: (song?.supporters || 0) + 1,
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
      sync.fenceMoment(tx, base.momentRef);
      if (core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.moment);
      return { entry: entryResult(entryRef.id, patch, nextSong) };
    });
  }

  async function requestSong(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { requireWindow: true });
      const entryRef = base.momentRef.collection("entries").doc(core.requestEntryId(input.registrationId, input.requestId));
      const entrySnap = await tx.get(entryRef);
      if (entrySnap.exists) return { entry: entryResult(entryRef.id, entrySnap.data(), null) };
      assertOpen(base, now);
      const usage = await activeUsage(tx, base.momentRef, input.registrationId);
      if (usage.requests >= core.MAX_ACTIVE_REQUESTS)
        throw new HttpsError("resource-exhausted", "Hai già molte richieste in attesa.", { reason: "too_many_requests" });
      await assertCap(tx, base, input.registrationId);
      const ts = Timestamp.fromDate(now);
      const doc = {
        registrationId: input.registrationId,
        ownerUids: [uid],
        kind: "request",
        request: { title: input.title, artist: input.artist },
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
      sync.fenceMoment(tx, base.momentRef);
      return { entry: entryResult(entryRef.id, doc, null) };
    });
  }

  // withdrawSong / undoPropose: active -> withdrawn. undoPropose also checks
  // the revision returned by proposeSong.
  async function withdraw(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { requireWindow: false });
      if (!input.entryId.startsWith(`${input.registrationId}__`))
        throw new HttpsError("permission-denied", "Proposta non valida.");
      const entryRef = base.momentRef.collection("entries").doc(input.entryId);
      const entrySnap = await tx.get(entryRef);
      if (!entrySnap.exists) throw new HttpsError("not-found", "Proposta non trovata.");
      const current = entrySnap.data();
      if (current.kind === "report" || current.registrationId !== input.registrationId)
        throw new HttpsError("invalid-argument", "Proposta non valida.");
      const songRef = current.kind === "track" ? base.momentRef.collection("songs").doc(current.trackId) : null;
      const songSnap = songRef ? await tx.get(songRef) : null;
      const song = songSnap?.exists ? songSnap.data() : null;
      if (current.status === "withdrawn") return { entry: entryResult(entryRef.id, current, song) };
      if (input.action === "undoPropose" && (current.revision || 0) !== input.expectedRevision)
        throw new HttpsError("aborted", "Non si può più annullare: è cambiata nel frattempo.", { reason: "changed" });
      const ts = Timestamp.fromDate(now);
      const patch = {
        status: "withdrawn",
        withdrawnReason: "participant",
        revision: (current.revision || 0) + 1,
        lastRequestId: input.requestId,
        lastRequestAction: input.action,
        ownerUids: [uid],
        updatedAt: ts,
      };
      tx.update(entryRef, patch);
      let nextSong = song;
      if (song) {
        const supporters = Math.max(0, (song.supporters || 0) - 1);
        // A re-proposal that loses its only supporter goes back to its old decision.
        const revert = song.reproposed === true && supporters === 0 && song.decision === "pending";
        nextSong = {
          ...song,
          supporters,
          ...(revert ? { decision: song.decisionPrevious, decisionPrevious: song.decision, reproposed: false, revision: (song.revision || 0) + 1 } : {}),
          updatedAt: ts,
        };
        nextSong.inPlaylist = core.isInPlaylist(nextSong);
        tx.update(songRef, {
          supporters,
          decision: nextSong.decision,
          decisionPrevious: nextSong.decisionPrevious ?? null,
          reproposed: nextSong.reproposed === true,
          revision: nextSong.revision || 0,
          inPlaylist: nextSong.inPlaylist,
          updatedAt: ts,
        });
      }
      sync.fenceMoment(tx, base.momentRef);
      if (song && core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.moment);
      return { entry: entryResult(entryRef.id, { ...current, ...patch }, nextSong) };
    });
  }

  async function undoWithdraw(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { requireWindow: true });
      if (!input.entryId.startsWith(`${input.registrationId}__`))
        throw new HttpsError("permission-denied", "Proposta non valida.");
      const entryRef = base.momentRef.collection("entries").doc(input.entryId);
      const entrySnap = await tx.get(entryRef);
      if (!entrySnap.exists) throw new HttpsError("not-found", "Proposta non trovata.");
      const current = entrySnap.data();
      if (current.kind === "report" || current.registrationId !== input.registrationId)
        throw new HttpsError("invalid-argument", "Proposta non valida.");
      const songSnap = current.kind === "track" ? await tx.get(base.momentRef.collection("songs").doc(current.trackId)) : null;
      const song = songSnap?.exists ? songSnap.data() : null;
      if (current.status === "active" && current.lastRequestId === input.requestId)
        return { entry: entryResult(entryRef.id, current, song) };
      if (current.status !== "withdrawn" || current.withdrawnReason !== "participant" || (current.revision || 0) !== input.expectedRevision)
        throw new HttpsError("aborted", "Non si può più annullare: è cambiata nel frattempo.", { reason: "changed" });
      assertOpen(base, now);
      if (current.kind === "request" || (song && core.countsTowardCap(song.decision))) await assertCap(tx, base, input.registrationId);
      const ts = Timestamp.fromDate(now);
      const patch = {
        status: "active",
        withdrawnReason: null,
        revision: (current.revision || 0) + 1,
        lastRequestId: input.requestId,
        lastRequestAction: "undoWithdraw",
        updatedAt: ts,
      };
      tx.update(entryRef, patch);
      let nextSong = song;
      if (song) {
        nextSong = { ...song, supporters: (song.supporters || 0) + 1 };
        nextSong.inPlaylist = core.isInPlaylist(nextSong);
        tx.update(base.momentRef.collection("songs").doc(current.trackId), { supporters: nextSong.supporters, inPlaylist: nextSong.inPlaylist, updatedAt: ts });
      }
      sync.fenceMoment(tx, base.momentRef);
      if (song && core.isInPlaylist(song) !== nextSong.inPlaylist) sync.bumpDesired(tx, base.momentRef, base.moment);
      return { entry: entryResult(entryRef.id, { ...current, ...patch }, nextSong) };
    });
  }

  async function reportSong(uid, input, now) {
    return runTransactionWithRetry(db, async (tx) => {
      const base = await loadBase(tx, uid, input, now, { requireWindow: false });
      if (!isMomentRegistrationActive(base.registration.data()))
        throw new HttpsError("failed-precondition", "L'iscrizione all'attività non è attiva.");
      const markerRef = base.momentRef.collection("entries").doc(core.reportEntryId(input.registrationId, input.trackId)),
        songRef = base.momentRef.collection("songs").doc(input.trackId);
      const [marker, songSnap] = await tx.getAll(markerRef, songRef);
      if (marker.exists) return { reported: true };
      if (!songSnap.exists || !core.isInPlaylist(songSnap.data()))
        throw new HttpsError("not-found", "Canzone non più in playlist.");
      const ts = Timestamp.fromDate(now);
      tx.create(markerRef, {
        registrationId: input.registrationId,
        ownerUids: [uid],
        kind: "report",
        trackId: input.trackId,
        status: "active",
        withdrawnReason: null,
        revision: 1,
        lastRequestId: input.requestId,
        lastRequestAction: "reportSong",
        titleSnapshot: base.moment.title,
        startsAtSnapshot: base.moment.startsAt,
        createdAt: ts,
        updatedAt: ts,
      });
      tx.update(songRef, { reportCount: (songSnap.data().reportCount || 0) + 1, updatedAt: ts });
      sync.fenceMoment(tx, base.momentRef);
      return { reported: true };
    });
  }

  return async function handleParticipant({ uid, input }) {
    const now = clock();
    if (input.action === "searchSongs") return searchSongs(uid, input, now);
    let result;
    if (input.action === "proposeSong") result = await proposeSong(uid, input, now);
    else if (input.action === "requestSong") result = await requestSong(uid, input, now);
    else if (input.action === "withdrawSong" || input.action === "undoPropose") result = await withdraw(uid, input, now);
    else if (input.action === "undoWithdraw") result = await undoWithdraw(uid, input, now);
    else result = await reportSong(uid, input, now);
    return { ...result, playlist: await view(uid, input, now) };
  };
}

// --- system paths (registration reconciler, account deletion) ----------------
// Withdraws (or restores) every active playlist entry of a registration inside
// one transaction, keeping `supporters` and the desired revision in step.
async function setEntriesActive(tx, { momentRef, moment, entries, active, reason, ownerUids, now }) {
  const trackIds = [...new Set(entries.filter((e) => e.data().kind === "track").map((e) => e.data().trackId))];
  const songSnaps = trackIds.length ? await tx.getAll(...trackIds.map((id) => momentRef.collection("songs").doc(id))) : [];
  const songs = new Map(songSnaps.filter((s) => s.exists).map((s) => [s.id, { ...s.data() }]));
  const before = new Map([...songs].map(([id, s]) => [id, core.isInPlaylist(s)]));
  const ts = Timestamp.fromDate(now);
  let changed = false;
  for (const entry of entries) {
    const data = entry.data();
    const isActive = data.status === "active";
    if (active === isActive) continue;
    changed = true;
    tx.update(entry.ref, {
      status: active ? "active" : "withdrawn",
      withdrawnReason: active ? null : reason,
      restoreBlockedReason: null,
      ...(ownerUids ? { ownerUids } : {}),
      revision: (data.revision || 0) + 1,
      lastRequestId: null,
      lastRequestAction: null,
      updatedAt: ts,
    });
    const song = data.kind === "track" ? songs.get(data.trackId) : null;
    if (song) song.supporters = Math.max(0, (song.supporters || 0) + (active ? 1 : -1));
  }
  if (!changed) return false;
  let setChanged = false;
  for (const [id, song] of songs) {
    song.inPlaylist = core.isInPlaylist(song);
    tx.update(momentRef.collection("songs").doc(id), { supporters: song.supporters, inPlaylist: song.inPlaylist, updatedAt: ts });
    if (song.inPlaylist !== before.get(id)) setChanged = true;
  }
  sync.fenceMoment(tx, momentRef);
  if (setChanged) sync.bumpDesired(tx, momentRef, moment);
  return true;
}

// Registration changed (cancelled, reactivated, ownership moved): playlist moments.
async function reconcilePlaylistRegistration(tx, db, { parent, momentRef, registrationId, clock }) {
  const [registration, momentSnap] = await tx.getAll(parent.collection("registrations").doc(registrationId), momentRef);
  if (!momentSnap.exists || momentSnap.data().type !== "playlist") return;
  const moment = momentSnap.data();
  const q = await tx.get(momentRef.collection("entries").where("registrationId", "==", registrationId).limit(MAX_ENTRIES_READ));
  const entries = q.docs.filter((d) => d.data().kind !== "report");
  if (!entries.length) return;
  const owner = registration.exists ? registrationOwnerUid(registrationId, registration.data()) : null;
  const ownerProfile = owner ? await tx.get(db.doc(`users/${owner}`)) : null;
  const now = clock();
  const active = ownerProfile?.exists && isMomentRegistrationActive(registration.data());
  const sameOwner = owner && entries.every((e) => (e.data().ownerUids || []).includes(owner));
  if (!active || !sameOwner) {
    await setEntriesActive(tx, {
      momentRef,
      moment,
      entries,
      active: false,
      reason: sameOwner ? "registration_inactive" : "ownership_changed",
      ownerUids: sameOwner && ownerProfile?.exists ? [owner] : [],
      now,
    });
    return;
  }
  const restorable = entries.filter((e) => e.data().status === "withdrawn" && e.data().withdrawnReason === "registration_inactive");
  if (!restorable.length) return;
  const activity = await tx.get(parent);
  if (activity.exists && visibleActivity(activity.data()) && isParticipationOpen(moment, now)) {
    // Restored even above the cap: the cap only gates new additions.
    await setEntriesActive(tx, { momentRef, moment, entries: restorable, active: true, now });
  }
}

// Account deleted: one entry. Returns true when something changed.
async function cleanupPlaylistEntry(tx, { entryRef, uid, now }) {
  const momentRef = entryRef.parent.parent;
  const [entry, momentSnap] = await tx.getAll(entryRef, momentRef);
  if (!entry.exists || !(entry.data().ownerUids || []).includes(uid)) return false;
  const remaining = entry.data().ownerUids.filter((id) => id !== uid);
  if (entry.data().kind === "report") {
    tx.update(entry.ref, { ownerUids: remaining, updatedAt: Timestamp.fromDate(now) });
    return true;
  }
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
  playlistAssignment,
  participantPlaylistView,
  attachCovers,
  reconcilePlaylistRegistration,
  cleanupPlaylistEntry,
  readProfile,
  unavailable,
};
