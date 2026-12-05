#!/usr/bin/env node
// Finto Spotify per il collaudo della playlist (solo QA, solo loopback).
// Parla le stesse API che usa functions/lib/spotifyClient.js, con le forme del
// 2026 (`/items`, `item`, `GET /tracks/{id}`), e un catalogo di canzoni e
// artisti inventati. Nessuna dipendenza, nessuna rete esterna.
//
//   node tools/qa-playlist/fake-spotify-server.mjs
//
// Variabili: FAKE_SPOTIFY_PORT (8790), FAKE_SPOTIFY_PUBLIC_BASE (base degli URL
// delle copertine, come li vede il browser: http://127.0.0.1:8790),
// FAKE_SPOTIFY_STATE (file JSON dove tenere le playlist fra un riavvio e l'altro).
//
// Admin QA (stesso server):
//   POST /__qa/fail   {method, status, reason, retryAfter, times, message}
//        method: token | me | search | track | playlists.list | playlists.create
//                | playlists.get | playlists.update | items.get | items.add
//                | items.remove | "*"
//        times: quante volte (default 1); status 429 + retryAfter (secondi);
//        status 429 + reason QUOTA_EXCEEDED; status 400 + reason invalid_grant (token).
//        {clear:true} svuota i guasti programmati.
//   POST /__qa/slow   {ms}                    ritardo su ogni risposta (0 = spento)
//   POST /__qa/account {id, displayName}      account che il prossimo /authorize collega
//   POST /__qa/authorize {mode, scopes}       mode: ok | deny ; scopes: elenco concesso
//   POST /__qa/seedPlaylist {name, owner, titles, trackIds, public}
//                                             playlist che l'account ha già (non creata
//                                             dall'app), piena dei brani indicati
//   POST /__qa/externalAdd {playlistId, trackId | title}
//                                             un collaboratore aggiunge un brano col link
//   POST /__qa/externalRemove {playlistId, trackId | title}
//                                             un collaboratore toglie un brano (tutte le copie)
//   POST /__qa/reset                          playlist, guasti, ritardo, account
//   GET  /__qa/state                          playlist, guasti, chiamate recenti
//   GET  /__qa/catalog                        le canzoni del catalogo (id, titolo, artista, esplicita)
import http from "node:http";
import { createHash } from "node:crypto";
import fs from "node:fs";

const PORT = Number(process.env.FAKE_SPOTIFY_PORT || 8790);
const HOST = "127.0.0.1";
const PUBLIC_BASE = (process.env.FAKE_SPOTIFY_PUBLIC_BASE || `http://${HOST}:${PORT}`).replace(/\/+$/u, "");
const STATE_FILE = process.env.FAKE_SPOTIFY_STATE || "";
const ALL_SCOPES = ["playlist-modify-private", "playlist-modify-public", "playlist-read-private"];
const DEFAULT_ACCOUNT = { id: "claudio.c", displayName: "Claudio C." };

// --- catalogo (tutto inventato) ----------------------------------------------
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const hashOf = (text) => createHash("sha256").update(text).digest();
function id22(seed) {
  const bytes = hashOf(seed);
  let out = "";
  for (let i = 0; out.length < 22; i += 1) out += BASE62[bytes[i % 32] % 62];
  return out;
}
// [artista, [album A, album B], [[titolo, esplicita, feat?] x4]]
const ARTISTS = [
  ["Velania Roccaforte", ["Cieli di Carta", "Terrazze"], [["Cieli di Carta"], ["Ballo sulla Terrazza"], ["Nessun Ritorno a Marzo"], ["Fragole e Temporali", true]]],
  ["Tonio Brezzi", ["Biciclette", "Stazioni"], [["Domenica in Bicicletta"], ["Il Treno delle Sette"], ["Scusa se Ritardo"], ["Mare d'Inverno"]]],
  ["I Gatti di Marzapane", ["Zucchero a Velo", "Tetti"], [["Notte di Zucchero"], ["Ballerina di Latta"], ["Il Valzer del Gatto"], ["Pioggia sui Tetti"]]],
  ["Lia Montenero", ["Brace", "Specchi"], [["Fuoco Lento"], ["Lacrime d'Argento"], ["Diavolo Gentile", true], ["Specchi Rotti", true]]],
  ["Orchestra Lunare", ["Cosmonauti", "Pianeti"], [["Tarantella Spaziale"], ["Valzer in Orbita"], ["Marcia dei Pianeti"], ["Serenata per Saturno"]]],
  ["Dario Fiorenti", ["Primavere", "Lungomare"], [["Torna da Me, Primavera"], ["Quel Caffè al Porto"], ["Estate Infinita"], ["Amore da Spiaggia"]]],
  ["Sibilla & i Rondoni", ["Rondini", "Paese"], [["Volano i Rondoni"], ["Ci Vediamo al Faro"], ["Festa in Paese", false, "Renzo Ombrello"], ["La Strada Giusta", false, "Renzo Ombrello"]]],
  ["Gli Ultimi Lampioni", ["Asfalto", "Notturno"], [["Accendi la Città", true], ["Cemento e Poesia", true], ["Corri Ancora"], ["Ultimo Autobus"]]],
  ["Nina Cardellini", ["Ottobre", "Ombre"], [["Pomeriggio d'Ottobre"], ["Mille Stelle Storte"], ["Danza con le Ombre"], ["Dimmi Dove Vai"]]],
  ["Renzo Ombrello", ["Pioggia", "Cappelli"], [["Piove e Fa Niente"], ["Il Mio Cappello"], ["Canzone per Nessuno"], ["Pasta e Fantasia"]]],
  ["Cecilia Vento", ["Rotte", "Velluto"], [["Rotta a Sud"], ["Onde di Velluto"], ["Il Capitano Distratto"], ["Bussola"]]],
  ["Le Maree di Agosto", ["Sale", "Ferragosto"], [["Sale sulla Pelle"], ["Notti di Ferragosto"], ["Ombrellone Blu"], ["Ritorno al Molo"]]],
  ["Bruno Settembre", ["Vendemmia", "Campane"], [["Vendemmia"], ["Il Vino del Nonno"], ["Foglie d'Oro"], ["Campane di Sera"]]],
  ["Greta Valdoro", ["Carnevale", "Barocco"], [["Maschera Veneziana"], ["Lume di Candela"], ["Sogno Barocco"], ["Vertigine", true]]],
  ["DJ Peschereccio", ["Reti", "Porto"], [["Rete a Strascico (Remix)"], ["Sirena Elettrica"], ["Porto Notturno"], ["Baccalà Party", true]]],
];
const albumsById = new Map();
const tracks = [];
for (const [artistName, albumNames, songs] of ARTISTS) {
  const artistId = id22(`artist:${artistName}`);
  const albums = albumNames.map((name) => {
    const album = { id: id22(`album:${artistName}:${name}`), name };
    albumsById.set(album.id, album);
    return album;
  });
  songs.forEach(([title, explicit = false, feat], index) => {
    const album = albums[index < 2 ? 0 : 1];
    const h = hashOf(`duration:${artistName}:${title}`);
    const id = id22(`track:${artistName}:${title}`);
    tracks.push({
      id,
      uri: `spotify:track:${id}`,
      type: "track",
      name: title,
      explicit,
      duration_ms: 95000 + ((h[0] << 8) | h[1]) % 250000,
      external_urls: { spotify: `https://open.spotify.com/track/${id}` },
      artists: [{ id: artistId, name: artistName }, ...(feat ? [{ id: id22(`artist:${feat}`), name: feat }] : [])],
      album: { id: album.id, name: album.name, type: "album" },
    });
  });
}
const trackById = new Map(tracks.map((t) => [t.id, t]));
const fold = (text) => String(text).normalize("NFD").replace(/[̀-ͯ]/gu, "").toLowerCase();
const haystack = new Map(tracks.map((t) => [t.id, fold(`${t.name} ${t.artists.map((a) => a.name).join(" ")} ${t.album.name}`)]));

const withImages = (track) => ({
  ...track,
  album: {
    ...track.album,
    images: [640, 300, 64].map((size) => ({ url: `${PUBLIC_BASE}/img/${track.album.id}-${size}.svg`, width: size, height: size })),
  },
});

// Copertina astratta e senza testo: sfumatura e forme dedotte dall'id album.
function coverSvg(albumId, size) {
  const h = hashOf(`cover:${albumId}`);
  const hue = (n) => Math.round((h[n] / 255) * 360);
  const [h1, h2, h3] = [hue(0), (hue(0) + 40 + (h[1] % 90)) % 360, hue(2)];
  const pct = (n, lo, hi) => Math.round(lo + (h[n] / 255) * (hi - lo));
  const shapes = [];
  for (let i = 0; i < 4; i += 1) {
    const kind = h[10 + i] % 3;
    const x = pct(14 + i, 5, 95), y = pct(18 + i, 5, 95), r = pct(22 + i, 8, 38);
    const fill = `hsl(${(h3 + i * 47) % 360} 75% ${55 + (h[26 + i] % 25)}%)`;
    const op = (0.35 + (h[30 + (i % 2)] % 40) / 100).toFixed(2);
    if (kind === 0) shapes.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" fill-opacity="${op}"/>`);
    else if (kind === 1) shapes.push(`<rect x="${x - r / 2}" y="${y - r / 2}" width="${r}" height="${r}" rx="${r / 5}" fill="${fill}" fill-opacity="${op}" transform="rotate(${h[6 + i] % 90} ${x} ${y})"/>`);
    else shapes.push(`<path d="M${x - r} ${y} A${r} ${r} 0 0 1 ${x + r} ${y}" fill="none" stroke="${fill}" stroke-opacity="${op}" stroke-width="${Math.max(4, r / 3)}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h1} 70% 52%)"/><stop offset="1" stop-color="hsl(${h2} 75% 28%)"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/>${shapes.join("")}</svg>`;
}

// --- stato -------------------------------------------------------------------
const state = {
  playlists: new Map(), // id -> { id, owner, name, description, public, uris: [] }
  failures: [], // { method, status, reason, retryAfter, message, times }
  slowMs: 0,
  account: { ...DEFAULT_ACCOUNT },
  authorizeMode: "ok",
  scopes: [...ALL_SCOPES],
  nextPlaylist: 1,
  nextExisting: 1,
  calls: [],
};
function load() {
  if (!STATE_FILE || !fs.existsSync(STATE_FILE)) return;
  try {
    const saved = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    state.playlists = new Map((saved.playlists || []).map((p) => [p.id, p]));
    state.nextPlaylist = saved.nextPlaylist || state.playlists.size + 1;
    state.nextExisting = saved.nextExisting || state.playlists.size + 1;
  } catch {
    /* stato illeggibile: si riparte vuoti */
  }
}
function save() {
  if (!STATE_FILE) return;
  fs.writeFileSync(STATE_FILE, JSON.stringify({ playlists: [...state.playlists.values()], nextPlaylist: state.nextPlaylist, nextExisting: state.nextExisting }));
}
load();

// --- helpers HTTP ---------------------------------------------------------------
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS" };
function send(res, status, body, headers = {}) {
  const payload = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { ...CORS, "content-type": typeof body === "string" ? headers["content-type"] || "text/plain" : "application/json", ...headers });
  res.end(payload);
}
const apiError = (res, status, message, extra = {}, headers = {}) => send(res, status, { error: { status, message, ...extra } }, headers);
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  if ((req.headers["content-type"] || "").includes("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text));
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}
const accountOfToken = (token) => /^FAKE-(?:AT|RT)-([a-z0-9.]+)(?:-\d+)?$/u.exec(token || "")?.[1] || null;
const bearer = (req) => /^Bearer (.+)$/u.exec(req.headers.authorization || "")?.[1] || "";
const validAccess = (token) => token.startsWith("FAKE-AT-");

// Consuma un guasto programmato per `method`, se c'è; risponde e restituisce true.
function scriptedFailure(res, method) {
  const index = state.failures.findIndex((f) => f.method === method || f.method === "*");
  if (index < 0) return false;
  const failure = state.failures[index];
  if (failure.times > 0 && (failure.times -= 1) === 0) state.failures.splice(index, 1);
  const headers = failure.retryAfter !== undefined ? { "retry-after": String(failure.retryAfter) } : {};
  if (method === "token" && failure.reason === "invalid_grant")
    send(res, failure.status || 400, { error: "invalid_grant", error_description: failure.message || "Refresh token revoked" }, headers);
  else apiError(res, failure.status || 500, failure.message || failure.reason || "Scripted failure", failure.reason ? { reason: failure.reason } : {}, headers);
  return true;
}

function playlistView(p) {
  return { id: p.id, name: p.name, description: p.description, public: p.public, collaborative: p.collaborative === true, owner: { id: p.owner }, external_urls: { spotify: `https://open.spotify.com/playlist/${p.id}` }, tracks: { total: p.uris.length }, type: "playlist" };
}
const trackIdOfUri = (uri) => /^spotify:track:([A-Za-z0-9]{22})$/u.exec(String(uri))?.[1] || null;
const pageUrl = (pathname, params, offset, limit, total) =>
  offset + limit < total ? `${PUBLIC_BASE}${pathname}?${new URLSearchParams({ ...params, offset: String(offset + limit), limit: String(limit) })}` : null;

// --- router --------------------------------------------------------------------
async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const path = url.pathname;
  if (req.method === "OPTIONS") return send(res, 204, undefined);
  if (state.slowMs > 0 && !path.startsWith("/__qa/") && !path.startsWith("/img/")) await new Promise((r) => setTimeout(r, state.slowMs));
  const log = (note) => {
    state.calls.push({ at: new Date().toISOString(), method: req.method, path: path + (url.search ? "?…" : ""), note });
    if (state.calls.length > 300) state.calls.shift();
  };

  // QA admin
  if (path.startsWith("/__qa/")) {
    const body = req.method === "POST" ? await readBody(req) : {};
    if (path === "/__qa/state" && req.method === "GET")
      return send(res, 200, {
        account: state.account,
        authorizeMode: state.authorizeMode,
        scopes: state.scopes,
        slowMs: state.slowMs,
        failures: state.failures,
        playlists: [...state.playlists.values()].map((p) => ({
          ...playlistView(p),
          items: p.uris.map((uri) => {
            const t = trackById.get(trackIdOfUri(uri));
            return t ? `${t.name} — ${t.artists[0].name}${t.explicit ? " [E]" : ""}` : uri;
          }),
        })),
        calls: state.calls.slice(-60),
        catalog: tracks.length,
      });
    if (path === "/__qa/catalog" && req.method === "GET")
      return send(res, 200, tracks.map((t) => ({ id: t.id, title: t.name, artist: t.artists[0].name, explicit: t.explicit, durationMs: t.duration_ms })));
    if (path === "/__qa/fail" && req.method === "POST") {
      if (body.clear) state.failures = [];
      else state.failures.push({ method: body.method || "*", status: Number(body.status) || 500, reason: body.reason || null, retryAfter: body.retryAfter, message: body.message || null, times: body.times === undefined ? 1 : Number(body.times) });
      return send(res, 200, { failures: state.failures });
    }
    if (path === "/__qa/slow" && req.method === "POST") {
      state.slowMs = Math.max(0, Math.min(60000, Number(body.ms) || 0));
      return send(res, 200, { slowMs: state.slowMs });
    }
    if (path === "/__qa/account" && req.method === "POST") {
      if (!/^[a-z0-9.]{2,40}$/u.test(body.id || "")) return send(res, 400, { error: "id: 2-40 caratteri a-z 0-9 ." });
      state.account = { id: body.id, displayName: String(body.displayName || body.id).slice(0, 60) };
      return send(res, 200, state.account);
    }
    if (path === "/__qa/authorize" && req.method === "POST") {
      state.authorizeMode = body.mode === "deny" ? "deny" : "ok";
      state.scopes = Array.isArray(body.scopes) ? body.scopes.map(String) : [...ALL_SCOPES];
      return send(res, 200, { authorizeMode: state.authorizeMode, scopes: state.scopes });
    }
    // Brano del catalogo per id o per titolo esatto.
    const catalogTrack = (b) => (b.trackId ? trackById.get(String(b.trackId)) : tracks.find((t) => t.name === b.title)) || null;
    if (path === "/__qa/seedPlaylist" && req.method === "POST") {
      const owner = /^[a-z0-9.]{2,40}$/u.test(body.owner || "") ? body.owner : state.account.id;
      const wanted = [...(Array.isArray(body.trackIds) ? body.trackIds.map((trackId) => ({ trackId })) : []), ...(Array.isArray(body.titles) ? body.titles.map((title) => ({ title })) : [])];
      const found = wanted.map(catalogTrack);
      if (found.some((t) => !t)) return send(res, 400, { error: "brano non nel catalogo" });
      const id = `FkEx${String(state.nextExisting++).padStart(18, "0")}`;
      const p = { id, owner, name: String(body.name || "Playlist esistente").slice(0, 100), description: "", public: body.public !== false, collaborative: body.collaborative === true, uris: found.map((t) => t.uri) };
      state.playlists.set(id, p);
      save();
      return send(res, 200, { ...playlistView(p), link: `https://open.spotify.com/playlist/${id}` });
    }
    if ((path === "/__qa/externalAdd" || path === "/__qa/externalRemove") && req.method === "POST") {
      const p = state.playlists.get(String(body.playlistId || ""));
      const t = catalogTrack(body);
      if (!p || !t) return send(res, 400, { error: "playlist o brano sconosciuti" });
      if (path === "/__qa/externalAdd") p.uris.push(t.uri);
      else p.uris = p.uris.filter((u) => u !== t.uri);
      save();
      return send(res, 200, { ...playlistView(p), items: p.uris.length });
    }
    if (path === "/__qa/reset" && req.method === "POST") {
      state.playlists.clear();
      state.failures = [];
      state.slowMs = 0;
      state.account = { ...DEFAULT_ACCOUNT };
      state.authorizeMode = "ok";
      state.scopes = [...ALL_SCOPES];
      state.calls = [];
      save();
      return send(res, 200, { reset: true });
    }
    return send(res, 404, { error: "not found" });
  }

  // Copertine
  const img = /^\/img\/([A-Za-z0-9]{22})-(64|300|640)\.svg$/u.exec(path);
  if (img && albumsById.has(img[1])) return send(res, 200, coverSvg(img[1], Number(img[2])), { "content-type": "image/svg+xml", "cache-control": "public, max-age=3600" });

  // Autorizzazione: nessuna pagina, rimanda subito all'app con code e state.
  if (path === "/authorize" && req.method === "GET") {
    const redirect = url.searchParams.get("redirect_uri") || "";
    let target;
    try {
      target = new URL(redirect);
    } catch {
      return send(res, 400, "redirect_uri non valido");
    }
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1") return send(res, 400, "redirect_uri solo http://127.0.0.1");
    if (state.authorizeMode === "deny") target.searchParams.set("error", "access_denied");
    else {
      const granted = state.scopes.join(" ");
      target.searchParams.set("code", `FAKECODE.${state.account.id}.${Buffer.from(granted).toString("base64url")}`);
    }
    target.searchParams.set("state", url.searchParams.get("state") || "");
    log(`authorize -> ${state.authorizeMode}`);
    return send(res, 302, undefined, { location: target.toString() });
  }

  // Token
  if (path === "/api/token" && req.method === "POST") {
    const body = await readBody(req);
    log(`token ${body.grant_type}`);
    if (!/^Basic /u.test(req.headers.authorization || "")) return send(res, 401, { error: "invalid_client" });
    if (scriptedFailure(res, "token")) return;
    if (body.grant_type === "client_credentials") return send(res, 200, { access_token: `FAKE-AT-app-${Date.now() % 100000}`, token_type: "Bearer", expires_in: 3600 });
    if (body.grant_type === "authorization_code") {
      const m = /^FAKECODE\.([a-z0-9.]+)\.([A-Za-z0-9_-]*)$/u.exec(body.code || "");
      if (!m) return send(res, 400, { error: "invalid_grant", error_description: "Invalid authorization code" });
      const scope = Buffer.from(m[2], "base64url").toString("utf8");
      return send(res, 200, { access_token: `FAKE-AT-${m[1]}-${Date.now() % 100000}`, token_type: "Bearer", expires_in: 3600, refresh_token: `FAKE-RT-${m[1]}`, scope });
    }
    if (body.grant_type === "refresh_token") {
      const account = /^FAKE-RT-([a-z0-9.]+)$/u.exec(body.refresh_token || "")?.[1];
      if (!account) return send(res, 400, { error: "invalid_grant", error_description: "Refresh token revoked" });
      return send(res, 200, { access_token: `FAKE-AT-${account}-${Date.now() % 100000}`, token_type: "Bearer", expires_in: 3600, scope: ALL_SCOPES.join(" ") });
    }
    return send(res, 400, { error: "unsupported_grant_type" });
  }

  // Web API
  if (!path.startsWith("/v1/")) return send(res, 404, { error: "not found" });
  const token = bearer(req);
  const account = accountOfToken(token);
  const auth = () => {
    if (validAccess(token)) return true;
    apiError(res, 401, "Invalid access token");
    return false;
  };
  const userAuth = () => {
    if (!auth()) return false;
    if (account === "app") {
      apiError(res, 403, "Forbidden: user token required");
      return false;
    }
    return true;
  };
  const route = path.slice(3);
  const limitOf = (def, max) => Math.max(1, Math.min(max, Number(url.searchParams.get("limit")) || def));
  const offsetOf = () => Math.max(0, Number(url.searchParams.get("offset")) || 0);

  if (route === "/me" && req.method === "GET") {
    log("me");
    if (scriptedFailure(res, "me") || !userAuth()) return;
    const display = account === state.account.id ? state.account.displayName : account;
    return send(res, 200, { id: account, display_name: display, type: "user" });
  }
  if (route === "/search" && req.method === "GET") {
    log("search");
    if (scriptedFailure(res, "search") || !auth()) return;
    const q = url.searchParams.get("q") || "";
    if (url.searchParams.get("type") !== "track" || !q.trim()) return apiError(res, 400, "Invalid request");
    const limit = Number(url.searchParams.get("limit") || 5);
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) return apiError(res, 400, "Invalid limit");
    const offset = offsetOf();
    const words = fold(q).split(/\s+/u).filter(Boolean);
    const found = tracks.filter((t) => words.every((w) => haystack.get(t.id).includes(w)));
    const items = found.slice(offset, offset + limit).map(withImages);
    return send(res, 200, { tracks: { href: "", limit, offset, total: found.length, items, next: pageUrl("/v1/search", { q, type: "track", market: url.searchParams.get("market") || "" }, offset, limit, found.length), previous: null } });
  }
  const trackRoute = /^\/tracks\/([^/]+)$/u.exec(route);
  if (trackRoute && req.method === "GET") {
    log("track");
    if (scriptedFailure(res, "track") || !auth()) return;
    const t = trackById.get(trackRoute[1]);
    return t ? send(res, 200, withImages(t)) : apiError(res, 404, "Non existing id");
  }
  if (route === "/me/playlists") {
    if (!userAuth()) return;
    if (req.method === "GET") {
      log("playlists.list");
      if (scriptedFailure(res, "playlists.list")) return;
      const limit = limitOf(20, 50), offset = offsetOf();
      const mine = [...state.playlists.values()].filter((p) => p.owner === account);
      return send(res, 200, { limit, offset, total: mine.length, items: mine.slice(offset, offset + limit).map(playlistView), next: pageUrl("/v1/me/playlists", {}, offset, limit, mine.length) });
    }
    if (req.method === "POST") {
      log("playlists.create");
      if (scriptedFailure(res, "playlists.create")) return;
      const body = await readBody(req);
      if (!body.name) return apiError(res, 400, "Missing name");
      const id = `FkPl${String(state.nextPlaylist++).padStart(18, "0")}`;
      const p = { id, owner: account, name: String(body.name), description: String(body.description || ""), public: body.public === true, uris: [] };
      state.playlists.set(id, p);
      save();
      return send(res, 201, playlistView(p));
    }
  }
  const plRoute = /^\/playlists\/([^/]+)(\/items)?$/u.exec(route);
  if (plRoute) {
    if (!userAuth()) return;
    const p = state.playlists.get(plRoute[1]);
    const items = !!plRoute[2];
    const op = `${items ? "items" : "playlists"}.${{ GET: "get", POST: "add", PUT: "update", DELETE: "remove" }[req.method] || "?"}`;
    log(op);
    if (scriptedFailure(res, op)) return;
    // Una playlist pubblica (o propria) si legge con qualunque token utente;
    // modificarla resta del proprietario.
    if (!p || (p.owner !== account && !(p.public && req.method === "GET"))) return apiError(res, 404, "Playlist not found");
    if (p.owner !== account && req.method !== "GET") return apiError(res, 403, "You cannot modify a playlist you don't own");
    if (!items && req.method === "GET") return send(res, 200, playlistView(p));
    if (!items && req.method === "PUT") {
      const body = await readBody(req);
      if (typeof body.name === "string") p.name = body.name;
      if (typeof body.description === "string") p.description = body.description;
      save();
      return send(res, 200, undefined);
    }
    if (items && req.method === "GET") {
      const limit = limitOf(50, 50), offset = offsetOf();
      const rows = p.uris.slice(offset, offset + limit).map((uri, i) => {
        const t = trackById.get(trackIdOfUri(uri));
        return { added_at: "2026-12-05T10:00:00Z", added_by: { id: p.owner }, is_local: false, item: t ? withImages(t) : null };
      });
      return send(res, 200, { limit, offset, total: p.uris.length, items: rows, next: pageUrl(path, { market: url.searchParams.get("market") || "" }, offset, limit, p.uris.length) });
    }
    if (items && req.method === "POST") {
      const body = await readBody(req);
      const uris = Array.isArray(body.uris) ? body.uris : [];
      if (!uris.length || uris.length > 100 || uris.some((u) => !trackIdOfUri(u))) return apiError(res, 400, "Invalid track uris");
      if (uris.some((u) => !trackById.has(trackIdOfUri(u)))) return apiError(res, 400, "Non existing id");
      p.uris.push(...uris);
      save();
      return send(res, 201, { snapshot_id: `snap-${p.uris.length}` });
    }
    if (items && req.method === "DELETE") {
      const body = await readBody(req);
      const gone = new Set((Array.isArray(body.items) ? body.items : []).map((i) => i?.uri));
      if (!gone.size || gone.size > 100) return apiError(res, 400, "Invalid items");
      p.uris = p.uris.filter((u) => !gone.has(u));
      save();
      return send(res, 200, { snapshot_id: `snap-${p.uris.length}` });
    }
  }
  return apiError(res, 404, "Service not found");
}

http
  .createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error("errore:", error?.message || error);
      if (!res.headersSent) send(res, 500, { error: { status: 500, message: "fake error" } });
    });
  })
  .listen(PORT, HOST, () => console.log(`Finto Spotify su http://${HOST}:${PORT} (${tracks.length} canzoni, ${albumsById.size} album)`));
