// Gli override degli endpoint Spotify (finto Spotify del collaudo) valgono solo
// nell'emulatore e solo su loopback http://127.0.0.1:<porta>.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { resolveSpotifyEndpoints, createSpotifyService } = require("../lib/spotifyClient.js");

const REAL = {
  apiBase: "https://api.spotify.com/v1",
  tokenUrl: "https://accounts.spotify.com/api/token",
  authorizeUrl: "https://accounts.spotify.com/authorize",
};
const FAKE_ENV = {
  SPOTIFY_API_BASE: "http://127.0.0.1:8790/v1",
  SPOTIFY_TOKEN_URL: "http://127.0.0.1:8790/api/token",
  SPOTIFY_AUTHORIZE_URL: "http://127.0.0.1:8790/authorize",
};

test("in produzione gli override sono ignorati", () => {
  assert.deepEqual(resolveSpotifyEndpoints({ ...FAKE_ENV }), REAL);
  assert.deepEqual(resolveSpotifyEndpoints({ ...FAKE_ENV, FUNCTIONS_EMULATOR: "false" }), REAL);
  assert.deepEqual(resolveSpotifyEndpoints({ ...FAKE_ENV, GCLOUD_PROJECT: "giovani-palo" }), REAL);
});

test("nell'emulatore valgono gli override su loopback", () => {
  assert.deepEqual(resolveSpotifyEndpoints({ ...FAKE_ENV, FUNCTIONS_EMULATOR: "true" }), {
    apiBase: "http://127.0.0.1:8790/v1",
    tokenUrl: "http://127.0.0.1:8790/api/token",
    authorizeUrl: "http://127.0.0.1:8790/authorize",
  });
});

test("nell'emulatore gli URL non loopback restano ignorati", () => {
  for (const bad of [
    "https://127.0.0.1:8790/v1",
    "http://localhost:8790/v1",
    "http://127.0.0.1/v1",
    "http://127.0.0.1:8790@evil.example/v1",
    "http://127.0.0.1.evil.example:8790/v1",
    "http://evil.example:8790/v1",
    "http://127.0.0.1:8790/v1?x=1",
    "http://user:pw@127.0.0.1:8790/v1",
  ]) {
    assert.deepEqual(
      resolveSpotifyEndpoints({ FUNCTIONS_EMULATOR: "true", SPOTIFY_API_BASE: bad, SPOTIFY_TOKEN_URL: bad, SPOTIFY_AUTHORIZE_URL: bad }),
      REAL,
      bad,
    );
  }
});

test("il servizio in produzione chiama i veri host anche con l'env del collaudo", async () => {
  const saved = { ...process.env };
  Object.assign(process.env, FAKE_ENV);
  delete process.env.FUNCTIONS_EMULATOR;
  try {
    const urls = [];
    const svc = createSpotifyService({
      clientId: "cid",
      getClientSecret: () => "s",
      getTokenKey: () => Buffer.alloc(32, 1).toString("base64"),
      fetchImpl: async (url) => {
        urls.push(String(url));
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ access_token: "x", expires_in: 3600, id: "u" }) };
      },
    });
    await svc.getMe("tok");
    await svc.exchangeCode({ code: "c", redirectUri: "http://127.0.0.1:5173/admin/spotify" });
    assert.ok(svc.authorizeUrl({ state: "s", redirectUri: "http://127.0.0.1:5173/admin/spotify" }).startsWith(REAL.authorizeUrl));
    assert.deepEqual(urls, [`${REAL.apiBase}/me`, REAL.tokenUrl]);
  } finally {
    for (const k of Object.keys(FAKE_ENV)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
