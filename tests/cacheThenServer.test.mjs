import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import { reads, resetReads } from "./support/cacheReadsFake.mjs";

// La getDocsCacheThenServer vera (services/firestore/cacheFirst.ts) sopra un
// `firebase/firestore` finto. Le altre prove dell'elenco pubblico sostituiscono
// tutto il modulo, quindi questa è l'unica che la esegue.
//
// Comando: node --test tests/cacheThenServer.test.mjs

register("./support/aliasLoader.mjs", import.meta.url);
register("./support/mockLoader.mjs", import.meta.url, {
  data: {
    mocks: [{ specifier: "firebase/firestore", to: new URL("./support/cacheReadsFake.mjs", import.meta.url).href }],
  },
});

const { getDocsCacheThenServer } = await import("../src/services/firestore/cacheFirst.ts");

const QUERY = { path: "stakes/milano/activities" };
const FULL = { empty: false, docs: [{ id: "a", data: () => ({}) }] };
const EMPTY = { empty: true, docs: [] };
const FROM_GET_DOCS = { empty: false, docs: [{ id: "b", data: () => ({}) }] };

function setOnline(t, onLine) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "navigator", previous);
    else delete globalThis.navigator;
  });
}

const names = () => reads.calls.map(([name]) => name);

test("cache piena e in linea: subito la cache, e `server` è la lettura dal server della stessa query", async (t) => {
  setOnline(t, true);
  // Il server non risponde mai: lo snapshot della cache non lo aspetta.
  const fromServer = new Promise(() => {});
  resetReads({ getDocsFromCache: async () => FULL, getDocsFromServer: () => fromServer });

  const result = await getDocsCacheThenServer(QUERY);

  assert.equal(result.snapshot, FULL);
  assert.equal(result.server, fromServer);
  assert.deepEqual(names(), ["getDocsFromCache", "getDocsFromServer"]);
  assert.ok(reads.calls.every(([, target]) => target === QUERY));
});

test("cache vuota: lettura normale, niente `server`", async (t) => {
  setOnline(t, true);
  resetReads({ getDocsFromCache: async () => EMPTY, getDocs: async () => FROM_GET_DOCS });

  const result = await getDocsCacheThenServer(QUERY);

  assert.equal(result.snapshot, FROM_GET_DOCS);
  assert.equal(result.server, null);
  assert.deepEqual(names(), ["getDocsFromCache", "getDocs"]);
  assert.equal(reads.calls[1][1], QUERY);
});

test("cache che lancia: lettura normale, niente `server`", async (t) => {
  setOnline(t, true);
  resetReads({
    getDocsFromCache: async () => {
      throw new Error("IndexedDB non disponibile");
    },
    getDocs: async () => FROM_GET_DOCS,
  });

  const result = await getDocsCacheThenServer(QUERY);

  assert.equal(result.snapshot, FROM_GET_DOCS);
  assert.equal(result.server, null);
  assert.deepEqual(names(), ["getDocsFromCache", "getDocs"]);
});

test("cache piena e dispositivo offline: la cache, niente `server` e nessuna chiamata al server", async (t) => {
  setOnline(t, false);
  resetReads({ getDocsFromCache: async () => FULL });

  const result = await getDocsCacheThenServer(QUERY);

  assert.equal(result.snapshot, FULL);
  assert.equal(result.server, null);
  assert.deepEqual(names(), ["getDocsFromCache"]);
});
