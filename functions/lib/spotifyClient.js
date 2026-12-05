// Spotify Web API client: HTTP with timeouts, error classification, token
// flows, refresh-token encryption. Never logs tokens, codes or search text.
// Contract: docs/PLAYLIST_SPOTIFY.md. All I/O goes through the injected fetch.
const { defineSecret } = require("firebase-functions/params");
const { createCipheriv, createDecipheriv, randomBytes } = require("node:crypto");
const { isEmulatorRuntime } = require("./config");

const SPOTIFY_CLIENT_SECRET = defineSecret("SPOTIFY_CLIENT_SECRET");
const SPOTIFY_TOKEN_KEY = defineSecret("SPOTIFY_TOKEN_KEY");

// Public identifier of the Spotify app (not a secret), overridable by env.
const DEFAULT_CLIENT_ID = "2640d69c80e645efae20e3d9f0cba856";
const API_BASE = "https://api.spotify.com/v1";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
// QA only: a fake Spotify on the loopback (tools/qa-playlist). Honoured solely
// when the functions run in the emulator AND the URL is http://127.0.0.1:<port>;
// in any other runtime the real endpoints are used, whatever the env says.
const LOOPBACK_URL = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/[A-Za-z0-9._~/-]*)?$/u;
function resolveSpotifyEndpoints(env = process.env) {
  const pick = (name, fallback) => {
    if (!isEmulatorRuntime(env)) return fallback;
    const raw = String(env[name] || "").trim().replace(/\/+$/u, "");
    return LOOPBACK_URL.test(raw) ? raw : fallback;
  };
  return {
    apiBase: pick("SPOTIFY_API_BASE", API_BASE),
    tokenUrl: pick("SPOTIFY_TOKEN_URL", TOKEN_URL),
    authorizeUrl: pick("SPOTIFY_AUTHORIZE_URL", AUTHORIZE_URL),
  };
}
const TIMEOUT_MS = 10000;
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const COVER_CACHE_MS = 10 * 60 * 1000;
const DEFAULT_RETRY_AFTER_MS = 30 * 1000;

// Remote tracklist per playlist, cached `ttl` ms: { items, fetchedAt } where
// fetchedAt is when the read was SENT (what it shows is at least that recent).
// Equal reads in flight coalesce; `fresh` always sends a new read. `forget`
// drops the entry (and the read in flight), and a read
// sent before the forget never writes its older answer back.
function createPlaylistTracksCache({ list, now, ttl = COVER_CACHE_MS, max = 200, onItems = () => {} }) {
  const cache = new Map(); // playlistId -> { items, fetchedAt, exp, seq }
  const inflight = new Map(); // playlistId -> { run, seq }
  const forgotten = new Map(); // playlistId -> seq of the last forget
  let seq = 0; // orders sends and forgets, whatever the clock says
  function send(accessToken, playlistId) {
    const sentAt = now();
    const mySeq = ++seq;
    const run = Promise.resolve()
      .then(() => list(accessToken, playlistId))
      .then((items) => {
        const out = { items, fetchedAt: sentAt };
        const hit = cache.get(playlistId);
        if ((forgotten.get(playlistId) ?? 0) < mySeq && (!hit || hit.seq < mySeq)) {
          cache.set(playlistId, { ...out, exp: sentAt + ttl, seq: mySeq });
          if (cache.size > max) cache.delete(cache.keys().next().value);
        }
        onItems(items);
        return out;
      })
      .finally(() => {
        if (inflight.get(playlistId)?.run === run) inflight.delete(playlistId);
      });
    inflight.set(playlistId, { run, seq: mySeq });
    return run;
  }
  return {
    get({ accessToken, playlistId, fresh = false }) {
      const hit = cache.get(playlistId);
      if (!fresh && hit && hit.exp > now()) return Promise.resolve({ items: hit.items, fetchedAt: hit.fetchedAt });
      // A fresh read never joins one sent before it was asked.
      const running = inflight.get(playlistId);
      if (running && !fresh && (forgotten.get(playlistId) ?? 0) < running.seq) return running.run;
      return send(accessToken, playlistId);
    },
    forget(playlistId) {
      cache.delete(playlistId);
      forgotten.set(playlistId, ++seq);
      if (forgotten.size > max) forgotten.delete(forgotten.keys().next().value);
    },
  };
}
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

class SpotifyError extends Error {
  // kind: rate_limited | quota | invalid_grant | unauthorized | forbidden |
  //       not_found | unavailable | bad_request
  constructor(kind, { status = 0, retryAfterMs = null } = {}) {
    super(`spotify:${kind}`);
    this.name = "SpotifyError";
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function reasonOf(body) {
  const candidates = [body?.error?.reason, body?.reason];
  const text = String(body?.error?.message || body?.message || "");
  if (/QUOTA_EXCEEDED/u.test(text)) candidates.push("QUOTA_EXCEEDED");
  return candidates.find((v) => typeof v === "string") || null;
}
function parseRetryAfter(headers) {
  const raw = headers?.get?.("retry-after");
  if (raw === null || raw === undefined || raw === "") return DEFAULT_RETRY_AFTER_MS;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return DEFAULT_RETRY_AFTER_MS;
  return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_AFTER_MS);
}
// Maps a non-2xx response to an error; 429 splits rate limit from quota.
function classifyResponse(status, headers, body) {
  const reason = reasonOf(body);
  if (reason === "QUOTA_EXCEEDED") return new SpotifyError("quota", { status });
  if (status === 429)
    return new SpotifyError("rate_limited", {
      status,
      retryAfterMs: parseRetryAfter(headers),
    });
  if (status === 400 && body?.error === "invalid_grant")
    return new SpotifyError("invalid_grant", { status });
  if (status === 401) return new SpotifyError("unauthorized", { status });
  if (status === 403) return new SpotifyError("forbidden", { status });
  if (status === 404) return new SpotifyError("not_found", { status });
  if (status >= 500) return new SpotifyError("unavailable", { status });
  return new SpotifyError("bad_request", { status });
}

// --- crypto -----------------------------------------------------------------
function keyBytes(secret) {
  const text = String(secret || "").trim();
  let key = null;
  if (/^[0-9a-f]{64}$/iu.test(text)) key = Buffer.from(text, "hex");
  else {
    const b64 = Buffer.from(text, "base64");
    if (b64.length === 32) key = b64;
  }
  if (!key) throw new Error("SPOTIFY_TOKEN_KEY deve essere di 32 byte (hex o base64).");
  return key;
}
// AES-256-GCM. The stake id is authenticated data: a blob cannot be moved
// to another stake's integration document.
function encryptToken(plain, secret, stakeId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(secret), iv);
  cipher.setAAD(Buffer.from(`gugd-spotify:${stakeId}`));
  const body = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((p) => (Buffer.isBuffer(p) ? p.toString("base64url") : p))
    .join(".");
}
function decryptToken(blob, secret, stakeId) {
  const [version, iv, tag, body] = String(blob || "").split(".");
  if (version !== "v1" || !iv || !tag || !body) throw new Error("token_blob_invalid");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    keyBytes(secret),
    Buffer.from(iv, "base64url"),
    { authTagLength: 16 },
  );
  decipher.setAAD(Buffer.from(`gugd-spotify:${stakeId}`));
  const tagBytes = Buffer.from(tag, "base64url");
  // A shortened tag would weaken the authentication: refuse it.
  if (tagBytes.length !== 16) throw new Error("token_blob_invalid");
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

// --- mapping ----------------------------------------------------------------
function pickImage(images, target) {
  const list = (Array.isArray(images) ? images : []).filter(
    (i) => i && typeof i.url === "string",
  );
  if (!list.length) return null;
  const width = (i) => (Number.isFinite(i.width) ? i.width : target);
  return list.reduce((best, i) =>
    Math.abs(width(i) - target) < Math.abs(width(best) - target) ? i : best,
  ).url;
}
function coverFrom(images) {
  const large = pickImage(images, 300);
  return large ? { small: pickImage(images, 64), large } : null;
}
function mapTrack(t) {
  return {
    trackId: t.id,
    uri: t.uri,
    title: String(t.name || "").slice(0, 200),
    artists: (t.artists || []).map((a) => String(a.name || "").slice(0, 100)),
    albumId: t.album?.id || null,
    explicit: t.explicit === true,
    durationMs: Number.isFinite(t.duration_ms) ? t.duration_ms : null,
    spotifyUrl:
      t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
    cover: coverFrom(t.album?.images),
  };
}

function createSpotifyService({
  fetchImpl = (...args) => fetch(...args),
  clientId = process.env.SPOTIFY_CLIENT_ID || DEFAULT_CLIENT_ID,
  getClientSecret = () => SPOTIFY_CLIENT_SECRET.value(),
  getTokenKey = () => SPOTIFY_TOKEN_KEY.value(),
  clock = () => new Date(),
  timeoutMs = TIMEOUT_MS,
} = {}) {
  const now = () => clock().getTime();
  const endpoints = resolveSpotifyEndpoints();
  const API_BASE = endpoints.apiBase;
  const TOKEN_URL = endpoints.tokenUrl;
  const AUTHORIZE_URL = endpoints.authorizeUrl;
  let appToken = null; // client-credentials, for search only
  let appTokenInflight = null;
  const searchCache = new Map();
  const inflight = new Map();
  const coverCache = new Map(); // trackId -> { cover, exp }
  // The remote tracklist (covers and the tracks added through the Spotify
  // link), never `added_by`, never persisted.
  let service = null;
  const playlistTracks = createPlaylistTracksCache({
    list: (accessToken, playlistId) => service.listPlaylistItems(accessToken, playlistId),
    now,
    onItems: (items) => {
      for (const i of items) if (i.cover) coverCache.set(i.trackId, { cover: i.cover, exp: now() + COVER_CACHE_MS });
    },
  });

  async function http(url, { method = "GET", headers = {}, body } = {}) {
    const controller = new AbortController();
    let timer;
    // The whole exchange (headers AND body) lives inside the timeout, even if
    // the transport ignores the abort signal.
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new SpotifyError("unavailable"));
      }, timeoutMs);
    });
    let response;
    let text;
    try {
      const exchange = (async () => {
        response = await fetchImpl(url, { method, headers, body, signal: controller.signal });
        text = await response.text();
      })();
      exchange.catch(() => {});
      await Promise.race([exchange, deadline]);
    } catch (error) {
      throw error?.name === "SpotifyError" ? error : new SpotifyError("unavailable");
    } finally {
      clearTimeout(timer);
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!response.ok) throw classifyResponse(response.status, response.headers, json);
    return json;
  }
  const basic = () =>
    `Basic ${Buffer.from(`${clientId}:${getClientSecret()}`).toString("base64")}`;
  const form = (params) => new URLSearchParams(params).toString();
  const tokenRequest = (params) =>
    http(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: basic(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form(params),
    });
  const bearer = (token) => ({ Authorization: `Bearer ${token}` });
  const json = (token) => ({ ...bearer(token), "Content-Type": "application/json" });

  async function appAccessToken(force = false) {
    if (!force && appToken && appToken.exp > now() + 30000) return appToken.value;
    if (!appTokenInflight)
      appTokenInflight = tokenRequest({ grant_type: "client_credentials" })
        .then((r) => {
          appToken = { value: r.access_token, exp: now() + (r.expires_in || 3600) * 1000 };
          return appToken.value;
        })
        .finally(() => {
          appTokenInflight = null;
        });
    return appTokenInflight;
  }
  // App-level GET with one forced token refresh on 401.
  async function appGet(path) {
    try {
      return await http(`${API_BASE}${path}`, { headers: bearer(await appAccessToken()) });
    } catch (error) {
      if (error.kind !== "unauthorized") throw error;
      return http(`${API_BASE}${path}`, { headers: bearer(await appAccessToken(true)) });
    }
  }

  service = {
    clientId,
    SpotifyError,
    authorizeUrl({ state, redirectUri }) {
      return `${AUTHORIZE_URL}?${form({
        client_id: clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        scope: [
          "playlist-modify-private",
          "playlist-modify-public",
          "playlist-read-private",
        ].join(" "),
        state,
        show_dialog: "true",
      })}`;
    },
    async exchangeCode({ code, redirectUri }) {
      const r = await tokenRequest({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      });
      return {
        accessToken: r.access_token,
        refreshToken: r.refresh_token,
        scopes: String(r.scope || "").split(/\s+/u).filter(Boolean),
        expiresInMs: (r.expires_in || 3600) * 1000,
      };
    },
    async refreshAccessToken(refreshToken) {
      const r = await tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
      return {
        accessToken: r.access_token,
        refreshToken: r.refresh_token || null, // Spotify may rotate it
        expiresInMs: (r.expires_in || 3600) * 1000,
      };
    },
    encryptRefreshToken: (token, stakeId) => encryptToken(token, getTokenKey(), stakeId),
    decryptRefreshToken: (blob, stakeId) => decryptToken(blob, getTokenKey(), stakeId),
    async getMe(accessToken) {
      const me = await http(`${API_BASE}/me`, { headers: bearer(accessToken) });
      return { id: me.id, displayName: me.display_name || me.id };
    },

    // Search with client credentials (not the admin's token). Cached per
    // normalized text and page for 10 minutes; equal in-flight calls coalesce.
    async searchTracks({ q, page }) {
      const key = `IT|${q.toLowerCase()}|${page}`;
      const hit = searchCache.get(key);
      if (hit && hit.exp > now()) return hit.value;
      if (inflight.has(key)) return inflight.get(key);
      const run = appGet(
        `/search?${form({
          q,
          type: "track",
          limit: "10",
          offset: String(page * 10),
          market: "IT",
        })}`,
      )
        .then((r) => {
          const items = r?.tracks?.items || [];
          const value = {
            tracks: items.filter((t) => t && t.id).map(mapTrack),
            hasMore: !!r?.tracks?.next,
          };
          searchCache.set(key, { value, exp: now() + SEARCH_CACHE_MS });
          if (searchCache.size > 500) searchCache.delete(searchCache.keys().next().value);
          for (const t of value.tracks)
            if (t.cover) coverCache.set(t.trackId, { cover: t.cover, exp: now() + COVER_CACHE_MS });
          return value;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, run);
      return run;
    },
    async getTrack(trackId) {
      const t = await appGet(`/tracks/${encodeURIComponent(trackId)}?market=IT`);
      if (!t?.id) throw new SpotifyError("not_found", { status: 404 });
      const mapped = mapTrack(t);
      if (mapped.cover)
        coverCache.set(trackId, { cover: mapped.cover, exp: now() + COVER_CACHE_MS });
      return mapped;
    },
    // Covers for a set of tracks, never persisted: cached playlist read first
    // (when a token is given), then GET /tracks/{id}. Best effort.
    async getCovers({ trackIds, playlistId = null, accessToken = null }) {
      const out = new Map();
      const missing = () => trackIds.filter((id) => !out.has(id));
      for (const id of trackIds) {
        const hit = coverCache.get(id);
        if (hit && hit.exp > now()) out.set(id, hit.cover);
      }
      if (missing().length && playlistId && accessToken) {
        let map = null;
        try {
          const { items } = await this.getPlaylistTracks({ accessToken, playlistId });
          map = new Map(items.map((i) => [i.trackId, i.cover]));
        } catch {
          map = null;
        }
        for (const id of missing()) {
          const cover = map?.get(id);
          if (cover) {
            out.set(id, cover);
            coverCache.set(id, { cover, exp: now() + COVER_CACHE_MS });
          }
        }
      }
      await Promise.all(
        missing()
          .slice(0, 20)
          .map(async (id) => {
            try {
              const t = await this.getTrack(id);
              if (t.cover) out.set(id, t.cover);
            } catch {
              /* best effort */
            }
          }),
      );
      return out;
    },

    // Remote tracklist of a playlist in Spotify's order, cached 10 minutes per
    // playlist: { items, fetchedAt } (ms, when the read was sent). `fresh`
    // skips the cache. Used for covers and, with a playlist the account already
    // had, to show and recognise the tracks added through the link.
    getPlaylistTracks({ accessToken, playlistId, fresh = false }) {
      return playlistTracks.get({ accessToken, playlistId, fresh });
    },
    // After a sync wrote to the playlist: the cached tracklist is no longer true.
    forgetPlaylist(playlistId) {
      playlistTracks.forget(playlistId);
    },

    // Account-level (admin's token) calls.
    // A playlist the account may already have (pasted link): owner and name.
    async getPlaylist(token, playlistId) {
      const r = await http(
        `${API_BASE}/playlists/${encodeURIComponent(playlistId)}?fields=${encodeURIComponent("id,name,owner(id),external_urls")}`,
        { headers: bearer(token) },
      );
      if (!r?.id) throw new SpotifyError("not_found", { status: 404 });
      return {
        id: r.id,
        name: String(r.name || "").slice(0, 200),
        ownerId: r.owner?.id || null,
        url: r.external_urls?.spotify || `https://open.spotify.com/playlist/${r.id}`,
      };
    },
    async createPlaylist(token, { name, description }) {
      const r = await http(`${API_BASE}/me/playlists`, {
        method: "POST",
        headers: json(token),
        body: JSON.stringify({ name, description, public: false }),
      });
      return { id: r.id, url: r.external_urls?.spotify || `https://open.spotify.com/playlist/${r.id}` };
    },
    async findPlaylistByMarker(token, marker) {
      for (let offset = 0; offset < 200; offset += 50) {
        const r = await http(`${API_BASE}/me/playlists?limit=50&offset=${offset}`, {
          headers: bearer(token),
        });
        const hit = (r?.items || []).find(
          (p) => p && typeof p.description === "string" && p.description.includes(marker),
        );
        if (hit)
          return { id: hit.id, url: hit.external_urls?.spotify || `https://open.spotify.com/playlist/${hit.id}` };
        if (!r?.next) break;
      }
      return null;
    },
    async listPlaylistItems(token, playlistId) {
      const items = [];
      let url = `${API_BASE}/playlists/${encodeURIComponent(playlistId)}/items?limit=50&market=IT`;
      for (let i = 0; url && i < 40; i += 1) {
        const r = await http(url, { headers: bearer(token) });
        for (const row of r?.items || []) {
          const t = row?.item || row?.track; // `track` kept for older payloads
          // With market=IT Spotify may relink a track: `linked_from` is the id
          // that was added, and the diff compares by that id.
          // Never `added_by`: who added a track is not ours to show.
          if (t && t.id && t.type !== "episode")
            items.push({
              trackId: t.linked_from?.id || t.id,
              uri: t.uri,
              title: String(t.name || "").slice(0, 200),
              artists: (t.artists || []).map((a) => String(a.name || "").slice(0, 100)),
              explicit: t.explicit === true,
              durationMs: Number.isFinite(t.duration_ms) ? t.duration_ms : null,
              cover: coverFrom(t.album?.images),
            });
        }
        url = r?.next || null;
      }
      return items;
    },
    async addItems(token, playlistId, uris) {
      await http(`${API_BASE}/playlists/${encodeURIComponent(playlistId)}/items`, {
        method: "POST",
        headers: json(token),
        body: JSON.stringify({ uris }),
      });
    },
    async removeItems(token, playlistId, uris) {
      await http(`${API_BASE}/playlists/${encodeURIComponent(playlistId)}/items`, {
        method: "DELETE",
        headers: json(token),
        body: JSON.stringify({ items: uris.map((uri) => ({ uri })) }),
      });
    },
    async updatePlaylist(token, playlistId, { name, description }) {
      await http(`${API_BASE}/playlists/${encodeURIComponent(playlistId)}`, {
        method: "PUT",
        headers: json(token),
        body: JSON.stringify({ name, description }),
      });
    },
  };
  return service;
}

let defaultService = null;
function getSpotifyService() {
  if (!defaultService) defaultService = createSpotifyService();
  return defaultService;
}

module.exports = {
  SPOTIFY_CLIENT_SECRET,
  SPOTIFY_TOKEN_KEY,
  DEFAULT_CLIENT_ID,
  SpotifyError,
  classifyResponse,
  resolveSpotifyEndpoints,
  encryptToken,
  decryptToken,
  mapTrack,
  coverFrom,
  createSpotifyService,
  createPlaylistTracksCache,
  getSpotifyService,
};
