// Spotify client: error classification, crypto, mapping, caching. fetch is mocked.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sc = require("../lib/spotifyClient.js");
const KEY = Buffer.alloc(32, 9).toString("base64");

const headers = (h = {}) => ({ get: (k) => h[k.toLowerCase()] ?? null });
const res = (status, body, h = {}) => ({ ok: status >= 200 && status < 300, status, headers: headers(h), text: async () => (body === undefined ? "" : JSON.stringify(body)) });
function service(handler, extra = {}) {
  const calls = [];
  const svc = sc.createSpotifyService({
    clientId: "cid",
    getClientSecret: () => "secret",
    getTokenKey: () => KEY,
    fetchImpl: async (url, init) => { calls.push({ url: String(url), init }); return handler(String(url), init, calls); },
    ...extra,
  });
  return { svc, calls };
}
const rejectsKind = async (promise, kind) => assert.rejects(promise, (e) => e.name === "SpotifyError" && e.kind === kind, kind);

test("429 con Retry-After è rate limit, con reason QUOTA_EXCEEDED è quota", () => {
  const rate = sc.classifyResponse(429, headers({ "retry-after": "7" }), { error: { status: 429 } });
  assert.equal(rate.kind, "rate_limited");
  assert.equal(rate.retryAfterMs, 7000);
  assert.equal(sc.classifyResponse(429, headers(), {}).retryAfterMs, 30000);
  assert.equal(sc.classifyResponse(429, headers({ "retry-after": "999999" }), {}).retryAfterMs, 3600000);
  assert.equal(sc.classifyResponse(429, headers({ "retry-after": "5" }), { error: { reason: "QUOTA_EXCEEDED" } }).kind, "quota");
  assert.equal(sc.classifyResponse(403, headers(), { error: { reason: "QUOTA_EXCEEDED" } }).kind, "quota");
});
test("classificazione degli altri errori", () => {
  const k = (s, b) => sc.classifyResponse(s, headers(), b).kind;
  assert.equal(k(400, { error: "invalid_grant" }), "invalid_grant");
  assert.equal(k(400, { error: { message: "bad" } }), "bad_request");
  assert.equal(k(401), "unauthorized");
  assert.equal(k(403), "forbidden");
  assert.equal(k(404), "not_found");
  assert.equal(k(503), "unavailable");
});
test("cifratura AES-GCM: round trip, vincolo al palo, manomissione", () => {
  const blob = sc.encryptToken("refresh-token-123", KEY, "stake-a");
  assert.ok(!blob.includes("refresh-token-123"));
  assert.equal(sc.decryptToken(blob, KEY, "stake-a"), "refresh-token-123");
  assert.notEqual(sc.encryptToken("x", KEY, "stake-a"), sc.encryptToken("x", KEY, "stake-a"));
  assert.throws(() => sc.decryptToken(blob, KEY, "stake-b"));
  const parts = blob.split(".");
  parts[3] = Buffer.from("tampered").toString("base64url");
  assert.throws(() => sc.decryptToken(parts.join("."), KEY, "stake-a"));
  assert.throws(() => sc.decryptToken(blob, Buffer.alloc(32, 1).toString("base64"), "stake-a"));
  assert.throws(() => sc.encryptToken("x", "short", "s"), /32 byte/);
  assert.equal(sc.decryptToken(sc.encryptToken("hex", "ab".repeat(32), "s"), "ab".repeat(32), "s"), "hex");
});
test("copertine: 64 e 300 px scelte dalle immagini dell'album", () => {
  const c = sc.coverFrom([{ url: "big", width: 640 }, { url: "mid", width: 300 }, { url: "small", width: 64 }]);
  assert.deepEqual(c, { small: "small", large: "mid" });
  assert.equal(sc.coverFrom([]), null);
  assert.equal(sc.coverFrom(undefined), null);
});
test("ricerca: market IT, 10 risultati, token client credentials, cache e richieste accorpate", async () => {
  let searches = 0;
  const { svc, calls } = service(async (url) => {
    if (url.includes("/api/token")) return res(200, { access_token: "AT", expires_in: 3600 });
    searches += 1;
    await new Promise((r) => setTimeout(r, 5));
    return res(200, { tracks: { items: [{ id: "T0000000000000000000001", uri: "spotify:track:T0000000000000000000001", name: "Ciao", explicit: true, artists: [{ name: "A" }], album: { id: "al", images: [{ url: "u", width: 300 }] }, duration_ms: 1 }], next: null } });
  });
  const [a, b] = await Promise.all([svc.searchTracks({ q: "Ciao", page: 0 }), svc.searchTracks({ q: "ciao", page: 0 })]);
  assert.equal(searches, 1, "richieste uguali accorpate");
  assert.equal(a.tracks[0].explicit, true);
  assert.equal(b.tracks[0].cover.large, "u");
  await svc.searchTracks({ q: "ciao", page: 0 });
  assert.equal(searches, 1, "cache");
  const search = calls.find((c) => c.url.includes("/search"));
  assert.match(search.url, /market=IT/);
  assert.match(search.url, /limit=10/);
  assert.match(search.url, /type=track/);
  assert.equal(search.init.headers.Authorization, "Bearer AT");
  const token = calls.find((c) => c.url.includes("/api/token"));
  assert.match(token.init.body, /grant_type=client_credentials/);
  assert.match(token.init.headers.Authorization, /^Basic /);
});
test("401 sull'API: un solo nuovo token e un solo riprovo", async () => {
  let n = 0, tokens = 0;
  const { svc } = service(async (url) => {
    if (url.includes("/api/token")) { tokens += 1; return res(200, { access_token: `AT${tokens}`, expires_in: 3600 }); }
    n += 1;
    return n === 1 ? res(401, {}) : res(200, { id: "T0000000000000000000002", uri: "u", name: "n", artists: [], album: {} });
  });
  assert.equal((await svc.getTrack("T0000000000000000000002")).trackId, "T0000000000000000000002");
  assert.equal(tokens, 2);
});
test("errori di rete e timeout diventano unavailable", async () => {
  const { svc } = service(async () => { throw new Error("boom"); });
  await rejectsKind(svc.getTrack("T0000000000000000000002"), "unavailable");
  const slow = service((url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))), { timeoutMs: 20 });
  await rejectsKind(slow.svc.exchangeCode({ code: "c", redirectUri: "r" }), "unavailable");
});
test("scambio codice e refresh: invalid_grant e rotazione del token", async () => {
  const { svc } = service(async (url, init) => {
    if (/refresh_token=bad/.test(init.body)) return res(400, { error: "invalid_grant" });
    if (/grant_type=refresh_token/.test(init.body)) return res(200, { access_token: "AT", refresh_token: "RT-new", expires_in: 100 });
    return res(200, { access_token: "AT", refresh_token: "RT", scope: "a b c", expires_in: 100 });
  });
  await rejectsKind(svc.refreshAccessToken("bad"), "invalid_grant");
  assert.equal((await svc.refreshAccessToken("good")).refreshToken, "RT-new");
  assert.deepEqual((await svc.exchangeCode({ code: "c", redirectUri: "r" })).scopes, ["a", "b", "c"]);
});
test("endpoint playlist: DELETE con corpo {items:[{uri}]}, POST uris, privata, items paginati", async () => {
  const { svc, calls } = service(async (url, init) => {
    if (url.includes("/me/playlists") && init.method === "POST") return res(201, { id: "PL1", external_urls: { spotify: "https://open.spotify.com/playlist/PL1" } });
    if (url.includes("/items?")) return res(200, url.includes("offset=50") ? { items: [{ item: { id: "T2", uri: "u2", type: "track", album: {} } }], next: null } : { items: [{ item: { id: "T1", uri: "u1", type: "track", album: {} } }, { track: { id: "T0", uri: "u0", type: "track", album: {} } }, { item: { id: "EP", type: "episode" } }], next: "https://api.spotify.com/v1/playlists/PL1/items?offset=50" });
    return res(200, {});
  });
  const pl = await svc.createPlaylist("tok", { name: "N", description: "D" });
  assert.equal(pl.id, "PL1");
  assert.deepEqual(JSON.parse(calls[0].init.body), { name: "N", description: "D", public: false });
  assert.deepEqual((await svc.listPlaylistItems("tok", "PL1")).map((i) => i.trackId), ["T1", "T0", "T2"]);
  await svc.addItems("tok", "PL1", ["spotify:track:a"]);
  await svc.removeItems("tok", "PL1", ["spotify:track:a"]);
  await svc.updatePlaylist("tok", "PL1", { name: "N2", description: "D" });
  const by = (m) => calls.find((c) => c.init.method === m && c.url.includes("/playlists/PL1"));
  assert.deepEqual(JSON.parse(calls.find((c) => c.init.method === "POST" && c.url.endsWith("/items")).init.body), { uris: ["spotify:track:a"] });
  assert.deepEqual(JSON.parse(by("DELETE").init.body), { items: [{ uri: "spotify:track:a" }] });
  assert.equal(by("PUT").url, "https://api.spotify.com/v1/playlists/PL1");
});
test("URL di autorizzazione: scope, state e show_dialog", () => {
  const { svc } = service(async () => res(200, {}));
  const url = new URL(svc.authorizeUrl({ state: "ST", redirectUri: "https://gugditalia.it/admin/spotify" }));
  assert.equal(url.origin + url.pathname, "https://accounts.spotify.com/authorize");
  assert.equal(url.searchParams.get("scope"), "playlist-modify-private playlist-modify-public playlist-read-private");
  assert.equal(url.searchParams.get("show_dialog"), "true");
  assert.equal(url.searchParams.get("state"), "ST");
  assert.equal(url.searchParams.get("client_id"), "cid");
});
test("il client non scrive mai token o testo cercato nei log", async () => {
  const logged = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.join(" "));
  try {
    const { svc } = service(async (url) => (url.includes("/api/token") ? res(200, { access_token: "SECRET-AT", expires_in: 1 }) : res(500, {})));
    await svc.searchTracks({ q: "testo-privato", page: 0 }).catch(() => {});
  } finally { Object.assign(console, orig); }
  assert.equal(logged.join("\n").match(/SECRET-AT|testo-privato/), null);
});

test("cifratura: tag accorciato rifiutato anche se il tag corto fosse valido", () => {
  const blob = sc.encryptToken("RT", KEY, "palo-1");
  const [v, iv, tag, body] = blob.split(".");
  const short = Buffer.from(tag, "base64url").subarray(0, 4).toString("base64url");
  assert.throws(() => sc.decryptToken([v, iv, short, body].join("."), KEY, "palo-1"), /token_blob_invalid/u);
  assert.equal(sc.decryptToken(blob, KEY, "palo-1"), "RT");
});
test("la lettura del corpo sta dentro il timeout, anche se il trasporto ignora l'abort", async () => {
  const { svc } = service(async () => ({ ok: true, status: 200, headers: headers(), text: () => new Promise(() => {}) }), { timeoutMs: 30 });
  const t0 = Date.now();
  await rejectsKind(svc.getMe("tok"), "unavailable");
  assert.ok(Date.now() - t0 < 1000);
});
test("ricollocamento (market=IT): la lista confronta per l'id originale linked_from", async () => {
  const { svc } = service(async () => res(200, { items: [{ item: { id: "RELINKED", uri: "spotify:track:RELINKED", type: "track", linked_from: { id: "ORIGINAL" } } }, { item: { id: "PLAIN", uri: "spotify:track:PLAIN", type: "track" } }], next: null }));
  assert.deepEqual((await svc.listPlaylistItems("tok", "PL1")).map((i) => i.trackId), ["ORIGINAL", "PLAIN"]);
});
