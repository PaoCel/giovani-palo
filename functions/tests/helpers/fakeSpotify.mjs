// In-memory stand-in for the Spotify service (never calls the real API).
// Same surface as createSpotifyService(); failures and slow/lost responses are
// scripted per method through `fail`, `hooks` and `loseResponse`.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { SpotifyError, encryptToken, decryptToken, createPlaylistTracksCache } = require("../../lib/spotifyClient.js");

export const TEST_KEY = Buffer.alloc(32, 7).toString("base64");
export const tid = (n) => `T${String(n).padStart(21, "0")}`; // 22 alphanumeric chars

export function createFakeSpotify() {
  const fake = {
    SpotifyError,
    tracks: new Map(),
    playlists: new Map(), // id -> { items: string[], description, name, ownerId }
    calls: [],
    failures: new Map(), // method -> [error, ...]
    hooks: new Map(), // method -> async (args) => void  (runs before the effect)
    loseResponse: new Set(), // methods whose effect lands but the response is lost
    account: { id: "acct-1", displayName: "Account uno" },
    scopes: ["playlist-modify-private", "playlist-modify-public", "playlist-read-private"],
    refreshToken: "RT-1",
    nextPlaylist: 1,
    clientId: "test-client",
    now: () => Date.now(), // the harness points it at its clock
    addTrack(n, extra = {}) {
      const id = tid(n);
      fake.tracks.set(id, {
        trackId: id,
        uri: `spotify:track:${id}`,
        title: `Canzone ${n}`,
        artists: [`Artista ${n}`],
        albumId: `alb${n}`,
        explicit: false,
        durationMs: 180000,
        spotifyUrl: `https://open.spotify.com/track/${id}`,
        cover: { small: `https://img/${id}/64`, large: `https://img/${id}/300` },
        ...extra,
      });
      return id;
    },
    fail(method, ...errors) {
      fake.failures.set(method, [...(fake.failures.get(method) || []), ...errors]);
    },
    count(method) {
      return fake.calls.filter((c) => c.method === method).length;
    },
    remote(playlistId) {
      return fake.playlists.get(playlistId)?.items || [];
    },
    // Catalogue metadata for a track id: a `tid(n)` id gets the same metadata as
    // addTrack(n); any other id gets generic metadata.
    ensureTrack(trackId) {
      if (fake.tracks.has(trackId)) return trackId;
      const n = /^T0*(\d+)$/u.exec(trackId)?.[1];
      if (n && tid(Number(n)) === trackId) return fake.addTrack(Number(n));
      fake.tracks.set(trackId, {
        trackId,
        uri: `spotify:track:${trackId}`,
        title: `Brano ${trackId.slice(-4)}`,
        artists: [`Artista ${trackId.slice(-4)}`],
        albumId: `alb${trackId.slice(-4)}`,
        explicit: false,
        durationMs: 200000,
        spotifyUrl: `https://open.spotify.com/track/${trackId}`,
        cover: { small: `https://img/${trackId}/64`, large: `https://img/${trackId}/300` },
      });
      return trackId;
    },
    // A playlist the connected (or another) account already has, already full.
    seedExistingPlaylist({ id, ownerId = fake.account.id, name = "Playlist esistente", trackIds = [] }) {
      const items = trackIds.map((t) => fake.ensureTrack(typeof t === "number" ? tid(t) : t));
      fake.playlists.set(id, { items, description: "", name, ownerId, public: true, collaborative: false });
      return id;
    },
    // Someone with the Spotify link adds a track (no call log: not the app).
    externalAdd(playlistId, trackId) {
      const p = fake.playlists.get(playlistId);
      if (!p) throw new Error(`playlist sconosciuta: ${playlistId}`);
      p.items.push(fake.ensureTrack(typeof trackId === "number" ? tid(trackId) : trackId));
    },
    // Someone with the link removes a track: every copy, like Spotify's DELETE.
    externalRemove(playlistId, trackId) {
      const p = fake.playlists.get(playlistId);
      if (!p) throw new Error(`playlist sconosciuta: ${playlistId}`);
      const id = typeof trackId === "number" ? tid(trackId) : trackId;
      p.items = p.items.filter((t) => t !== id);
    },
  };
  async function enter(method, args) {
    fake.calls.push({ method, args });
    const queue = fake.failures.get(method);
    if (queue?.length) throw queue.shift();
    const hook = fake.hooks.get(method);
    if (hook) await hook(args);
  }
  const playlistTracks = createPlaylistTracksCache({ list: (token, id) => fake.listPlaylistItems(token, id), now: () => fake.now() });
  const lost = (method) => {
    if (fake.loseResponse.has(method)) throw new SpotifyError("unavailable");
  };
  Object.assign(fake, {
    authorizeUrl: ({ state, redirectUri }) => `https://accounts.spotify.com/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
    async exchangeCode(args) {
      await enter("exchangeCode", args);
      return { accessToken: "AT-1", refreshToken: fake.refreshToken, scopes: fake.scopes, expiresInMs: 3600000 };
    },
    async refreshAccessToken(token) {
      await enter("refreshAccessToken", { token });
      return { accessToken: "AT-2", refreshToken: null, expiresInMs: 3600000 };
    },
    encryptRefreshToken: (token, stakeId) => encryptToken(token, TEST_KEY, stakeId),
    decryptRefreshToken: (blob, stakeId) => decryptToken(blob, TEST_KEY, stakeId),
    async getMe() {
      await enter("getMe", {});
      return fake.account;
    },
    async searchTracks({ q, page }) {
      await enter("searchTracks", { q, page });
      const all = [...fake.tracks.values()].filter((t) => t.title.toLowerCase().includes(q.toLowerCase()));
      return { tracks: all.slice(page * 10, page * 10 + 10), hasMore: all.length > page * 10 + 10 };
    },
    async getTrack(id) {
      await enter("getTrack", { id });
      const t = fake.tracks.get(id);
      if (!t) throw new SpotifyError("not_found", { status: 404 });
      return t;
    },
    async getCovers({ trackIds }) {
      await enter("getCovers", { trackIds });
      return new Map(trackIds.filter((id) => fake.tracks.has(id)).map((id) => [id, fake.tracks.get(id).cover]));
    },
    async createPlaylist(token, { name, description }) {
      await enter("createPlaylist", { name, description });
      const id = `PL${fake.nextPlaylist++}`;
      fake.playlists.set(id, { items: [], description, name, ownerId: fake.account.id, public: false, collaborative: false });
      lost("createPlaylist");
      return { id, url: `https://open.spotify.com/playlist/${id}` };
    },
    async findPlaylistByMarker(token, marker) {
      await enter("findPlaylistByMarker", { marker });
      for (const [id, p] of fake.playlists) if (p.description.includes(marker)) return { id, url: `https://open.spotify.com/playlist/${id}` };
      return null;
    },
    async getPlaylist(token, id) {
      await enter("getPlaylist", { id });
      const p = fake.playlists.get(id);
      if (!p) throw new SpotifyError("not_found", { status: 404 });
      return { id, name: p.name, ownerId: p.ownerId ?? fake.account.id, url: `https://open.spotify.com/playlist/${id}` };
    },
    async listPlaylistItems(token, id) {
      await enter("listPlaylistItems", { id });
      const p = fake.playlists.get(id);
      if (!p) throw new SpotifyError("not_found", { status: 404 });
      return p.items.map((trackId) => {
        const t = fake.tracks.get(trackId);
        return {
          trackId,
          uri: `spotify:track:${trackId}`,
          title: t?.title || "",
          artists: t?.artists || [],
          explicit: t?.explicit === true,
          durationMs: t?.durationMs ?? null,
          cover: t?.cover || null,
        };
      });
    },
    // Remote tracklist with the real client's 10-minute cache, on the clock the
    // harness sets (`fake.now`): a stale answer is what production would see.
    async getPlaylistTracks({ playlistId, fresh = false }) {
      await enter("getPlaylistTracks", { playlistId, fresh });
      return playlistTracks.get({ accessToken: null, playlistId, fresh });
    },
    forgetPlaylist(playlistId) {
      fake.calls.push({ method: "forgetPlaylist", args: { playlistId } });
      playlistTracks.forget(playlistId);
    },
    async addItems(token, id, uris) {
      await enter("addItems", { id, uris });
      fake.playlists.get(id).items.push(...uris.map((u) => u.split(":")[2]));
      lost("addItems");
    },
    async removeItems(token, id, uris) {
      await enter("removeItems", { id, uris });
      const gone = new Set(uris.map((u) => u.split(":")[2]));
      const p = fake.playlists.get(id);
      p.items = p.items.filter((t) => !gone.has(t));
      lost("removeItems");
    },
    async updatePlaylist(token, id, { name }) {
      await enter("updatePlaylist", { id, name });
      fake.playlists.get(id).name = name;
    },
  });
  return fake;
}
