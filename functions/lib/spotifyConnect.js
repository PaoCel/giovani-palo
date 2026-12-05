// `spotifyConnect` callable: connects the stake's Spotify account (the admin's
// Premium account that owns the playlists). Admin SDK only; the integration
// documents are closed to every client by the rules.
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const logger = require("firebase-functions/logger");
const { randomBytes } = require("node:crypto");
const { REGION, getAppPublicUrl } = require("./config");
const { runTransactionWithRetry } = require("./transactionRetry");
const { assertExactKeys, pathId } = require("./recordNight");
const { REQUIRED_SCOPES, authUid, isAdmin } = require("./playlistCore");
const {
  SPOTIFY_CLIENT_SECRET,
  SPOTIFY_TOKEN_KEY,
  getSpotifyService,
} = require("./spotifyClient");

const STATE_TTL_MS = 10 * 60 * 1000;
const CANDIDATE_TTL_MS = 15 * 60 * 1000;
const ALLOWED_ORIGINS = [
  "https://gugditalia.it",
  "https://giovani-palo.web.app",
  "https://demo.gugditalia.it",
  "http://127.0.0.1:5173",
];
const STATE_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const ACTIONS = ["start", "finish", "confirmCandidate", "cancelCandidate", "disconnect", "status"];

function integrationRef(db, stakeId) {
  return db.doc(`stakes/${stakeId}/integrations/spotify`);
}
// Spotify refuses `localhost` redirects: the loopback IP is the allowed form.
function redirectUriFor(appUrl = getAppPublicUrl()) {
  const url = new URL(appUrl);
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (!ALLOWED_ORIGINS.includes(url.origin))
    throw new HttpsError(
      "failed-precondition",
      "Questo ambiente non può collegare Spotify.",
      { reason: "redirect_not_allowed" },
    );
  return `${url.origin}/admin/spotify`;
}
function addMonths(date, months) {
  const d = new Date(date.getTime());
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}
function connectionView(data, now) {
  if (!data) return { status: "none", accountName: null, authorizedAt: null, expiresAt: null, expiryWarning: false, epoch: 0, candidate: null };
  const authorized = data.authorizedAt?.toDate?.() || null;
  const candidate = data.candidate && data.candidate.expiresAt?.toMillis?.() > now.getTime()
    ? { accountName: data.candidate.accountName, expiresAt: data.candidate.expiresAt.toDate().toISOString() }
    : null;
  return {
    status: data.status || "disconnected",
    accountName: data.accountName || null,
    authorizedAt: authorized?.toISOString() || null,
    expiresAt: authorized ? addMonths(authorized, 6).toISOString() : null,
    // Refresh tokens last 6 months: warn from the fifth.
    expiryWarning: !!authorized && data.status === "connected" && now >= addMonths(authorized, 5),
    epoch: data.epoch || 0,
    candidate,
  };
}
function parseRequest(data) {
  if (!data || !ACTIONS.includes(data.action))
    throw new HttpsError("invalid-argument", "Azione non valida.");
  const allowed = ["action", "stakeId"];
  if (data.action === "start") allowed.push("returnTo");
  if (data.action === "finish") allowed.push("code", "state");
  assertExactKeys(data, allowed, "Richiesta");
  const out = { action: data.action, stakeId: pathId(data.stakeId, "Palo") };
  if (data.action === "start") {
    const returnTo = data.returnTo === undefined ? "/admin/spotify" : data.returnTo;
    if (typeof returnTo !== "string" || !/^\/[A-Za-z0-9/_-]{0,100}$/u.test(returnTo))
      throw new HttpsError("invalid-argument", "Indirizzo di ritorno non valido.");
    out.returnTo = returnTo;
  }
  if (data.action === "finish") {
    if (typeof data.code !== "string" || data.code.length < 1 || data.code.length > 1024)
      throw new HttpsError("invalid-argument", "Codice non valido.");
    if (typeof data.state !== "string" || !STATE_PATTERN.test(data.state))
      throw new HttpsError("invalid-argument", "Stato non valido.");
    out.code = data.code;
    out.state = data.state;
  }
  return out;
}
async function assertAdmin(tx, db, uid, stakeId) {
  const snap = await tx.get(db.doc(`users/${uid}`));
  if (!snap.exists || !isAdmin(snap.data(), stakeId))
    throw new HttpsError("permission-denied", "Solo un admin del palo può collegare Spotify.");
  return snap.data();
}
// The state is already consumed when the code is exchanged: any failure here
// means "start again"; nothing half-connected is ever saved.
const mapSpotifyFailure = (error) => {
  if (error?.name !== "SpotifyError") throw error;
  throw new HttpsError("failed-precondition", "Collegamento non riuscito, riprova.", { reason: "connect_failed" });
};

// After a successful connection the stake's playlist moments are re-aligned at
// once (the existing sync trigger does the work) instead of waiting up to 5
// minutes for the sweep. Runs in `onSpotifyConnected`, never inside the
// callable (it reads every activity and may create playlists: too slow for the
// client's timeout). Best effort: the connection is already saved, a failure
// here is only logged and the sweep stays the safety net. Idempotent, so a
// retried or duplicated delivery is harmless.
async function wakePlaylistMoments({ db, spotify, clock, uid, stakeId, accountId }) {
  try {
    const sync = require("./playlistSync");
    // Lazy: playlistMoments requires this module.
    const { ensureSpotifyPlaylist } = require("./playlistMoments");
    const activities = await db.collection(`stakes/${stakeId}/activities`).select().get();
    for (const activity of activities.docs) {
      const moments = await activity.ref.collection("moments").where("type", "==", "playlist").get();
      for (const moment of moments.docs) {
        try {
          const outcome = await sync.wakeMomentSync(db, moment.ref, accountId, clock);
          // A playlist of the previous account is never touched: a new one is
          // created on the new account (it re-arms the sync state itself).
          if (outcome === "recreate") await ensureSpotifyPlaylist({ db, spotify, clock }, { uid, stakeId, momentRef: moment.ref });
        } catch (error) {
          logger.warn("spotifyConnect: wake failed for a moment", { stakeId, momentId: moment.id, code: error?.code || error?.name });
        }
      }
    }
  } catch (error) {
    logger.warn("spotifyConnect: wake failed", { stakeId, code: error?.code || error?.name });
  }
}

function createSpotifyConnectHandler({
  db,
  clock = () => new Date(),
  spotify,
  redirectUri = redirectUriFor,
} = {}) {
  return async (request) => {
    const uid = authUid(request),
      input = parseRequest(request.data),
      firestore = db || getFirestore(),
      service = spotify || getSpotifyService(),
      ref = integrationRef(firestore, input.stakeId),
      now = clock();

    if (input.action === "status") {
      return runTransactionWithRetry(firestore, async (tx) => {
        await assertAdmin(tx, firestore, uid, input.stakeId);
        const snap = await tx.get(ref);
        return { connection: connectionView(snap.exists ? snap.data() : null, now) };
      });
    }

    if (input.action === "start") {
      const redirect = redirectUri();
      const expired = await ref
        .collection("oauthStates")
        .where("expiresAt", "<", Timestamp.fromDate(now))
        .limit(20)
        .get();
      await Promise.all(expired.docs.map((d) => d.ref.delete()));
      const state = randomBytes(32).toString("base64url");
      await runTransactionWithRetry(firestore, async (tx) => {
        await assertAdmin(tx, firestore, uid, input.stakeId);
        const snap = await tx.get(ref);
        tx.create(ref.collection("oauthStates").doc(state), {
          uid,
          stakeId: input.stakeId,
          epoch: snap.exists ? snap.data().epoch || 0 : 0,
          returnTo: input.returnTo,
          expiresAt: Timestamp.fromMillis(now.getTime() + STATE_TTL_MS),
          createdAt: Timestamp.fromDate(now),
        });
      });
      return {
        authorizeUrl: service.authorizeUrl({ state, redirectUri: redirect }),
        redirectUri: redirect,
        state,
        expiresAt: new Date(now.getTime() + STATE_TTL_MS).toISOString(),
      };
    }

    if (input.action === "finish") {
      const stateRef = ref.collection("oauthStates").doc(input.state);
      // Single use: the state is consumed before the code is exchanged.
      const consumed = await runTransactionWithRetry(firestore, async (tx) => {
        await assertAdmin(tx, firestore, uid, input.stakeId);
        const [state, integ] = await tx.getAll(stateRef, ref);
        const s = state.exists ? state.data() : null;
        if (
          !s ||
          s.uid !== uid ||
          s.stakeId !== input.stakeId ||
          s.expiresAt.toMillis() <= now.getTime()
        )
          throw new HttpsError("failed-precondition", "Il collegamento è scaduto. Riprova da capo.", { reason: "invalid_state" });
        if ((integ.exists ? integ.data().epoch || 0 : 0) !== s.epoch)
          throw new HttpsError("failed-precondition", "Il collegamento è cambiato nel frattempo. Riprova da capo.", { reason: "epoch_changed" });
        tx.delete(stateRef);
        return { epoch: s.epoch, returnTo: s.returnTo ?? null };
      });
      const { epoch, returnTo } = consumed;
      let token, me;
      try {
        token = await service.exchangeCode({ code: input.code, redirectUri: redirectUri() });
        if (!token.refreshToken) throw new HttpsError("failed-precondition", "Il collegamento non è riuscito. Riprova.", { reason: "no_refresh_token" });
        me = await service.getMe(token.accessToken);
      } catch (error) {
        mapSpotifyFailure(error);
      }
      const missing = REQUIRED_SCOPES.filter((s) => !token.scopes.includes(s));
      if (missing.length)
        throw new HttpsError("failed-precondition", "Spotify non ha concesso tutti i permessi richiesti. Riprova e accettali tutti.", { reason: "missing_scopes" });
      const refreshTokenEnc = service.encryptRefreshToken(token.refreshToken, input.stakeId);
      const account = { accountId: me.id, accountName: me.displayName, scopes: token.scopes };
      const out = await runTransactionWithRetry(firestore, async (tx) => {
        await assertAdmin(tx, firestore, uid, input.stakeId);
        const integ = await tx.get(ref);
        const data = integ.exists ? integ.data() : null;
        if ((data?.epoch || 0) !== epoch)
          throw new HttpsError("failed-precondition", "Il collegamento è cambiato nel frattempo. Riprova da capo.", { reason: "epoch_changed" });
        const timestamp = Timestamp.fromDate(now);
        if (!data?.accountId || data.accountId === me.id) {
          tx.set(ref, {
            status: "connected",
            epoch: (data?.epoch || 0) + 1,
            ...account,
            authorizedAt: timestamp,
            refreshTokenEnc,
            candidate: null,
            connectedBy: uid,
            updatedAt: timestamp,
          });
          return { result: "connected", returnTo, connection: connectionView({ ...account, status: "connected", epoch: (data?.epoch || 0) + 1, authorizedAt: timestamp }, now) };
        }
        tx.update(ref, {
          candidate: {
            ...account,
            refreshTokenEnc,
            authorizedAt: timestamp,
            expiresAt: Timestamp.fromMillis(now.getTime() + CANDIDATE_TTL_MS),
            requestedBy: uid,
          },
          updatedAt: timestamp,
        });
        return {
          result: "candidate",
          returnTo,
          current: { accountName: data.accountName || null },
          candidate: { accountName: me.displayName },
        };
      });
      return out;
    }

    const out = await runTransactionWithRetry(firestore, async (tx) => {
      await assertAdmin(tx, firestore, uid, input.stakeId);
      const snap = await tx.get(ref);
      if (!snap.exists)
        throw new HttpsError("failed-precondition", "Spotify non è collegato.", { reason: "not_connected" });
      const data = snap.data(),
        timestamp = Timestamp.fromDate(now);
      if (input.action === "cancelCandidate") {
        tx.update(ref, { candidate: null, updatedAt: timestamp });
        return { connection: connectionView({ ...data, candidate: null }, now) };
      }
      if (input.action === "confirmCandidate") {
        const c = data.candidate;
        if (!c || c.expiresAt.toMillis() <= now.getTime())
          throw new HttpsError("failed-precondition", "La conferma è scaduta. Collega di nuovo Spotify.", { reason: "candidate_expired" });
        const patch = {
          status: "connected",
          epoch: (data.epoch || 0) + 1,
          accountId: c.accountId,
          accountName: c.accountName,
          scopes: c.scopes,
          authorizedAt: c.authorizedAt,
          refreshTokenEnc: c.refreshTokenEnc,
          candidate: null,
          connectedBy: uid,
          updatedAt: timestamp,
        };
        tx.update(ref, patch);
        return { connection: connectionView({ ...data, ...patch }, now) };
      }
      // disconnect: running workers stop at their next epoch check.
      const patch = {
        status: "disconnected",
        epoch: (data.epoch || 0) + 1,
        refreshTokenEnc: FieldValue.delete(),
        candidate: null,
        updatedAt: timestamp,
      };
      tx.update(ref, patch);
      return { connection: connectionView({ ...data, status: "disconnected", epoch: patch.epoch, candidate: null }, now) };
    });
    return out;
  };
}

const spotifyConnect = onCall(
  { region: REGION, timeoutSeconds: 60, secrets: [SPOTIFY_CLIENT_SECRET, SPOTIFY_TOKEN_KEY] },
  createSpotifyConnectHandler(),
);

// Fires on a (re)connection only: `connected` and a new `epoch`, so updates of
// `pausedUntil`, `candidate` or a rotated token never start it.
function createSpotifyConnectedHandler({ db, clock = () => new Date(), spotify } = {}) {
  return async (event) => {
    const before = event.data?.before?.data(),
      after = event.data?.after?.data();
    if (!after || after.status !== "connected" || (before?.epoch || 0) === (after.epoch || 0)) return;
    if (!after.connectedBy || !after.accountId) return;
    await wakePlaylistMoments({
      db: db || getFirestore(),
      spotify: spotify || getSpotifyService(),
      clock,
      uid: after.connectedBy,
      stakeId: event.params.stakeId,
      accountId: after.accountId,
    });
  };
}
const onSpotifyConnected = onDocumentUpdated(
  {
    region: REGION,
    timeoutSeconds: 300,
    secrets: [SPOTIFY_CLIENT_SECRET, SPOTIFY_TOKEN_KEY],
    document: "stakes/{stakeId}/integrations/spotify",
  },
  createSpotifyConnectedHandler(),
);

module.exports = { onSpotifyConnected, createSpotifyConnectedHandler, spotifyConnect, createSpotifyConnectHandler, connectionView, redirectUriFor, integrationRef };
