// Reconciling worker: Firestore is the truth, the Spotify playlist is aligned
// to it. Safe under retries, duplicate deliveries and crashes:
//  - a lease with a growing `fence`, re-checked before every write call;
//  - every POST/DELETE is first persisted as `syncOps/{opId}` (inflight) and
//    reconciled by whoever takes the lease next (the remote is the witness);
//  - results only count for the same `generation` (account id + playlist id);
//    the integration `epoch` is only a fence (a reconnect stops running workers
//    but never loses the managed URIs of the same account);
//  - sync bookkeeping lives in `playlistState/sync` (not on the moment) and the
//    per-registration cap fence in `playlistState/fence_<registrationId>`;
//  - the diff makes retries idempotent and removes duplicates of managed URIs.
// Never logs tokens or track data. See docs/PLAYLIST_SPOTIFY.md.
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { randomUUID } = require("node:crypto");
const { runTransactionWithRetry } = require("./transactionRetry");
const { computeSyncDiff, chunk, MAX_PLAYLIST_SONGS, playlistDescription, playlistSource } = require("./playlistCore");
const { FieldValue } = require("firebase-admin/firestore");

const LEASE_MS = 2 * 60 * 1000;
const QUOTA_WAIT_MS = 60 * 60 * 1000;
const UNAVAILABLE_WAIT_MS = 2 * 60 * 1000;
const MAX_LOOPS = 5;
const TOKEN_SKEW_MS = 60 * 1000;

class StaleWorker extends Error {
  constructor(reason) {
    super(`stale:${reason}`);
    this.name = "StaleWorker";
    this.reason = reason;
  }
}

const tokenCache = new Map(); // `${stakeId}:${epoch}` -> { token, exp }

function stakeIdOf(momentRef) {
  return momentRef.parent.parent.parent.parent.id;
}
const uriOf = (id) => `spotify:track:${id}`;
// Same account + same playlist = same generation, whatever the reconnections.
const generationOf = (integration, playlistId) => `${integration.accountId}:${playlistId}`;

const stateRefOf = (momentRef) => momentRef.collection("playlistState").doc("sync");
const fenceRefOf = (momentRef, registrationId) => momentRef.collection("playlistState").doc(`fence_${registrationId}`);

// Marks the desired set as changed. Called inside every transaction that
// changes who is (or should be) on the playlist; `stateSnap` is the state doc
// read earlier in the same transaction (reads come before writes).
function bumpDesired(tx, momentRef, stateSnap, now) {
  const st = stateSnap?.exists ? stateSnap.data() : {};
  const idle = !st.syncState || st.syncState === "ok";
  tx.set(
    stateRefOf(momentRef),
    {
      desiredRevision: (st.desiredRevision || 0) + 1,
      ...(idle ? { syncState: "pending", syncError: null, nextSyncAt: Timestamp.fromDate(now) } : {}),
    },
    { merge: true },
  );
}
// After a Spotify (re)connection: asks the existing sync trigger to run now
// instead of waiting for the sweep. Bumping `desiredRevision` is what fires
// `onPlaylistMomentChanged`; a due `nextSyncAt` makes the worker skip the
// backoff of a `retry` and keeps the sweep as the safety net. Update only
// (never set/merge: a deleted state doc must stay deleted). Returns:
//  - "recreate": the playlist belongs to another account, the caller creates a
//    new one (that write fires the trigger itself);
//  - "kicked" / "skipped" otherwise. `blocked` for reasons that have nothing to
//    do with the connection (missing playlist, too many songs) stays blocked.
async function wakeMomentSync(db, momentRef, accountId, clock = () => new Date()) {
  return runTransactionWithRetry(db, async (tx) => {
    const [moment, snap] = await tx.getAll(momentRef, stateRefOf(momentRef));
    if (!moment.exists || moment.data().type !== "playlist" || !snap.exists) return "skipped";
    const pl = moment.data().playlist || {};
    if (!pl.spotifyPlaylistId) return "skipped";
    // A playlist the previous account already had stays blocked
    // (account_changed): the admin links another one or asks for a new one.
    if (pl.accountId && pl.accountId !== accountId) return playlistSource(pl) === "existing" ? "skipped" : "recreate";
    const st = snap.data();
    // Only blocks that depend on the connection are released: a 403 is often a
    // scope or an unlisted user. Missing playlist / too many songs stay blocked.
    if (st.syncState === "blocked" && st.syncError !== "account_changed" && st.syncError !== "spotify_forbidden") return "skipped";
    tx.update(stateRefOf(momentRef), {
      desiredRevision: (st.desiredRevision || 0) + 1,
      syncState: "pending",
      syncError: null,
      nextSyncAt: Timestamp.fromDate(clock()),
    });
    return "kicked";
  });
}
// Serialisation point of the cap: one document per registration, read and
// written by every transaction that adds an active proposal for it. The moment
// document is never written by participants.
function fenceRegistration(tx, momentRef, registrationId) {
  tx.set(fenceRefOf(momentRef, registrationId), { seq: FieldValue.increment(1) }, { merge: true });
}

// Access token of the connected account, or throws SpotifyError.
async function accessTokenFor({ db, spotify, stakeId, integration, ref, clock }) {
  const key = `${stakeId}:${integration.epoch}`;
  const now = clock().getTime();
  const hit = tokenCache.get(key);
  if (hit && hit.exp > now + TOKEN_SKEW_MS) return hit.token;
  const refreshToken = spotify.decryptRefreshToken(integration.refreshTokenEnc, stakeId);
  const r = await spotify.refreshAccessToken(refreshToken);
  tokenCache.set(key, { token: r.accessToken, exp: now + r.expiresInMs });
  if (r.refreshToken && r.refreshToken !== refreshToken) {
    const enc = spotify.encryptRefreshToken(r.refreshToken, stakeId);
    await runTransactionWithRetry(db, async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.data().epoch === integration.epoch) tx.update(ref, { refreshTokenEnc: enc });
    });
  }
  return r.accessToken;
}
function forgetToken(stakeId, epoch) {
  tokenCache.delete(`${stakeId}:${epoch}`);
}
async function markExpired(db, ref, epoch, clock) {
  await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists && snap.data().epoch === epoch && snap.data().status === "connected")
      tx.update(ref, { status: "expired", updatedAt: Timestamp.fromDate(clock()) });
  });
}
// Shared by search and workers: after a 429 / QUOTA_EXCEEDED nobody calls
// Spotify for this stake until `pausedUntil`.
async function pauseIntegration(db, stakeId, untilMs) {
  const ref = db.doc(`stakes/${stakeId}/integrations/spotify`);
  await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const current = snap.data().pausedUntil?.toMillis?.() || 0;
    if (current < untilMs) tx.update(ref, { pausedUntil: Timestamp.fromMillis(untilMs) });
  });
}
async function pausedUntilMs(db, stakeId) {
  const snap = await db.doc(`stakes/${stakeId}/integrations/spotify`).get();
  return snap.exists ? snap.data().pausedUntil?.toMillis?.() || 0 : 0;
}

// `pending` and `retry` always carry a due time (the sweep queries on it);
// `ok` and `blocked` never do.
async function setSyncState(db, momentRef, state, error, nextSyncAtMs, clock = () => new Date()) {
  const stateRef = stateRefOf(momentRef);
  await runTransactionWithRetry(db, async (tx) => {
    const [moment, snap] = await tx.getAll(momentRef, stateRef);
    if (!moment.exists || moment.data().type !== "playlist") return;
    const st = snap.exists ? snap.data() : {};
    const due = state === "pending" || state === "retry" ? nextSyncAtMs || clock().getTime() : null;
    if (
      st.syncState === state &&
      (st.syncError || null) === (error || null) &&
      (st.nextSyncAt?.toMillis?.() || null) === due
    )
      return;
    tx.set(
      stateRef,
      { syncState: state, syncError: error || null, nextSyncAt: due ? Timestamp.fromMillis(due) : null },
      { merge: true },
    );
  });
}

// Maps a Spotify failure to the moment's sync state (spec: errori).
async function recordFailure({ db, momentRef, integRef, stakeId, epoch, error, clock }) {
  const now = clock().getTime();
  switch (error.kind) {
    case "rate_limited": {
      const until = now + (error.retryAfterMs || 30000);
      await pauseIntegration(db, stakeId, until);
      await setSyncState(db, momentRef, "retry", "rate_limited", until, clock);
      return { state: "retry", error: "rate_limited" };
    }
    case "quota":
      await pauseIntegration(db, stakeId, now + QUOTA_WAIT_MS);
      await setSyncState(db, momentRef, "retry", "quota_exceeded", now + QUOTA_WAIT_MS, clock);
      return { state: "retry", error: "quota_exceeded" };
    case "invalid_grant":
      await markExpired(db, integRef, epoch, clock);
      await setSyncState(db, momentRef, "retry", "spotify_expired", now + UNAVAILABLE_WAIT_MS, clock);
      return { state: "retry", error: "spotify_expired" };
    case "not_found":
      await setSyncState(db, momentRef, "blocked", "playlist_missing", null, clock);
      return { state: "blocked", error: "playlist_missing" };
    case "forbidden":
      await setSyncState(db, momentRef, "blocked", "spotify_forbidden", null, clock);
      return { state: "blocked", error: "spotify_forbidden" };
    default:
      await setSyncState(db, momentRef, "retry", "spotify_unavailable", now + UNAVAILABLE_WAIT_MS, clock);
      return { state: "retry", error: "spotify_unavailable" };
  }
}

// --- lease with fence ---------------------------------------------------------
// The fence grows on every NEW holder; a renewal keeps it. A worker whose
// lease expired and was taken over finds a bigger fence and must stop.
async function acquireLease(db, lockRef, clock) {
  const holder = randomUUID();
  return runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    const now = clock().getTime();
    const cur = snap.exists ? snap.data() : null;
    if (cur && cur.expiresAt.toMillis() > now) return null;
    const fence = (cur?.fence || 0) + 1;
    tx.set(lockRef, { holder, fence, expiresAt: Timestamp.fromMillis(now + LEASE_MS) });
    return { holder, fence };
  });
}
async function renewLease(db, lockRef, lease, clock) {
  return runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    const now = clock().getTime();
    const cur = snap.exists ? snap.data() : null;
    if (!cur || cur.holder !== lease.holder || cur.fence !== lease.fence || cur.expiresAt.toMillis() <= now) return false;
    tx.update(lockRef, { expiresAt: Timestamp.fromMillis(now + LEASE_MS) });
    return true;
  });
}
async function releaseLease(db, lockRef, lease) {
  await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    if (snap.exists && snap.data().holder === lease.holder && snap.data().fence === lease.fence) tx.delete(lockRef);
  });
}
const lockRefOf = (momentRef) => momentRef.collection("syncLocks").doc("playlist");

// Runs `fn(lease)` under the playlist lease. Returns null when it is busy.
async function withLease(db, momentRef, clock, fn) {
  const lockRef = lockRefOf(momentRef);
  const lease = await acquireLease(db, lockRef, clock);
  if (!lease) return null;
  try {
    return await fn(lease);
  } finally {
    await releaseLease(db, lockRef, lease).catch(() => {});
  }
}

// --- worker ------------------------------------------------------------------
async function reconcileInflight({ db, momentRef, generation, remoteCounts, clock }) {
  const ops = await momentRef.collection("syncOps").where("status", "==", "inflight").limit(100).get();
  for (const op of ops.docs) {
    const d = op.data();
    if (d.generation === generation) {
      // The remote is the witness of what the lost response did.
      for (const id of d.trackIds) {
        const present = (remoteCounts.get(id) || 0) > 0;
        const ref = momentRef.collection("managedUris").doc(id);
        if (d.type === "add" && present)
          await ref.set({ uri: uriOf(id), generation, addedAt: Timestamp.fromDate(clock()) });
        else if (d.type === "remove" && !present) await ref.delete();
      }
    }
    await op.ref.set({ status: "done", reconciled: true }, { merge: true });
  }
}

// Runs one reconciliation of a playlist moment. `force` ignores nextSyncAt.
async function syncPlaylistMoment({ db, spotify, momentRef, clock = () => new Date(), force = false }) {
  const stakeId = stakeIdOf(momentRef),
    integRef = db.doc(`stakes/${stakeId}/integrations/spotify`),
    lockRef = lockRefOf(momentRef),
    stateRef = stateRefOf(momentRef);
  let epoch = null;
  const outcome = await withLease(db, momentRef, clock, async (lease) => {
    // Re-checked before EVERY write call to Spotify.
    const guard = async (generation) => {
      if (!(await renewLease(db, lockRef, lease, clock))) throw new StaleWorker("lease");
      const [integ, moment] = await Promise.all([integRef.get(), momentRef.get()]);
      // The epoch is a fence: a reconnection stops running workers, the next
      // pass resumes with the same generation (same account and playlist).
      if (
        !integ.exists ||
        integ.data().status !== "connected" ||
        integ.data().epoch !== epoch ||
        generationOf(integ.data(), moment.data()?.playlist?.spotifyPlaylistId) !== generation
      )
        throw new StaleWorker("generation");
    };
    // Every write to Spotify is stamped in `remoteChangedAt`, before and
    // after (also when it fails or its answer is lost): a remote tracklist
    // read before the stamp is not trusted (views read it again).
    const stampRemote = () =>
      stateRef.update({ remoteChangedAt: Timestamp.fromDate(clock()) }).catch(() => {});
    try {
      for (let loop = 0; loop < MAX_LOOPS; loop += 1) {
        const momentSnap = await momentRef.get();
        if (!momentSnap.exists || momentSnap.data().type !== "playlist") return { skipped: "gone" };
        const moment = momentSnap.data(),
          pl = moment.playlist || {},
          st = (await stateRef.get()).data() || {};
        // Hiding a moment concerns the app, not Spotify: the sync never stops.
        if (!pl.spotifyPlaylistId) return { skipped: "no_playlist" };
        if (st.syncState === "blocked") return { skipped: "blocked" };
        if (!force && st.syncState === "retry" && st.nextSyncAt && st.nextSyncAt.toMillis() > clock().getTime())
          return { skipped: "backoff" };
        const rev = st.desiredRevision || 0;
        // A playlist the account already had keeps its own name: never renamed.
        const existing = playlistSource(pl) === "existing";
        const nameInSync = existing || st.syncedName === moment.title;
        if ((st.syncedRevision || 0) >= rev && (st.syncState || "ok") === "ok" && nameInSync) return { state: "ok" };

        const integSnap = await integRef.get();
        const integ = integSnap.exists ? integSnap.data() : null;
        if (!integ || integ.status !== "connected") {
          const error = integ?.status === "expired" ? "spotify_expired" : "spotify_not_connected";
          await setSyncState(db, momentRef, "retry", error, clock().getTime() + UNAVAILABLE_WAIT_MS, clock);
          return { state: "retry", error };
        }
        const paused = integ.pausedUntil?.toMillis?.() || 0;
        if (paused > clock().getTime()) {
          await setSyncState(db, momentRef, "retry", "rate_limited", paused, clock);
          return { state: "retry", error: "rate_limited" };
        }
        if (pl.accountId && pl.accountId !== integ.accountId) {
          await setSyncState(db, momentRef, "blocked", "account_changed", null, clock);
          return { state: "blocked", error: "account_changed" };
        }
        epoch = integ.epoch;
        const generation = generationOf(integ, pl.spotifyPlaylistId);
        const token = await accessTokenFor({ db, spotify, stakeId, integration: integ, ref: integRef, clock });

        const songs = await momentRef.collection("songs").where("inPlaylist", "==", true).limit(MAX_PLAYLIST_SONGS + 1).get();
        if (songs.size > MAX_PLAYLIST_SONGS) {
          await setSyncState(db, momentRef, "blocked", "too_many_songs", null, clock);
          return { state: "blocked", error: "too_many_songs" };
        }
        const remoteItems = await spotify.listPlaylistItems(token, pl.spotifyPlaylistId);
        const remoteCounts = new Map();
        for (const i of remoteItems) remoteCounts.set(i.trackId, (remoteCounts.get(i.trackId) || 0) + 1);
        await reconcileInflight({ db, momentRef, generation, remoteCounts, clock });

        // Managed rows of another generation (older account/playlist) restart from zero.
        const managedSnap = await momentRef.collection("managedUris").get();
        const managed = new Set();
        for (const d of managedSnap.docs) {
          if (d.data().generation === generation) managed.add(d.id);
          else await d.ref.delete();
        }
        const diff = computeSyncDiff({
          desired: new Set(songs.docs.map((d) => d.id)),
          remote: new Set(remoteCounts.keys()),
          managed,
          // Existing playlist: what was already there is never claimed.
          claim: !existing,
        });
        // Duplicates of a managed desired URI: DELETE the URI, then one POST.
        const dupes = [...managed].filter((id) => songs.docs.some((s) => s.id === id) && (remoteCounts.get(id) || 0) > 1);

        const runOp = async (type, ids) => {
          for (const part of chunk(ids, 100)) {
            await guard(generation);
            const opRef = momentRef.collection("syncOps").doc(randomUUID());
            await opRef.set({ type, trackIds: part, generation, fence: lease.fence, status: "inflight", createdAt: Timestamp.fromDate(clock()) });
            await stampRemote();
            try {
              if (type === "remove") await spotify.removeItems(token, pl.spotifyPlaylistId, part.map(uriOf));
              else await spotify.addItems(token, pl.spotifyPlaylistId, part.map(uriOf));
            } finally {
              // The cached tracklist of this instance is no longer true (even
              // when the answer is lost, the write may have landed).
              spotify.forgetPlaylist?.(pl.spotifyPlaylistId);
              await stampRemote();
            }
            for (const id of part) {
              const ref = momentRef.collection("managedUris").doc(id);
              if (type === "remove") await ref.delete();
              else await ref.set({ uri: uriOf(id), generation, addedAt: Timestamp.fromDate(clock()) });
            }
            await opRef.set({ status: "done" }, { merge: true });
          }
        };
        // Removals first, then additions.
        await runOp("remove", [...diff.toRemove, ...dupes]);
        for (const id of diff.staleManaged) await momentRef.collection("managedUris").doc(id).delete();
        await runOp("add", [...diff.toAdd, ...dupes]);
        for (const id of diff.toClaim)
          await momentRef.collection("managedUris").doc(id).set({ uri: uriOf(id), generation, addedAt: Timestamp.fromDate(clock()) });
        if (!nameInSync) {
          await guard(generation);
          await spotify.updatePlaylist(token, pl.spotifyPlaylistId, {
            name: moment.title,
            description: playlistDescription(momentRef.id, pl.creationRequestId),
          });
        }

        const finished = await runTransactionWithRetry(db, async (tx) => {
          const [cur, curInteg, curLock, curState] = await tx.getAll(momentRef, integRef, lockRef, stateRef);
          if (!cur.exists) return "gone";
          const c = cur.data();
          // Same generation, same epoch, same lease: otherwise this worker is stale.
          if (
            !curInteg.exists ||
            curInteg.data().epoch !== epoch ||
            generationOf(curInteg.data(), c.playlist?.spotifyPlaylistId) !== generation ||
            !curLock.exists ||
            curLock.data().holder !== lease.holder ||
            curLock.data().fence !== lease.fence
          )
            return "stale";
          if (((curState.exists ? curState.data() : {}).desiredRevision || 0) !== rev) return "again";
          tx.set(
            stateRef,
            {
              syncedRevision: rev,
              syncedName: moment.title,
              syncState: "ok",
              syncError: null,
              nextSyncAt: null,
            },
            { merge: true },
          );
          return "done";
        });
        if (finished === "done") {
          const done = await momentRef.collection("syncOps").where("status", "==", "done").limit(50).get();
          await Promise.all(done.docs.map((d) => d.ref.delete()));
          return { state: "ok", added: diff.toAdd.length, removed: diff.toRemove.length };
        }
        if (finished !== "again") return { skipped: finished };
      }
      await setSyncState(db, momentRef, "pending", null, null, clock);
      return { state: "pending" };
    } catch (error) {
      if (error?.name === "StaleWorker") return { skipped: error.reason };
      // A worker that lost the lease must not write a failure state over the
      // result of the one that took over.
      if (!(await renewLease(db, lockRef, lease, clock).catch(() => false))) return { skipped: "lease" };
      if (error?.name === "SpotifyError") {
        if (error.kind === "invalid_grant" || error.kind === "unauthorized") forgetToken(stakeId, epoch);
        return recordFailure({ db, momentRef, integRef, stakeId, epoch, error, clock });
      }
      // Unknown failure: leave the state retryable, never throw into a trigger loop.
      await setSyncState(db, momentRef, "retry", "sync_failed", clock().getTime() + UNAVAILABLE_WAIT_MS, clock).catch(() => {});
      return { state: "retry", error: "sync_failed" };
    }
  });
  return outcome || { skipped: "locked" };
}

// Scheduled sweep: every playlist moment that is due. The due time is part of
// the query (never filtered after the limit), so moments in backoff cannot
// starve the others. Hidden moments are swept like any other: hiding concerns
// the app, not Spotify.
async function runScheduledPlaylistSync({ db = getFirestore(), spotify, clock = () => new Date(), limit = 40 } = {}) {
  const due = await db
    .collectionGroup("playlistState")
    .where("nextSyncAt", "<=", Timestamp.fromDate(clock()))
    .orderBy("nextSyncAt")
    .limit(limit)
    .get();
  let ran = 0;
  for (const snap of due.docs) {
    if (snap.id !== "sync") continue;
    await syncPlaylistMoment({ db, spotify, momentRef: snap.ref.parent.parent, clock });
    ran += 1;
  }
  return { scanned: due.size, ran };
}

// Best-effort access token for read-only enrichment (covers). Never throws.
async function tryAccessToken({ db, spotify, stakeId, clock = () => new Date() }) {
  try {
    const integRef = db.doc(`stakes/${stakeId}/integrations/spotify`);
    const snap = await integRef.get();
    if (!snap.exists || snap.data().status !== "connected") return null;
    if ((snap.data().pausedUntil?.toMillis?.() || 0) > clock().getTime()) return null;
    return await accessTokenFor({ db, spotify, stakeId, integration: snap.data(), ref: integRef, clock });
  } catch {
    return null;
  }
}

module.exports = {
  StaleWorker,
  bumpDesired,
  wakeMomentSync,
  fenceRegistration,
  stateRefOf,
  fenceRefOf,
  setSyncState,
  stakeIdOf,
  syncPlaylistMoment,
  runScheduledPlaylistSync,
  tryAccessToken,
  accessTokenFor,
  acquireLease,
  renewLease,
  releaseLease,
  withLease,
  lockRefOf,
  pauseIntegration,
  pausedUntilMs,
  generationOf,
  uriOf,
};
