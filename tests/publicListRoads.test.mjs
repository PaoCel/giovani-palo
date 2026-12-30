import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import {
  FIRESTORE_MOCKS,
  Timestamp,
  activity,
  fakeFetch,
  resetWorld,
  snapshotOf,
  world,
} from "./support/publicListFakes.mjs";
import { deferred, settle } from "./support/manualClock.mjs";

// I servizi veri dell'elenco pubblico (eventsService, stakesService, publicRest)
// sopra un Firestore finto: le due strade (SDK e REST) devono dare lo stesso
// elenco, e un vuoto non confermato dal server non diventa «nessuna attività»
// né resta in memoria (tasks/gugd-caricamento.md).
//
// Comando: node --test tests/publicListRoads.test.mjs

register("./support/aliasLoader.mjs", import.meta.url);
register("./support/mockLoader.mjs", import.meta.url, { data: { mocks: FIRESTORE_MOCKS } });

const { eventsService } = await import("../src/services/firestore/eventsService.ts");
const { stakesService } = await import("../src/services/firestore/stakesService.ts");
const { resetPublicReadForTests } = await import("../src/utils/publicRead.ts");
const { invalidateCache } = await import("../src/utils/sessionCache.ts");

globalThis.fetch = fakeFetch;
console.warn = () => {};

const MILANO = "stakes/milano/activities";
const ROMA = "stakes/roma-est/activities";
const PUBLIC = [["isPublic", true], ["isVisible", true]];

function forget() {
  resetPublicReadForTests();
  invalidateCache("");
}

test.beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  resetWorld();
  forget();
});

async function tick(t, ms) {
  await settle();
  t.mock.timers.tick(ms);
  await settle();
}

function seedMilano() {
  world.docs[MILANO] = {
    zeta: activity("Prima in data", {
      startDate: "2099-01-01T10:00:00.000Z",
      maxParticipants: 40,
      overnight: false,
      allowGuestRegistration: false,
      registrationOpen: Timestamp.fromDate(new Date("2098-12-01T10:00:00.000Z")),
      lastSyncedAt: Timestamp.fromDate(new Date("2098-12-01T10:00:00.000Z")),
      location: null,
    }),
    alfa: activity("Seconda in data"),
    bozza: activity("Bozza", { status: "draft" }),
    senzaStato: activity("Senza stato", { status: "boh" }),
    nascosta: activity("Nascosta", { isVisible: false }),
    privata: activity("Privata", { isPublic: false }),
  };
}

test("SDK e REST: stessi filtri, stesso elenco, bozze escluse, stessi tipi", async (t) => {
  seedMilano();
  const fromSdk = await eventsService.readPublicEvents("milano");
  assert.equal(fromSdk.source, "primary");
  await tick(t, 10000);
  assert.equal(world.restQueries.length, 0, "risposta in tempo: nessuna lettura di riserva");

  forget();
  world.sdk[MILANO] = "silent";
  const pending = eventsService.readPublicEvents("milano");
  await tick(t, 1999);
  assert.equal(world.restQueries.length, 0);
  await tick(t, 1);
  const fromRest = await pending;

  assert.equal(fromRest.source, "fallback");
  assert.deepEqual(fromSdk.value.map((event) => event.title), ["Prima in data", "Seconda in data"]);
  assert.deepEqual(fromRest.value, fromSdk.value);
  assert.deepEqual(world.sdkQueries[0], { path: MILANO, filters: PUBLIC });
  assert.deepEqual(world.restQueries, [{ path: MILANO, filters: PUBLIC, credentials: "omit" }]);
});

test("pali: SDK e REST danno gli stessi pali attivi, in ordine di nome", async (t) => {
  world.docs.stakes = {
    "roma-est": { name: "Roma Est", isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" },
    milano: { name: "Milano", isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" },
    spento: { name: "Aosta", isActive: false },
  };
  const fromSdk = await stakesService.readActiveStakes();
  forget();
  world.sdk.stakes = "silent";
  const pending = stakesService.readActiveStakes();
  await tick(t, 2000);
  const fromRest = await pending;

  assert.deepEqual(fromSdk.value.map((stake) => stake.id), ["milano", "roma-est"]);
  assert.deepEqual(fromRest.value, fromSdk.value);
  assert.deepEqual(world.restQueries[0].filters, [["isActive", true]]);
  assert.deepEqual(world.sdkQueries[0].filters, [["isActive", true]]);
});

test("vuoto dalla cache e riserva giù: «non letto», e la volta dopo si rilegge", async () => {
  seedMilano();
  world.sdk[MILANO] = "empty-cache";
  world.rest[MILANO] = "down";
  assert.deepEqual(await eventsService.readPublicEvents("milano"), { status: "unread" });

  world.sdk[MILANO] = "server";
  const again = await eventsService.readPublicEvents("milano");
  assert.equal(again.source, "primary", "niente vuoto in memoria");
  assert.equal(again.value.length, 2);
});

test("canale muto e riserva muta: «non letto» a otto secondi, mai un elenco vuoto", async (t) => {
  world.sdk[MILANO] = "silent";
  world.rest[MILANO] = "silent";
  let outcome = null;
  eventsService.readPublicEvents("milano").then((value) => (outcome = value));
  await tick(t, 2000);
  await tick(t, 5999);
  assert.equal(outcome, null);
  await tick(t, 1);
  assert.deepEqual(outcome, { status: "unread" });
  assert.equal(world.signals[0].aborted, true);
});

test("palo davvero vuoto: lo dichiara il server, da una strada o dall'altra, e resta in memoria", async () => {
  const fromSdk = await eventsService.readPublicEvents("milano");
  assert.deepEqual([fromSdk.status, fromSdk.value], ["read", []]);
  assert.equal((await eventsService.readPublicEvents("milano")).source, "memory");

  forget();
  world.sdk[MILANO] = "empty-cache";
  const fromRest = await eventsService.readPublicEvents("milano");
  assert.deepEqual([fromRest.status, fromRest.source, fromRest.value], ["read", "fallback", []]);
});

test("le altre pagine (listPublicEvents): il vuoto dalla cache non resta, quello del server sì", async () => {
  world.sdk[MILANO] = "empty-cache";
  assert.deepEqual(await eventsService.listPublicEvents("milano"), []);
  await eventsService.listPublicEvents("milano");
  assert.equal(world.sdkQueries.length, 2);

  world.sdk[MILANO] = "server";
  await eventsService.listPublicEvents("milano");
  await eventsService.listPublicEvents("milano");
  assert.equal(world.sdkQueries.length, 3);
});

test("listActiveStakes: il palo di ripiego dalla cache vuota non resta in memoria", async () => {
  world.sdk.stakes = "empty-cache";
  assert.equal((await stakesService.listActiveStakes()).length, 1);
  await stakesService.listActiveStakes();
  assert.equal(world.sdkQueries.length, 2);
});

test("pali: cache vuota e riserva giù o senza pali valgono «non letto»", async () => {
  world.sdk.stakes = "empty-cache";
  world.rest.stakes = "down";
  assert.deepEqual(await stakesService.readActiveStakes(), { status: "unread" });
  world.rest.stakes = "server";
  assert.deepEqual(await stakesService.readActiveStakes(), { status: "unread" });
});

test("«Tutta Italia», un palo su più non risponde: gli altri, segnati parziali", async () => {
  seedMilano();
  world.sdk[ROMA] = "empty-cache";
  world.rest[ROMA] = "down";

  const result = await eventsService.readPublicEventsForStakes(["roma-est", "milano"]);
  assert.equal(result.status, "read");
  assert.equal(result.partial, true);
  assert.deepEqual(result.value.map((event) => event.stakeId), ["milano", "milano"]);

  // Per il palo storico un vuoto via REST non basta: qui ha un'attività vera.
  world.rest[ROMA] = "server";
  world.docs[ROMA] = { festa: activity("Festa di Roma") };
  const full = await eventsService.readPublicEventsForStakes(["roma-est", "milano"]);
  assert.deepEqual([full.status, full.partial], ["read", false]);
  assert.deepEqual(full.value.map((event) => event.stakeId).sort(), ["milano", "milano", "roma-est"]);
});

test("«Tutta Italia», niente da mostrare e un palo non letto: «non letto»", async () => {
  world.sdk[ROMA] = "empty-cache";
  world.rest[ROMA] = "down";

  assert.deepEqual(await eventsService.readPublicEventsForStakes(["roma-est", "milano"]), { status: "unread" });
});

test("palo storico: i dati vecchi negati non sono un errore, quelli non letti non sono un vuoto", async () => {
  world.sdk.events = () => {
    throw Object.assign(new Error("negato"), { code: "permission-denied" });
  };
  const denied = await eventsService.readPublicEvents("roma-est");
  assert.deepEqual([denied.status, denied.source, denied.value], ["read", "primary", []]);

  forget();
  world.sdk.events = () => snapshotOf([], true);
  world.rest[ROMA] = "down";
  assert.deepEqual(await eventsService.readPublicEvents("roma-est"), { status: "unread" });
});

test("palo storico: i dati precedenti al multi-palo passano senza bozze", async () => {
  world.docs.events = { vecchia: activity("Vecchia"), bozza: activity("Bozza", { status: "draft" }) };

  const result = await eventsService.readPublicEvents("roma-est");
  assert.deepEqual(result.value.map((event) => event.title), ["Vecchia"]);
});

// Il server dice che il palo storico non ha attività nuove e i dati precedenti
// al multi-palo escono dalla cache. La riserva non li può leggere: il suo vuoto
// non deve cancellarli.
function seedLegacyFromCache() {
  world.docs.events = { vecchia: activity("Vecchia") };
  world.sdk.events = "cache";
}

test("palo storico: dati vecchi dalla cache e zero documenti via REST non diventano «nessuna attività»", async (t) => {
  seedLegacyFromCache();

  const first = await eventsService.readPublicEvents("roma-est");
  assert.equal(first.status, "unconfirmed");
  assert.deepEqual(first.value.map((event) => event.title), ["Vecchia"]);
  const settled = await first.confirmation;
  await tick(t, 10000);

  assert.equal(world.restQueries.length, 1, "la riserva ha risposto, con zero documenti");
  assert.equal(settled.status, "unconfirmed");
  assert.deepEqual(settled.value.map((event) => event.title), ["Vecchia"]);

  const again = await eventsService.readPublicEvents("roma-est");
  assert.notEqual(again.source, "memory", "niente vuoto in memoria");
  assert.deepEqual(again.value.map((event) => event.title), ["Vecchia"]);

  // Per un altro palo il vuoto via REST è un vuoto letto.
  world.sdk[MILANO] = "empty-cache";
  const other = await eventsService.readPublicEvents("milano");
  assert.deepEqual([other.status, other.source, other.value], ["read", "fallback", []]);
});

test("palo storico: la riserva vuota arriva prima dei dati vecchi, che poi si vedono", async (t) => {
  world.docs.events = { vecchia: activity("Vecchia") };
  const late = deferred();
  world.sdk.events = () => late.promise;

  let outcome = null;
  eventsService.readPublicEvents("roma-est").then((value) => (outcome = value));
  await tick(t, 2000);
  assert.equal(world.restQueries.length, 1);
  assert.equal(outcome, null, "il vuoto della riserva non chiude la lettura");

  late.resolve(snapshotOf(Object.entries(world.docs.events), true));
  await settle();
  assert.equal(outcome.status, "unconfirmed");
  assert.deepEqual(outcome.value.map((event) => event.title), ["Vecchia"]);
});

// La cache del dispositivo con una parte sola dell'elenco: chi ha aperto il
// link di un'attività passata ha in cache solo quella. Non è «letto»: si vede
// subito, ma che cosa c'è in programma lo dice il server, da una delle due strade.

const PASSATA = activity("Viaggio di ieri", {
  status: "completed",
  startDate: "2020-05-01T08:00:00.000Z",
  endDate: "2020-05-03T18:00:00.000Z",
});

function seedStaleCache() {
  world.docs[MILANO] = { passata: PASSATA, gala: activity("Gran Galà") };
  world.cache[MILANO] = { passata: PASSATA };
}

const titlesOf = (outcome) => outcome.value.map((event) => event.title);

test("in cache solo un'attività passata, canale dell'SDK muto: la riserva parte a due secondi e porta l'elenco vero", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";

  const first = await eventsService.readPublicEvents("milano");
  assert.equal(first.status, "unconfirmed");
  assert.deepEqual(titlesOf(first), ["Viaggio di ieri"]);

  await tick(t, 1999);
  assert.equal(world.restQueries.length, 0);
  await tick(t, 1);
  const settled = await first.confirmation;

  assert.deepEqual([settled.status, settled.source], ["read", "fallback"]);
  assert.deepEqual(titlesOf(settled), ["Viaggio di ieri", "Gran Galà"]);
  assert.deepEqual(world.restQueries, [{ path: MILANO, filters: PUBLIC, credentials: "omit" }]);
  assert.equal((await eventsService.readPublicEvents("milano")).source, "memory");
});

test("in cache solo un'attività passata, canale muto e riserva giù: mai «letto», niente in memoria", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";
  world.rest[MILANO] = "down";

  const first = await eventsService.readPublicEvents("milano");
  let settled = null;
  first.confirmation.then((value) => (settled = value));
  await tick(t, 2000);
  await tick(t, 5999);
  assert.equal(settled, null, "il server può ancora rispondere");
  await tick(t, 1);

  assert.equal(settled.status, "unconfirmed");
  assert.equal(settled.confirmation, undefined);
  assert.deepEqual(titlesOf(settled), ["Viaggio di ieri"]);

  const queries = world.sdkQueries.length;
  const again = await eventsService.readPublicEvents("milano");
  assert.equal(again.status, "unconfirmed", "la lettura dopo riparte, non trova un «letto» in memoria");
  assert.ok(world.sdkQueries.length > queries);
});

test("in cache solo un'attività passata e il server risponde all'SDK: elenco vero, nessuna lettura di riserva", async (t) => {
  seedStaleCache();

  const first = await eventsService.readPublicEvents("milano");
  assert.equal(first.status, "unconfirmed");
  const settled = await first.confirmation;

  assert.deepEqual([settled.status, settled.source], ["read", "primary"]);
  assert.deepEqual(titlesOf(settled), ["Viaggio di ieri", "Gran Galà"]);
  assert.deepEqual(world.sdkQueries.at(-1), { path: MILANO, filters: PUBLIC, source: "server" });
  await tick(t, 10000);
  assert.equal(world.restQueries.length, 0);
});

test("in cache un'attività che il server non ha più: vale il server, l'elenco è vuoto davvero", async () => {
  world.cache[MILANO] = { passata: PASSATA };

  const first = await eventsService.readPublicEvents("milano");
  const settled = await first.confirmation;
  assert.deepEqual([settled.status, settled.value], ["read", []]);
});

test("elenco per home e catalogo: provvisorio dalla cache, poi completo oppure incompleto, mai «letto» per finta", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";
  const withFallback = await eventsService.readPublicEventsForStakes(["milano"]);
  assert.equal(withFallback.status, "read");
  assert.deepEqual(titlesOf(withFallback), ["Viaggio di ieri"]);
  assert.ok(withFallback.pending instanceof Promise);
  await tick(t, 2000);
  const complete = await withFallback.pending;
  assert.deepEqual([complete.partial, complete.pending], [false, undefined]);
  assert.deepEqual(titlesOf(complete), ["Viaggio di ieri", "Gran Galà"]);

  forget();
  world.rest[MILANO] = "down";
  const withoutFallback = await eventsService.readPublicEventsForStakes(["milano"]);
  await tick(t, 2000);
  await tick(t, 6000);
  const incomplete = await withoutFallback.pending;
  assert.deepEqual([incomplete.status, incomplete.partial, incomplete.pending], ["read", true, undefined]);
  assert.deepEqual(titlesOf(incomplete), ["Viaggio di ieri"]);
});

test("«Tutta Italia»: un palo solo dalla cache e senza server lascia l'elenco incompleto, con le righe degli altri", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";
  world.rest[MILANO] = "down";
  world.docs[ROMA] = { festa: activity("Festa di Roma") };

  const first = await eventsService.readPublicEventsForStakes(["roma-est", "milano"]);
  assert.deepEqual(titlesOf(first), ["Viaggio di ieri", "Festa di Roma"]);
  await tick(t, 2000);
  await tick(t, 6000);
  const settled = await first.pending;

  assert.equal(settled.partial, true);
  assert.deepEqual(titlesOf(settled), ["Viaggio di ieri", "Festa di Roma"]);
});

test("un elenco lasciato in memoria da un'altra pagina con i dati della cache non vale come letto", async () => {
  world.docs[MILANO] = { passata: PASSATA, gala: activity("Gran Galà") };
  // listPublicEvents (dettaglio, area personale) risponde dalla cache e lo conserva.
  world.sdk[MILANO] = () => snapshotOf([["passata", PASSATA]], true);
  assert.equal((await eventsService.listPublicEvents("milano")).length, 1);

  const outcome = await eventsService.readPublicEvents("milano");
  assert.equal(outcome.status, "unconfirmed");
  const settled = await outcome.confirmation;
  assert.deepEqual([settled.status, settled.source], ["read", "fallback"]);
  assert.deepEqual(titlesOf(settled), ["Viaggio di ieri", "Gran Galà"]);
});

test("un elenco lasciato in memoria da un'altra pagina con i dati del server vale: nessuna lettura in più", async () => {
  seedMilano();
  await eventsService.listPublicEvents("milano");
  const queries = world.sdkQueries.length;

  const outcome = await eventsService.readPublicEvents("milano");
  assert.deepEqual([outcome.status, outcome.source], ["read", "memory"]);
  assert.equal(world.sdkQueries.length, queries);
});

test("pali: in cache uno solo, il server ne ha due; arrivano dall'SDK, oppure dalla riserva se il canale è muto", async (t) => {
  const stake = (name) => ({ name, isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" });
  world.docs.stakes = { "roma-est": stake("Roma Est"), milano: stake("Milano") };
  world.cache.stakes = { "roma-est": stake("Roma Est") };

  const fromSdk = await stakesService.readActiveStakes();
  assert.equal(fromSdk.status, "unconfirmed");
  assert.deepEqual(fromSdk.value.map((item) => item.id), ["roma-est"]);
  const sdkSettled = await fromSdk.confirmation;
  assert.deepEqual([sdkSettled.status, sdkSettled.source], ["read", "primary"]);
  assert.deepEqual(sdkSettled.value.map((item) => item.id), ["milano", "roma-est"]);
  assert.equal(world.restQueries.length, 0);

  forget();
  world.sdk.stakes = "silent";
  const fromCache = await stakesService.readActiveStakes();
  await tick(t, 2000);
  const restSettled = await fromCache.confirmation;
  assert.deepEqual([restSettled.status, restSettled.source], ["read", "fallback"]);
  assert.deepEqual(restSettled.value, sdkSettled.value);
});

