import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import { FIRESTORE_MOCKS, activity, fakeFetch, resetWorld, snapshotOf, world } from "./support/publicListFakes.mjs";
import { context, mount } from "./support/miniReact.mjs";
import { route } from "./support/fakeRouter.mjs";
import { deferred, settle } from "./support/manualClock.mjs";

// Gli hook veri dell'elenco (usePublishedActivities, useGuardedList) e il
// provider del palo, sopra i servizi veri e un Firestore finto. Si controllano
// tutti i disegni, non solo l'ultimo: un solo disegno «non in caricamento, non
// non-letto, elenco vuoto» è il lampo di «nessuna attività»
// (tasks/gugd-caricamento.md).
//
// Comando: node --test tests/publicListHooks.test.mjs

const miniReact = new URL("./support/miniReact.mjs", import.meta.url).href;
const HOOKS = ["/hooks/useGuardedList.ts", "/hooks/usePublishedActivities.ts", "/publicSite/PublicStakeProvider.tsx"];

register("./support/aliasLoader.mjs", import.meta.url);
register("./support/mockLoader.mjs", import.meta.url, {
  data: {
    mocks: [
      ...FIRESTORE_MOCKS,
      { specifier: "react", to: miniReact, from: HOOKS },
      { specifier: "react-router-dom", to: new URL("./support/fakeRouter.mjs", import.meta.url).href, from: HOOKS },
    ],
  },
});

const { usePublishedActivities } = await import("../src/hooks/usePublishedActivities.ts");
const { PublicStakeProvider } = await import("../src/components/publicSite/PublicStakeProvider.tsx");
const { resetPublicReadForTests } = await import("../src/utils/publicRead.ts");
const { invalidateCache } = await import("../src/utils/sessionCache.ts");

globalThis.fetch = fakeFetch;
console.warn = () => {};

const stored = new Map();
globalThis.window = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: (key) => stored.delete(key),
  },
});
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });

const MILANO = "stakes/milano/activities";
const TORINO = "stakes/torino/activities";
const mounted = [];

test.beforeEach((t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  resetWorld();
  resetPublicReadForTests();
  invalidateCache("");
  stored.clear();
  Object.assign(route, { pathname: "/", search: "" });
});

test.afterEach(() => {
  for (const host of mounted.splice(0)) for (const slot of host.slots) slot.cleanup?.();
});

async function tick(t, ms = 0) {
  for (let i = 0; i < 4; i += 1) await settle();
  t.mock.timers.tick(ms);
  for (let i = 0; i < 4; i += 1) await settle();
}

const stakeState = (extra = {}) => ({
  stakes: [{ id: "milano" }, { id: "torino" }],
  ready: true,
  stakesUnread: false,
  retryStakes: () => {},
  ...extra,
});

function open(stakeId = "milano", stakes = stakeState()) {
  context.value = stakes;
  const props = { stakeId };
  const host = mount(() => usePublishedActivities(props.stakeId));
  host.change = (next, nextStakes) => {
    props.stakeId = next;
    if (nextStakes) context.value = nextStakes;
    host.rerender();
  };
  mounted.push(host);
  return host;
}

const falseEmpty = (renders) => renders.filter((r) => !r.loading && !r.unread && !r.partial && r.events.length === 0);
const titles = (host) => host.result.events.map((event) => event.title);

test("pali pronti dopo: dal primo disegno all'elenco, mai un vuoto pronto", async (t) => {
  world.docs[MILANO] = { a: activity("Festa") };
  const host = open("milano", stakeState({ ready: false, stakes: [] }));
  host.change("milano", stakeState());
  await tick(t);

  assert.equal(host.renders[0].loading, true);
  assert.deepEqual(falseEmpty(host.renders), []);
  assert.deepEqual(titles(host), ["Festa"]);
});

test("errore di entrambe le strade: non letto, mai vuoto; «Riprova» torna allo scheletro e legge", async (t) => {
  world.docs[MILANO] = { a: activity("Festa") };
  world.sdk[MILANO] = "empty-cache";
  world.rest[MILANO] = "down";
  const host = open();
  await tick(t);
  assert.equal(host.result.unread, true);
  assert.equal(host.result.loading, false);

  world.sdk[MILANO] = "server";
  const before = host.renders.length;
  host.result.retry();
  assert.equal(host.renders[before].loading, true);
  await tick(t);

  assert.deepEqual(titles(host), ["Festa"]);
  assert.deepEqual(falseEmpty(host.renders), []);
});

test("la rete torna (evento online): si riprova da soli", async (t) => {
  world.docs[MILANO] = { a: activity("Festa") };
  world.sdk[MILANO] = "empty-cache";
  world.rest[MILANO] = "down";
  const host = open();
  await tick(t);

  world.sdk[MILANO] = "server";
  window.dispatchEvent(new Event("online"));
  await tick(t);
  assert.deepEqual(titles(host), ["Festa"]);
});

test("cambio di palo durante la lettura: subito scheletro, mai l'elenco del palo di prima", async (t) => {
  const slow = deferred();
  world.sdk[MILANO] = () => slow.promise;
  world.docs[TORINO] = { b: activity("Gita di Torino") };
  const torino = deferred();
  world.sdk[TORINO] = () => torino.promise;
  const host = open("milano");

  const before = host.renders.length;
  host.change("torino");
  assert.equal(host.renders[before].loading, true);
  assert.deepEqual(host.renders[before].events, []);

  slow.resolve(snapshotOf([["a", activity("Festa di Milano")]]));
  await tick(t);
  assert.equal(host.result.loading, true);
  assert.deepEqual(host.result.events, []);

  torino.resolve(snapshotOf(Object.entries(world.docs[TORINO])));
  await tick(t);
  assert.deepEqual(titles(host), ["Gita di Torino"]);
  assert.deepEqual(falseEmpty(host.renders), []);
});

test("cambio di palo con l'elenco a schermo: il primo disegno è già scheletro", async (t) => {
  world.docs[MILANO] = { a: activity("Festa di Milano") };
  world.sdk[TORINO] = "silent";
  const host = open("milano");
  await tick(t);

  const before = host.renders.length;
  host.change("torino");
  for (const render of host.renders.slice(before)) {
    assert.equal(render.loading, true);
    assert.deepEqual(render.events, []);
  }
});

test("SDK in ritardo con dati nuovi dopo la riserva: aggiornamento senza scheletro", async (t) => {
  const late = deferred();
  world.sdk[MILANO] = () => late.promise;
  world.docs[MILANO] = { a: activity("Festa") };
  const host = open();
  await tick(t, 2000);
  assert.deepEqual(titles(host), ["Festa"]);

  const before = host.renders.length;
  late.resolve(snapshotOf([["a", activity("Festa")], ["b", activity("Campeggio")]]));
  await tick(t);

  assert.deepEqual(titles(host).sort(), ["Campeggio", "Festa"]);
  assert.ok(host.renders.slice(before).every((render) => !render.loading));
});

test("pali non letti: non letto, non in caricamento, e «Riprova» rilegge i pali", () => {
  let retries = 0;
  const host = open("milano", stakeState({ ready: false, stakes: [], stakesUnread: true, retryStakes: () => (retries += 1) }));

  assert.equal(host.result.unread, true);
  assert.equal(host.result.loading, false);
  host.result.retry();
  assert.equal(retries, 1);
  assert.equal(world.sdkQueries.length, 0);
});

test("provider: con i pali non letti non è «ready» e il palo salvato resta", async (t) => {
  stored.set("agenda-viaggio-tempio.public-stake", "milano");
  world.sdk.stakes = "empty-cache";
  world.rest.stakes = "down";
  context.value = null;
  const host = mount(() => PublicStakeProvider({ children: null }));
  mounted.push(host);
  await tick(t);

  const values = host.renders.map((element) => element.props.value);
  assert.ok(values.every((value) => value.ready === false));
  assert.equal(values.at(-1).stakesUnread, true);
  assert.equal(values.at(-1).stakeId, "milano");
  assert.equal(stored.get("agenda-viaggio-tempio.public-stake"), "milano");
});

// La cache del dispositivo con una parte sola dell'elenco (l'attività passata
// aperta dal suo link). Home e catalogo mostrano le attività in programma:
// finché il server non ha risposto, un elenco senza attività in programma è
// ancora attesa oppure «non letto», mai «nessuna attività».

const PASSATA = activity("Viaggio di ieri", {
  status: "completed",
  startDate: "2020-05-01T08:00:00.000Z",
  endDate: "2020-05-03T18:00:00.000Z",
});
const upcoming = (render) => render.events.filter((event) => event.startDate > "2026-12-30");
// Il disegno in cui la pagina direbbe «nessuna attività in programma».
const saysNothingPlanned = (renders) =>
  renders.filter((r) => !r.loading && !r.unread && !r.partial && !r.provisional && upcoming(r).length === 0);

function seedStaleCache() {
  world.docs[MILANO] = { passata: PASSATA, festa: activity("Festa") };
  world.cache[MILANO] = { passata: PASSATA };
}

test("in cache solo un'attività passata, il server risponde: provvisorio e poi l'elenco vero, mai «nessuna attività»", async (t) => {
  seedStaleCache();
  const late = deferred();
  world.sdk[MILANO] = () => late.promise;
  const host = open();
  await tick(t);

  assert.equal(host.result.provisional, true);
  assert.deepEqual(titles(host), ["Viaggio di ieri"]);

  late.resolve(snapshotOf(Object.entries(world.docs[MILANO])));
  await tick(t);
  assert.equal(host.result.provisional, false);
  assert.deepEqual(titles(host), ["Viaggio di ieri", "Festa"]);
  assert.deepEqual(saysNothingPlanned(host.renders), []);
  assert.equal(world.restQueries.length, 0);
});

test("in cache solo un'attività passata, canale dell'SDK muto: la riserva porta l'elenco vero a due secondi", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";
  const host = open();
  await tick(t, 1999);
  assert.equal(host.result.provisional, true, "si aspetta ancora il server");
  assert.equal(world.restQueries.length, 0);

  await tick(t, 1);
  assert.deepEqual(titles(host), ["Viaggio di ieri", "Festa"]);
  assert.equal(host.result.provisional, false);
  assert.equal(host.result.partial, false);
  assert.deepEqual(saysNothingPlanned(host.renders), []);
});

test("in cache solo un'attività passata, canale muto e riserva giù: incompleto con «Riprova», mai «nessuna attività»", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "silent";
  world.rest[MILANO] = "down";
  const host = open();
  await tick(t, 2000);
  await tick(t, 5999);
  assert.equal(host.result.provisional, true);

  await tick(t, 1);
  assert.equal(host.result.provisional, false);
  assert.equal(host.result.partial, true);
  assert.equal(host.result.unread, false);
  assert.deepEqual(titles(host), ["Viaggio di ieri"], "le righe della cache restano");
  assert.deepEqual(saysNothingPlanned(host.renders), []);

  // «Riprova» con la rete tornata: scheletro, cache, poi l'elenco vero.
  world.sdk[MILANO] = "server";
  world.rest[MILANO] = "server";
  host.result.retry();
  await tick(t);
  assert.deepEqual(titles(host), ["Viaggio di ieri", "Festa"]);
  assert.equal(host.result.partial, false);
  assert.deepEqual(saysNothingPlanned(host.renders), []);
});

test("elenco rimasto incompleto e la rete torna (evento online): si rilegge da soli, senza scheletro", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "down";
  world.rest[MILANO] = "down";
  const host = open();
  await tick(t);
  assert.equal(host.result.partial, true);
  assert.deepEqual(titles(host), ["Viaggio di ieri"]);

  world.sdk[MILANO] = "server";
  world.rest[MILANO] = "server";
  const before = host.renders.length;
  window.dispatchEvent(new Event("online"));
  await tick(t);

  assert.deepEqual(titles(host), ["Viaggio di ieri", "Festa"]);
  assert.equal(host.result.partial, false);
  assert.ok(host.renders.slice(before).every((render) => !render.loading));
  assert.deepEqual(saysNothingPlanned(host.renders), []);
});

test("scheda di nuovo in primo piano con l'elenco incompleto: si rilegge; con l'elenco confermato no", async (t) => {
  seedStaleCache();
  world.sdk[MILANO] = "down";
  world.rest[MILANO] = "down";
  const host = open();
  await tick(t);

  world.sdk[MILANO] = "server";
  document.dispatchEvent(new Event("visibilitychange"));
  await tick(t);
  assert.deepEqual(titles(host), ["Viaggio di ieri", "Festa"]);

  const queries = world.sdkQueries.length;
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("online"));
  await tick(t);
  assert.equal(world.sdkQueries.length, queries);
});

test("«Tutta Italia» con i pali ancora dalla cache: un elenco senza attività è attesa, non «nessuna attività»", async (t) => {
  const host = open("", stakeState({ stakes: [{ id: "milano" }], stakesProvisional: true }));
  await tick(t);
  assert.equal(host.result.provisional, true);
  assert.deepEqual(saysNothingPlanned(host.renders), []);

  // Il server conferma i pali: adesso il vuoto è vero.
  host.change("", stakeState({ stakes: [{ id: "milano" }] }));
  await tick(t);
  assert.equal(saysNothingPlanned([host.result]).length, 1);
});

test("«Tutta Italia» con i pali rimasti senza conferma: incompleto, e «Riprova» rilegge i pali", async (t) => {
  let retries = 0;
  const host = open("", stakeState({ stakes: [{ id: "milano" }], stakesPartial: true, retryStakes: () => (retries += 1) }));
  await tick(t);

  assert.equal(host.result.partial, true);
  assert.deepEqual(saysNothingPlanned(host.renders), []);
  host.result.retry();
  assert.equal(retries, 1);

  // Con un palo scelto l'elenco dei pali non c'entra.
  const single = open("milano", stakeState({ stakesPartial: true, stakesProvisional: true }));
  await tick(t);
  assert.deepEqual([single.result.partial, single.result.provisional], [false, false]);
});

test("provider: i pali della cache fanno partire subito, poi arrivano quelli del server", async (t) => {
  const stake = (name) => ({ name, isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" });
  world.docs.stakes = { milano: stake("Milano"), torino: stake("Torino") };
  world.cache.stakes = { milano: stake("Milano") };
  const late = deferred();
  world.sdk.stakes = () => late.promise;
  context.value = null;
  const host = mount(() => PublicStakeProvider({ children: null }));
  mounted.push(host);
  await tick(t);

  const value = () => host.result.props.value;
  assert.deepEqual([value().ready, value().stakesProvisional, value().stakesPartial], [true, true, false]);
  assert.deepEqual(value().stakes.map((item) => item.id), ["milano"]);

  late.resolve(snapshotOf(Object.entries(world.docs.stakes)));
  await tick(t);
  assert.deepEqual([value().ready, value().stakesProvisional, value().stakesPartial], [true, false, false]);
  assert.deepEqual(value().stakes.map((item) => item.id), ["milano", "torino"]);
});

test("provider: i pali della cache senza risposta del server restano, segnati non confermati", async (t) => {
  const stake = (name) => ({ name, isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" });
  world.cache.stakes = { milano: stake("Milano") };
  world.sdk.stakes = "down";
  world.rest.stakes = "down";
  context.value = null;
  const host = mount(() => PublicStakeProvider({ children: null }));
  mounted.push(host);
  await tick(t);

  const value = host.result.props.value;
  assert.deepEqual([value.ready, value.stakesUnread, value.stakesProvisional, value.stakesPartial], [true, false, false, true]);
  assert.deepEqual(value.stakes.map((item) => item.id), ["milano"]);
});


// Il palo scelto manca dall'elenco dei pali della cache: finché il server non ha
// detto la sua, la scelta resta, a schermo e sul dispositivo.

const STAKE_KEY = "agenda-viaggio-tempio.public-stake";
const stakeDoc = (name) => ({ name, isActive: true, updatedAt: "2026-10-01T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z" });

// Provider vero con un palo già salvato. `writes` registra ogni scrittura su
// localStorage, anche quelle poi disfatte.
function openProvider(t, savedStakeId) {
  stored.set(STAKE_KEY, savedStakeId);
  const writes = [];
  const { setItem, removeItem } = window.localStorage;
  window.localStorage.setItem = (key, value) => (writes.push(["set", key, value]), setItem(key, value));
  window.localStorage.removeItem = (key) => (writes.push(["remove", key]), removeItem(key));
  t.after(() => Object.assign(window.localStorage, { setItem, removeItem }));

  context.value = null;
  const host = mount(() => PublicStakeProvider({ children: null }));
  mounted.push(host);
  return { host, writes, values: () => host.renders.map((element) => element.props.value) };
}

// «torino» salvato e la sola «milano» nella cache dei pali.
function openProviderWithStoredTorino(t) {
  world.cache.stakes = { milano: stakeDoc("Milano") };
  return openProvider(t, "torino");
}

test("provider: palo salvato assente dalla cache dei pali, server lento: la scelta resta a ogni disegno", async (t) => {
  world.docs.stakes = { milano: stakeDoc("Milano"), torino: stakeDoc("Torino") };
  const late = deferred();
  world.sdk.stakes = () => late.promise;
  const { writes, values } = openProviderWithStoredTorino(t);
  await tick(t);

  assert.deepEqual([values().at(-1).ready, values().at(-1).stakesProvisional], [true, true]);
  assert.deepEqual(values().at(-1).stakes.map((item) => item.id), ["milano"]);

  late.resolve(snapshotOf(Object.entries(world.docs.stakes)));
  await tick(t);

  assert.deepEqual([values().at(-1).stakesProvisional, values().at(-1).stakesPartial], [false, false]);
  assert.equal(values().at(-1).stakeName, "Torino");
  assert.deepEqual([...new Set(values().map((value) => value.stakeId))], ["torino"]);
  assert.deepEqual(writes, []);
  assert.equal(stored.get(STAKE_KEY), "torino");
});

test("provider: palo salvato assente dalla cache dei pali, server e riserva giù: la scelta resta", async (t) => {
  world.sdk.stakes = "down";
  world.rest.stakes = "down";
  const { writes, values } = openProviderWithStoredTorino(t);
  await tick(t);

  assert.deepEqual([values().at(-1).ready, values().at(-1).stakesPartial], [true, true]);
  assert.deepEqual([...new Set(values().map((value) => value.stakeId))], ["torino"]);
  assert.deepEqual(writes, []);
  assert.equal(stored.get(STAKE_KEY), "torino");
});

test("provider: la scelta si scarta solo quando il server risponde con un elenco senza quel palo", async (t) => {
  world.docs.stakes = { milano: stakeDoc("Milano") };
  const late = deferred();
  world.sdk.stakes = () => late.promise;
  const { writes, values } = openProviderWithStoredTorino(t);
  await tick(t);

  assert.deepEqual([...new Set(values().map((value) => value.stakeId))], ["torino"]);
  assert.deepEqual(writes, []);

  late.resolve(snapshotOf(Object.entries(world.docs.stakes)));
  await tick(t);

  assert.equal(values().at(-1).stakeId, "");
  assert.equal(stored.has(STAKE_KEY), false);
  assert.deepEqual(writes, [["remove", STAKE_KEY]]);
});

test("palo scelto che manca dai pali della cache: provvisorio finché il server non conferma i pali", async (t) => {
  const host = open("torino", stakeState({ stakes: [{ id: "milano" }], stakesProvisional: true }));
  await tick(t);
  assert.equal(host.result.provisional, true);
  assert.deepEqual(saysNothingPlanned(host.renders), []);

  host.change("torino", stakeState());
  await tick(t);
  assert.equal(host.result.provisional, false);
  assert.equal(saysNothingPlanned([host.result]).length, 1);
});

test("palo scelto che manca dai pali rimasti senza conferma: incompleto, e «Riprova» rilegge i pali", async (t) => {
  let retries = 0;
  const retryStakes = () => (retries += 1);
  const host = open("torino", stakeState({ stakes: [{ id: "milano" }], stakesPartial: true, retryStakes }));
  await tick(t);
  assert.equal(host.result.partial, true);
  assert.deepEqual(saysNothingPlanned(host.renders), []);

  const queries = world.sdkQueries.length;
  host.result.retry();
  await tick(t);
  assert.equal(retries, 1);
  assert.equal(world.sdkQueries.length, queries);

  // Palo fra quelli noti: «Riprova» non ha niente da chiedere ai pali.
  const single = open("milano", stakeState({ stakesPartial: true, retryStakes }));
  await tick(t);
  single.result.retry();
  assert.equal(retries, 1);
});

// Il palo scritto nell'indirizzo di /activities si ricorda solo quando si sa che
// esiste: un link sbagliato non deve sostituire il palo salvato.

function openLink(stakeId) {
  Object.assign(route, { pathname: "/activities", search: `?stake=${stakeId}` });
}

// Il server dei pali risponde quando lo decide la prova.
function slowStakes() {
  const late = deferred();
  world.sdk.stakes = () => late.promise;
  return () => late.resolve(snapshotOf(Object.entries(world.docs.stakes)));
}

for (const [quando, cache, provisional] of [
  ["pali non ancora arrivati", undefined, false],
  ["pali dalla cache ancora provvisori", { milano: stakeDoc("Milano") }, true],
]) {
  test(`link a un palo inesistente, ${quando}: il palo salvato non viene mai sostituito`, async (t) => {
    openLink("xyz");
    world.docs.stakes = { milano: stakeDoc("Milano"), torino: stakeDoc("Torino") };
    if (cache) world.cache.stakes = cache;
    const answer = slowStakes();
    const { writes, values } = openProvider(t, "milano");
    await tick(t);

    assert.deepEqual([values().at(-1).ready, values().at(-1).stakesProvisional], [provisional, provisional]);
    assert.deepEqual(writes, []);

    answer();
    await tick(t);
    assert.equal(values().at(-1).stakeId, "milano");
    assert.deepEqual(writes, []);
    assert.equal(stored.get(STAKE_KEY), "milano");
  });
}

for (const [quando, cache, expected] of [
  ["pali dalla cache senza conferma", { milano: stakeDoc("Milano") }, { stakesPartial: true, stakesUnread: false }],
  ["pali non letti", undefined, { stakesPartial: false, stakesUnread: true }],
]) {
  test(`link a un palo inesistente, server e riserva giù, ${quando}: il palo salvato resta`, async (t) => {
    openLink("xyz");
    if (cache) world.cache.stakes = cache;
    world.sdk.stakes = cache ? "down" : "empty-cache";
    world.rest.stakes = "down";
    const { writes, values } = openProvider(t, "milano");
    await tick(t);

    const { stakesPartial, stakesUnread } = values().at(-1);
    assert.deepEqual({ stakesPartial, stakesUnread }, expected);
    assert.deepEqual(writes, []);
    assert.equal(stored.get(STAKE_KEY), "milano");
  });
}

for (const [quando, cache] of [
  ["pali non ancora arrivati", undefined],
  ["palo assente dalla cache", { milano: stakeDoc("Milano") }],
]) {
  test(`link a un palo che esiste, ${quando}: alla conferma del server diventa il palo salvato`, async (t) => {
    openLink("torino");
    world.docs.stakes = { milano: stakeDoc("Milano"), torino: stakeDoc("Torino") };
    if (cache) world.cache.stakes = cache;
    const answer = slowStakes();
    const { writes, values } = openProvider(t, "milano");
    await tick(t);
    assert.deepEqual(writes, []);

    answer();
    await tick(t);
    assert.equal(values().at(-1).stakeId, "torino");
    assert.equal(stored.get(STAKE_KEY), "torino");
    assert.deepEqual(writes, [["set", STAKE_KEY, "torino"]]);
  });
}

test("link a un palo che è già fra quelli della cache: si ricorda subito, senza aspettare il server", async (t) => {
  openLink("torino");
  world.docs.stakes = { milano: stakeDoc("Milano"), torino: stakeDoc("Torino") };
  world.cache.stakes = world.docs.stakes;
  slowStakes();
  const { writes, values } = openProvider(t, "milano");
  await tick(t);

  assert.equal(values().at(-1).stakesProvisional, true);
  assert.equal(stored.get(STAKE_KEY), "torino");
  assert.deepEqual(writes, [["set", STAKE_KEY, "torino"]]);
});
