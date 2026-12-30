// Elenco pubblico di home e /activities: scheletro, strada di riserva (REST) e «Riprova».
// Run on the QA host with Vite (dev, emulator mode) and the Firestore emulator already running.
// Required: PLAYWRIGHT_MODULE, QA_BASE_URL, GCLOUD_PROJECT=demo-*,
// FIRESTORE_EMULATOR_HOST=127.0.0.1:<port>. Optional: QA_BROWSER_CHANNEL (e.g. chrome).
// Example: node tests/browser/publicListLoading.mjs
// Admin SDK only seeds synthetic stakes and activities. Every read under test goes through the
// real application as an anonymous visitor, so the emulator applies firestore.rules to both the
// SDK query and the REST fallback.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";

const projectId = process.env.GCLOUD_PROJECT;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const base = new URL(process.env.QA_BASE_URL ?? "http://invalid.invalid");
const localHost = host => /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.test(host ?? "") && Number(host.split(":")[1]) <= 65535;
assert.match(projectId ?? "", /^demo-[a-z0-9-]+$/, "Serve un progetto demo-* esplicito");
assert.ok(localHost(firestoreHost), "Serve l'emulatore Firestore su loopback, con porta esplicita");
assert.ok(base.protocol === "http:" && ["127.0.0.1", "localhost"].includes(base.hostname), "QA_BASE_URL deve essere locale");
assert.ok(process.env.PLAYWRIGHT_MODULE, "Indicare PLAYWRIGHT_MODULE sul nodo QA");
// No Admin SDK import, initialization or REST request precedes these guards.
const require = createRequire(new URL("../../functions/package.json", import.meta.url));
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const app = initializeApp({ projectId }, `qa-list-loading-${randomUUID()}`);
const db = getFirestore(app);
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const browser = await chromium.launch(process.env.QA_BROWSER_CHANNEL ? { channel: process.env.QA_BROWSER_CHANNEL } : {});

const run = randomUUID().slice(0, 8);
const stakes = {
  full: { id: `qa-list-${run}-pieno`, name: `Palo sintetico pieno ${run}`, isActive: true },
  empty: { id: `qa-list-${run}-vuoto`, name: `Palo sintetico vuoto ${run}`, isActive: true },
  off: { id: `qa-list-${run}-spento`, name: `Palo sintetico spento ${run}`, isActive: false },
};
const titles = {
  shown: `Festa sintetica ${run}`,
  past: `Serata sintetica passata ${run}`,
  draft: `Bozza sintetica ${run}`,
  hidden: `Nascosta sintetica ${run}`,
  private: `Privata sintetica ${run}`,
  off: `Attività del palo spento ${run}`,
};
// Ha la forma di un id di Firestore: la scheda legge quel solo documento, senza passare dall'elenco.
const pastId = `qaPassata${run}000`;
assert.match(pastId, /^[A-Za-z0-9]{20}$/);
const port = firestoreHost.split(":")[1];
const isSdk = url => url.includes(`:${port}/google.firestore.v1.Firestore/`);
const isRest = url => url.includes(`:${port}/v1/`) && url.includes(":runQuery");
const isFirestore = url => url.includes(`:${port}/`);
const isRestFor = (url, stakeId) => isRest(url) && url.includes(`/stakes/${stakeId}:runQuery`);
const LIST = "ol.list li a.row, ul.rail li a.card";

function activity(title, extra = {}) {
  const now = "2026-10-20T10:00:00.000Z";
  return {
    title, description: "Dati sintetici del collaudo.", year: 2099, audience: "congiunta", activityType: "standard",
    status: "registrations_open", isPublic: true, isVisible: true, location: "Sala sintetica",
    startDate: "2099-02-20T17:00:00.000Z", endDate: "2099-02-20T21:00:00.000Z",
    registrationOpen: "2026-10-01T08:00:00.000Z", registrationClose: "2099-02-18T20:00:00.000Z",
    overnight: false, heroImageUrl: "", heroImagePath: "", questionsEnabled: false, requiresParentAuthorization: false,
    // Tipi che la strada REST deve convertire come fa l'SDK.
    publishedMoments: 0, capacity: 42.5, lastSyncedAt: Timestamp.fromDate(new Date("2026-12-01T09:30:00.000Z")),
    extra: { tags: ["uno", "due"], nested: { ok: true, none: null }, empty: {}, list: [] },
    createdAt: now, updatedAt: now, ...extra,
  };
}

// Cosa mostra la pagina a ogni cambiamento: serve a dire «mai» e non solo «alla fine no».
function observe() {
  const log = [];
  window.__timeline = log;
  let last = "";
  const visible = element => Boolean(element) && !element.hidden && element.getClientRects().length > 0;
  const snap = () => {
    const state = {
      count: (document.querySelector(".count")?.textContent || "").replace(/\u00a0/g, "").trim(),
      rows: document.querySelectorAll("ol.list li a.row, ul.rail li a.card").length,
      skeleton: document.querySelectorAll(".skel").length,
      empty: [...document.querySelectorAll(".empty, .card.none .media")].filter(visible).filter(element => element.getAttribute("role") !== "alert").length,
      alert: [...document.querySelectorAll("[role=alert]")].filter(visible).map(element => element.textContent.replace(/\s+/g, " ").trim()).join(" | "),
      titles: [...document.querySelectorAll("ol.list li a.row h2, ul.rail li a.card h3")].map(element => element.textContent).join(" | "),
    };
    const text = JSON.stringify(state);
    if (text !== last) { last = text; log.push({ at: Math.round(performance.now()), ...state }); }
  };
  new MutationObserver(snap).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
}

async function visitor(viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, locale: "it-IT", timezoneId: "Europe/Rome", serviceWorkers: "block" });
  await context.addInitScript(observe);
  const counts = { rest: 0 };
  context.on("request", request => { if (isRest(request.url())) counts.rest += 1; });
  // Nessuna richiesta esce dalla macchina.
  await context.route("**/*", route => ["127.0.0.1", "localhost"].includes(new URL(route.request().url()).hostname) ? route.fallback() : route.abort());
  return { context, counts };
}

const WAIT = {
  list: () => document.querySelectorAll("ol.list li a.row, ul.rail li a.card").length > 0,
  empty: () => [...document.querySelectorAll(".empty, .card.none .media")].some(element => !element.hidden && element.getClientRects().length > 0 && element.getAttribute("role") !== "alert"),
  alert: () => [...document.querySelectorAll("[role=alert]")].some(element => element.getClientRects().length > 0),
};

async function open(context, path, until = "list") {
  const page = await context.newPage();
  const started = Date.now();
  await page.goto(`${base.origin}${path}`, { waitUntil: "commit" });
  await page.waitForFunction(WAIT[until], null, { timeout: 20000 });
  const ms = Date.now() - started;
  await page.waitForTimeout(500);
  return { page, ms };
}

const rowsOf = page => page.evaluate(selector => [...document.querySelectorAll(selector)].map(row => row.innerText.replace(/\s+/g, " ").trim()), LIST);
const timelineOf = page => page.evaluate(() => window.__timeline);
// «Nessuna attività» o «0 attività» a schermo: lecito solo dove il palo è vuoto davvero.
const emptyClaims = timeline => timeline.filter(state => state.empty > 0 || /^0 attivit/.test(state.count)).map(state => `${state.at} ms: ${state.count || "messaggio di elenco vuoto"}`);
const lastOf = timeline => timeline[timeline.length - 1];
const mine = rows => rows.filter(row => row.includes(run));

try {
  const seed = db.batch();
  for (const stake of Object.values(stakes)) {
    seed.set(db.doc(`stakes/${stake.id}`), { name: stake.name, stakeName: stake.name, slug: stake.id, isActive: stake.isActive, updatedAt: "2026-10-20T10:00:00.000Z" });
  }
  const at = (stake, id) => db.doc(`stakes/${stake.id}/activities/${id}`);
  seed.set(at(stakes.full, "mostrata"), activity(titles.shown));
  seed.set(at(stakes.full, pastId), activity(titles.past, { status: "completed", startDate: "2020-02-20T17:00:00.000Z", endDate: "2020-02-20T21:00:00.000Z" }));
  seed.set(at(stakes.full, "bozza"), activity(titles.draft, { status: "draft" }));
  seed.set(at(stakes.full, "nascosta"), activity(titles.hidden, { isVisible: false }));
  seed.set(at(stakes.full, "privata"), activity(titles.private, { isPublic: false }));
  seed.set(at(stakes.off, "spento"), activity(titles.off));
  await seed.commit();

  // ---- SDK: la strada di sempre, nessuna lettura in più ---------------------------------
  let session = await visitor();
  let view = await open(session.context, "/activities");
  const sdkRows = await rowsOf(view.page);
  const sdkStakes = await view.page.evaluate(() => [...document.querySelectorAll("#palo-top option")].map(option => option.textContent.trim()));
  assert.deepEqual(mine(sdkRows).map(row => row.includes(titles.shown)), [true], "Del palo sintetico si vede solo l'attività pubblica in programma");
  for (const title of [titles.draft, titles.hidden, titles.private, titles.off, titles.past]) {
    assert.ok(!sdkRows.join("\n").includes(title), `Non deve comparire: ${title}`);
  }
  assert.ok(sdkStakes.includes(stakes.full.name) && sdkStakes.includes(stakes.empty.name) && !sdkStakes.includes(stakes.off.name), "Nel menu i pali attivi, non quello spento");
  assert.equal(session.counts.rest, 0, "Con l'SDK che risponde non parte nessuna lettura REST");
  assert.deepEqual(emptyClaims(await timelineOf(view.page)), [], "Durante il caricamento mai «nessuna attività»");
  const sdkPast = await rowsOf((await open(session.context, "/activities?time=past")).page);
  assert.ok(sdkPast.join("\n").includes(titles.past));
  const sdkHome = await rowsOf((await open(session.context, "/")).page);
  await session.context.close();
  console.log(`PASS SDK: elenco pubblico in ${view.ms} ms, nessuna lettura REST`);

  // ---- REST: canale dell'SDK muto, stesse righe con le stesse rules ---------------------
  session = await visitor();
  await session.context.route(url => isSdk(url.href), () => {});
  view = await open(session.context, "/activities");
  let timeline = await timelineOf(view.page);
  assert.deepEqual(await rowsOf(view.page), sdkRows, "REST e SDK danno le stesse righe");
  assert.deepEqual(await view.page.evaluate(() => [...document.querySelectorAll("#palo-top option")].map(option => option.textContent.trim())), sdkStakes);
  assert.deepEqual(emptyClaims(timeline), [], "Nell'attesa mai «nessuna attività»");
  assert.ok(timeline.some(state => state.skeleton > 0), "Nell'attesa c'è lo scheletro");
  assert.ok(view.ms >= 1900 && view.ms < 5000, `La riserva parte a due secondi: elenco a ${view.ms} ms`);
  assert.equal(session.counts.rest, sdkStakes.length, "Una lettura per i pali e una per palo attivo");
  assert.deepEqual(await rowsOf((await open(session.context, "/activities?time=past")).page), sdkPast, "Anche le passate sono uguali");
  assert.deepEqual(await rowsOf((await open(session.context, "/")).page), sdkHome, "Anche le card di home sono uguali");
  await session.context.close();
  console.log(`PASS REST: stesse righe dell'SDK in ${view.ms} ms`);

  // ---- Un palo non risponde: elenco parziale con «Riprova» ------------------------------
  session = await visitor();
  let silent = true;
  await session.context.route(url => isSdk(url.href), () => {});
  await session.context.route(url => isRestFor(url.href, stakes.full.id), route => silent ? route.abort("connectionrefused") : route.fallback());
  view = await open(session.context, "/activities", sdkRows.length > 1 ? "list" : "alert");
  timeline = await timelineOf(view.page);
  assert.deepEqual(await rowsOf(view.page), sdkRows.filter(row => !row.includes(run)), "Restano le attività degli altri pali");
  assert.match(lastOf(timeline).alert, /Il server non risponde/);
  assert.deepEqual(emptyClaims(timeline), [], "Con un palo non letto mai «nessuna attività»");
  silent = false;
  await view.page.getByRole("button", { name: "Riprova" }).first().click();
  await view.page.waitForFunction(expected => document.querySelectorAll("ol.list li a.row").length === expected, sdkRows.length, { timeout: 15000 });
  await view.page.waitForTimeout(400);
  assert.deepEqual(await rowsOf(view.page), sdkRows, "Dopo «Riprova» l'elenco è completo");
  assert.equal(lastOf(await timelineOf(view.page)).alert, "", "Dopo «Riprova» l'avviso sparisce");
  await session.context.close();
  console.log("PASS palo che non risponde: elenco parziale, «Riprova», elenco completo");

  // ---- Palo davvero senza attività: «nessuna attività» è un dato ------------------------
  session = await visitor();
  view = await open(session.context, `/activities?stake=${stakes.empty.id}`, "empty");
  timeline = await timelineOf(view.page);
  assert.equal(lastOf(timeline).count, "0 attività");
  assert.equal(lastOf(timeline).alert, "");
  assert.equal(session.counts.rest, 0);
  await session.context.close();
  session = await visitor();
  await session.context.route(url => isSdk(url.href), () => {});
  view = await open(session.context, `/activities?stake=${stakes.empty.id}`, "empty");
  timeline = await timelineOf(view.page);
  assert.equal(lastOf(timeline).alert, "");
  assert.ok(timeline.find(state => state.empty > 0).at >= 1900, "Via REST il vuoto compare solo a lettura finita");
  await session.context.close();
  console.log("PASS palo senza attività: «nessuna attività» dal server, via SDK e via REST");

  // ---- Niente risponde: avviso con «Riprova», poi la rete torna -------------------------
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    for (const path of [`/activities?stake=${stakes.empty.id}`, "/activities", "/"]) {
      session = await visitor(viewport);
      let down = true;
      await session.context.route(url => isFirestore(url.href), route => down ? route.abort("connectionrefused") : route.fallback());
      view = await open(session.context, path, "alert");
      timeline = await timelineOf(view.page);
      assert.match(lastOf(timeline).alert, /Caricamento non riuscito/);
      assert.deepEqual(emptyClaims(timeline), [], `${path}: a rete assente mai «nessuna attività»`);
      down = false;
      await view.page.getByRole("button", { name: "Riprova" }).first().click();
      await view.page.waitForFunction(path.includes(stakes.empty.id) ? WAIT.empty : WAIT.list, null, { timeout: 15000 });
      assert.equal(lastOf(await timelineOf(view.page)).alert, "", `${path}: dopo «Riprova» l'avviso sparisce`);
      await session.context.close();
    }
  }
  console.log("PASS niente risponde: avviso con «Riprova» su home e catalogo, a 1280 e 390 px");

  // ---- Cambio di palo mentre una lettura è in corso -------------------------------------
  session = await visitor();
  await session.context.route(url => isSdk(url.href), () => {});
  await session.context.route(url => isRest(url.href), async route => { await new Promise(resolve => setTimeout(resolve, 1500)); await route.fallback().catch(() => {}); });
  const page = await session.context.newPage();
  await page.goto(`${base.origin}/activities?stake=${stakes.empty.id}`, { waitUntil: "commit" });
  await page.waitForFunction(name => [...document.querySelectorAll("#palo-top option")].some(option => option.textContent.trim() === name), stakes.full.name, { timeout: 20000 });
  const stakeFilter = page.locator(".filters select").first();
  await stakeFilter.selectOption(stakes.full.id);
  await page.waitForFunction(WAIT.list, null, { timeout: 20000 });
  await page.waitForTimeout(2500);
  timeline = await timelineOf(page);
  assert.equal(lastOf(timeline).titles, titles.shown, "Resta l'elenco del palo scelto per ultimo");
  assert.deepEqual(emptyClaims(timeline), [], "Il vuoto del palo di prima non compare sotto il palo nuovo");
  await stakeFilter.selectOption(stakes.empty.id);
  await page.waitForFunction(WAIT.empty, null, { timeout: 10000 });
  await session.context.close();
  console.log("PASS cambio di palo in corsa: nessun elenco del palo sbagliato");

  // ---- In cache solo un'attività passata, aperta dal suo link ---------------------------
  // Chi ha aperto il link di un'attività ha in cache quel solo documento. Per l'SDK la query
  // dell'elenco trova «qualcosa», ma non è l'elenco: finché il server non risponde, da una
  // strada o dall'altra, la pagina non dice «nessuna attività».
  const withPastInCache = async viewport => {
    const next = await visitor(viewport);
    const detail = await next.context.newPage();
    await detail.goto(`${base.origin}/activities/${pastId}?stake=${stakes.full.id}`, { waitUntil: "commit" });
    await detail.waitForFunction(title => document.body.innerText.includes(title), titles.past, { timeout: 20000 });
    await detail.waitForTimeout(1000);
    await detail.close();
    next.counts.rest = 0;
    return next;
  };
  const catalog = `/activities?stake=${stakes.full.id}`;

  // Il server risponde all'SDK: l'elenco vero, e nessuna lettura in più.
  session = await withPastInCache();
  view = await open(session.context, catalog);
  timeline = await timelineOf(view.page);
  assert.deepEqual(emptyClaims(timeline), [], "Cache con la sola attività passata: mai «nessuna attività»");
  assert.equal(lastOf(timeline).titles, titles.shown);
  assert.equal(session.counts.rest, 0, "Con il server che risponde all'SDK non parte nessuna lettura REST");
  await session.context.close();

  // Canale dell'SDK muto: scheletro, poi l'elenco vero dalla riserva a due secondi.
  session = await withPastInCache();
  await session.context.route(url => isSdk(url.href), () => {});
  view = await open(session.context, catalog);
  timeline = await timelineOf(view.page);
  assert.deepEqual(emptyClaims(timeline), [], "Cache vecchia e canale muto: mai «nessuna attività»");
  assert.ok(timeline.some(state => state.skeleton > 0), "Nell'attesa c'è lo scheletro");
  assert.ok(view.ms >= 1900 && view.ms < 5000, `La riserva parte a due secondi: elenco a ${view.ms} ms`);
  assert.equal(lastOf(timeline).titles, titles.shown);
  assert.equal(lastOf(timeline).alert, "");
  const staleMs = view.ms;
  view = await open(session.context, "/");
  timeline = await timelineOf(view.page);
  assert.deepEqual(emptyClaims(timeline), [], "Home, cache vecchia e canale muto: mai «nessuna attività»");
  assert.ok(lastOf(timeline).titles.includes(titles.shown));
  await session.context.close();

  // Nessuna delle due strade risponde: avviso con «Riprova»; poi la rete torna.
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    for (const path of [catalog, "/"]) {
      session = await withPastInCache(viewport);
      let down = true;
      await session.context.route(url => isFirestore(url.href), route => down ? route.abort("connectionrefused") : route.fallback());
      view = await open(session.context, path, "alert");
      timeline = await timelineOf(view.page);
      assert.match(lastOf(timeline).alert, /Caricamento non riuscito/);
      assert.deepEqual(emptyClaims(timeline), [], `${path}: cache vecchia e rete assente, mai «nessuna attività»`);
      const retry = view.page.getByRole("button", { name: "Riprova" }).first();
      const box = await retry.boundingBox();
      assert.ok(box.height >= 40, `${path} a ${viewport.width} px: «Riprova» alto ${box.height} px`);
      down = false;
      // Sul catalogo si preme «Riprova»; in home basta che torni la rete.
      if (path === catalog) await retry.click();
      else await view.page.evaluate(() => window.dispatchEvent(new Event("online")));
      await view.page.waitForFunction(WAIT.list, null, { timeout: 15000 });
      await view.page.waitForTimeout(400);
      timeline = await timelineOf(view.page);
      assert.equal(lastOf(timeline).alert, "", `${path}: con la rete tornata l'avviso sparisce`);
      assert.ok(lastOf(timeline).titles.includes(titles.shown));
      assert.deepEqual(emptyClaims(timeline), []);
      await session.context.close();
    }
  }

  // Le righe che la cache ha restano a schermo, con l'avviso: qui l'attività passata.
  session = await withPastInCache();
  await session.context.route(url => isFirestore(url.href), route => route.abort("connectionrefused"));
  const pastPage = await session.context.newPage();
  await pastPage.goto(`${base.origin}${catalog}&time=past`, { waitUntil: "commit" });
  await pastPage.waitForFunction(() => document.querySelectorAll("ol.list li a.row").length > 0 && [...document.querySelectorAll("[role=alert]")].some(element => element.getClientRects().length > 0), null, { timeout: 20000 });
  timeline = await timelineOf(pastPage);
  assert.equal(lastOf(timeline).titles, titles.past, "La riga della cache resta a schermo");
  assert.match(lastOf(timeline).alert, /Il server non risponde/);
  assert.equal(await pastPage.getByRole("button", { name: "Riprova" }).count(), 1);
  await session.context.close();
  console.log(`PASS cache con la sola attività passata: elenco vero dall'SDK o dalla riserva (${staleMs} ms), «Riprova» se niente risponde`);
} finally {
  await browser.close();
  // Unique synthetic namespace only: never erase any shared QA collection.
  for (const stake of Object.values(stakes)) await db.recursiveDelete(db.doc(`stakes/${stake.id}`));
  await deleteApp(app);
}
