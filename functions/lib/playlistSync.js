// Reconciling worker: Firestore is the truth, the Spotify playlist is aligned
// to it. Idempotent by construction (diff against the remote state), safe under
// retries and duplicate deliveries (lease lock + revision check loop).
// Never logs tokens or track data.
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const { randomUUID } = require("node:crypto");
const { runTransactionWithRetry } = require("./transactionRetry");
const { computeSyncDiff, chunk, MAX_PLAYLIST_SONGS, playlistDescription } = require("./playlistCore");

const LEASE_MS = 2 * 60 * 1000;
const QUOTA_WAIT_MS = 60 * 60 * 1000;
const UNAVAILABLE_WAIT_MS = 2 * 60 * 1000;
const MAX_LOOPS = 5;
const TOKEN_SKEW_MS = 60 * 1000;

const tokenCache = new Map(); // `${stakeId}:${epoch}` -> { token, exp }

function stakeIdOf(momentRef) {
  return momentRef.parent.parent.parent.parent.id;
}
const uriOf = (id) => `spotify:track:${id}`;

// Marks the desired set as changed. Called inside every transaction that
// changes who is (or should be) on the playlist.
function bumpDesired(tx, momentRef, moment) {
  const pl = moment.playlist || {};
  tx.update(momentRef, {
    "playlist.desiredRevision": (pl.desiredRevision || 0) + 1,
    ...(pl.syncState === "ok" ? { "playlist.syncState": "pending" } : {}),
  });
}
// Serialisation point for cap checks: every participant mutation writes the
// moment document, so concurrent transactions conflict and retry.
function fenceMoment(tx, momentRef) {
  tx.update(momentRef, { "playlist.proposalSeq": FieldValue.increment(1) });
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
      if (snap.exists && snap.data().epoch === integration.epoch)
        tx.update(ref, { refreshTokenEnc: enc });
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

async function setSyncState(db, momentRef, state, error, nextSyncAtMs) {
  await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(momentRef);
    if (!snap.exists || snap.data().type !== "playlist") return;
    const pl = snap.data().playlist || {};
    const next = nextSyncAtMs ? Timestamp.fromMillis(nextSyncAtMs) : null;
    if (
      pl.syncState === state &&
      (pl.syncError || null) === (error || null) &&
      (pl.nextSyncAt?.toMillis?.() || null) === (nextSyncAtMs || null)
    )
      return;
    tx.update(momentRef, {
      "playlist.syncState": state,
      "playlist.syncError": error || null,
      "playlist.nextSyncAt": next,
    });
  });
}

// Maps a Spotify failure to the moment's sync state (spec: errori).
async function recordFailure({ db, momentRef, integRef, epoch, error, clock }) {
  const now = clock().getTime();
  if (error?.name !== "SpotifyError") {
    await setSyncState(db, momentRef, "retry", "sync_failed", now + UNAVAILABLE_WAIT_MS);
    return { state: "retry", error: "sync_failed" };
  }
  switch (error.kind) {
    case "rate_limited":
      await setSyncState(db, momentRef, "retry", "rate_limited", now + (error.retryAfterMs || 30000));
      return { state: "retry", error: "rate_limited" };
    case "quota":
      await setSyncState(db, momentRef, "retry", "quota_exceeded", now + QUOTA_WAIT_MS);
      return { state: "retry", error: "quota_exceeded" };
    case "invalid_grant":
      await markExpired(db, integRef, epoch, clock);
      await setSyncState(db, momentRef, "retry", "spotify_expired", null);
      return { state: "retry", error: "spotify_expired" };
    case "not_found":
      await setSyncState(db, momentRef, "blocked", "playlist_missing", null);
      return { state: "blocked", error: "playlist_missing" };
    case "forbidden":
      await setSyncState(db, momentRef, "blocked", "spotify_forbidden", null);
      return { state: "blocked", error: "spotify_forbidden" };
    default:
      await setSyncState(db, momentRef, "retry", "spotify_unavailable", now + UNAVAILABLE_WAIT_MS);
      return { state: "retry", error: "spotify_unavailable" };
  }
}

async function acquireLease(db, lockRef, holder, now) {
  return runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    if (snap.exists && snap.data().expiresAt.toMillis() > now.getTime() && snap.data().holder !== holder)
      return false;
    tx.set(lockRef, { holder, expiresAt: Timestamp.fromMillis(now.getTime() + LEASE_MS) });
    return true;
  });
}
async function renewLease(db, lockRef, holder, clock) {
  const ok = await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    if (!snap.exists || snap.data().holder !== holder) return false;
    tx.update(lockRef, { expiresAt: Timestamp.fromMillis(clock().getTime() + LEASE_MS) });
    return true;
  });
  return ok;
}
async function releaseLease(db, lockRef, holder) {
  await runTransactionWithRetry(db, async (tx) => {
    const snap = await tx.get(lockRef);
    if (snap.exists && snap.data().holder === holder) tx.delete(lockRef);
  });
}

// Runs one reconciliation of a playlist moment. `force` ignores nextSyncAt.
async function syncPlaylistMoment({ db, spotify, momentRef, clock = () => new Date(), force = false }) {
  const stakeId = stakeIdOf(momentRef),
    integRef = db.doc(`stakes/${stakeId}/integrations/spotify`),
    lockRef = momentRef.collection("syncLocks").doc("playlist"),
    holder = randomUUID();
  if (!(await acquireLease(db, lockRef, holder, clock()))) return { skipped: "locked" };
  let epoch = null;
  try {
    for (let loop = 0; loop < MAX_LOOPS; loop += 1) {
      const momentSnap = await momentRef.get();
      if (!momentSnap.exists || momentSnap.data().type !== "playlist") return { skipped: "gone" };
      const moment = momentSnap.data(),
        pl = moment.playlist || {};
      if (moment.status !== "published") return { skipped: "not_published" };
      if (!pl.spotifyPlaylistId) return { skipped: "no_playlist" };
      if (pl.syncState === "blocked") return { skipped: "blocked" };
      if (!force && pl.syncState === "retry" && pl.nextSyncAt && pl.nextSyncAt.toMillis() > clock().getTime())
        return { skipped: "backoff" };
      const rev = pl.desiredRevision || 0;
      if ((pl.syncedRevision || 0) >= rev && pl.syncState === "ok" && pl.syncedName === moment.title)
        return { state: "ok" };

      const integSnap = await integRef.get();
      const integ = integSnap.exists ? integSnap.data() : null;
      if (!integ || integ.status !== "connected") {
        const error = integ?.status === "expired" ? "spotify_expired" : "spotify_not_connected";
        await setSyncState(db, momentRef, "retry", error, null);
        return { state: "retry", error };
      }
      if (pl.accountId && pl.accountId !== integ.accountId) {
        await setSyncState(db, momentRef, "blocked", "account_changed", null);
        return { state: "blocked", error: "account_changed" };
      }
      epoch = integ.epoch;
      const token = await accessTokenFor({ db, spotify, stakeId, integration: integ, ref: integRef, clock });

      const songs = await momentRef.collection("songs").where("inPlaylist", "==", true).limit(MAX_PLAYLIST_SONGS + 1).get();
      if (songs.size > MAX_PLAYLIST_SONGS) {
        await setSyncState(db, momentRef, "blocked", "too_many_songs", null);
        return { state: "blocked", error: "too_many_songs" };
      }
      const managedSnap = await momentRef.collection("managedUris").get();
      const remote = new Set((await spotify.listPlaylistItems(token, pl.spotifyPlaylistId)).map((i) => i.trackId));
      const diff = computeSyncDiff({
        desired: new Set(songs.docs.map((d) => d.id)),
        remote,
        managed: new Set(managedSnap.docs.map((d) => d.id)),
      });

      const stillValid = async () => {
        const cur = await integRef.get();
        return cur.exists && cur.data().epoch === epoch && cur.data().status === "connected" && (await renewLease(db, lockRef, holder, clock));
      };
      // Removals first, then additions; each phase re-checks epoch and lease.
      if (!(await stillValid())) return { skipped: "epoch_changed" };
      for (const part of chunk(diff.toRemove, 100)) await spotify.removeItems(token, pl.spotifyPlaylistId, part.map(uriOf));
      for (const id of [...diff.toRemove, ...diff.staleManaged]) await momentRef.collection("managedUris").doc(id).delete();
      if (!(await stillValid())) return { skipped: "epoch_changed" };
      for (const part of chunk(diff.toAdd, 100)) await spotify.addItems(token, pl.spotifyPlaylistId, part.map(uriOf));
      for (const id of [...diff.toAdd, ...diff.toClaim])
        await momentRef.collection("managedUris").doc(id).set({ uri: uriOf(id), addedAt: Timestamp.fromDate(clock()) });
      if (pl.syncedName !== moment.title) {
        await spotify.updatePlaylist(token, pl.spotifyPlaylistId, {
          name: moment.title,
          description: playlistDescription(momentRef.id, pl.creationRequestId),
        });
      }

      const finished = await runTransactionWithRetry(db, async (tx) => {
        const [cur, curInteg] = await tx.getAll(momentRef, integRef);
        if (!cur.exists) return "gone";
        if (!curInteg.exists || curInteg.data().epoch !== epoch) return "epoch_changed";
        const c = cur.data();
        if ((c.playlist?.desiredRevision || 0) !== rev) return "again";
        tx.update(momentRef, {
          "playlist.syncedRevision": rev,
          "playlist.syncedName": moment.title,
          "playlist.syncState": "ok",
          "playlist.syncError": null,
          "playlist.nextSyncAt": null,
        });
        return "done";
      });
      if (finished === "done") return { state: "ok", added: diff.toAdd.length, removed: diff.toRemove.length };
      if (finished !== "again") return { skipped: finished };
    }
    await setSyncState(db, momentRef, "pending", null, null);
    return { state: "pending" };
  } catch (error) {
    if (error?.name === "SpotifyError") {
      if (error.kind === "invalid_grant" || error.kind === "unauthorized") forgetToken(stakeId, epoch);
      return recordFailure({ db, momentRef, integRef, epoch, error, clock });
    }
    // Unknown failure: leave the state retryable, never throw into a trigger loop.
    await setSyncState(db, momentRef, "retry", "sync_failed", clock().getTime() + UNAVAILABLE_WAIT_MS).catch(() => {});
    return { state: "retry", error: "sync_failed" };
  } finally {
    await releaseLease(db, lockRef, holder).catch(() => {});
  }
}

// Scheduled sweep: every playlist moment waiting for a sync.
async function runScheduledPlaylistSync({ db = getFirestore(), spotify, clock = () => new Date(), limit = 40 } = {}) {
  const due = await db
    .collectionGroup("moments")
    .where("playlist.syncState", "in", ["pending", "retry"])
    .limit(limit)
    .get();
  const results = [];
  for (const snap of due.docs) {
    const nextSyncAt = snap.data().playlist?.nextSyncAt?.toMillis?.() || 0;
    if (nextSyncAt > clock().getTime()) continue;
    results.push(await syncPlaylistMoment({ db, spotify, momentRef: snap.ref, clock }));
  }
  return { scanned: due.size, ran: results.length };
}

// Best-effort access token for read-only enrichment (covers). Never throws.
async function tryAccessToken({ db, spotify, stakeId, clock = () => new Date() }) {
  try {
    const integRef = db.doc(`stakes/${stakeId}/integrations/spotify`);
    const snap = await integRef.get();
    if (!snap.exists || snap.data().status !== "connected") return null;
    return await accessTokenFor({ db, spotify, stakeId, integration: snap.data(), ref: integRef, clock });
  } catch {
    return null;
  }
}

module.exports = {
  bumpDesired,
  fenceMoment,
  stakeIdOf,
  syncPlaylistMoment,
  runScheduledPlaylistSync,
  tryAccessToken,
  accessTokenFor,
  uriOf,
};
