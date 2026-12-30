import test from "node:test";
import assert from "node:assert/strict";

import { expectedListSize, rememberListSize } from "../src/utils/listSizeMemory.ts";

// Lo scheletro di home e catalogo disegna tante righe quante ne aveva l'elenco
// l'ultima volta: all'arrivo dei dati la pagina sotto non salta
// (tasks/gugd-caricamento.md).
//
// Comando: node --test tests/listSizeMemory.test.mjs

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  const writes = [];
  return {
    writes,
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => {
      writes.push([key, value]);
      items.set(key, String(value));
    },
  };
}

const BOUNDS = { fallback: 2, max: 6 };

test("prima visita: il numero di base", () => {
  assert.equal(expectedListSize(memoryStorage(), "activities:roma-est:upcoming", BOUNDS), 2);
});

test("visita dopo: le righe dell'ultima lettura", () => {
  const storage = memoryStorage();
  rememberListSize(storage, "activities:roma-est:upcoming", 1);
  rememberListSize(storage, "activities:roma-est:past", 5);

  assert.equal(expectedListSize(storage, "activities:roma-est:upcoming", BOUNDS), 1);
  assert.equal(expectedListSize(storage, "activities:roma-est:past", BOUNDS), 5);
  assert.equal(expectedListSize(storage, "activities:milano:upcoming", BOUNDS), 2);
});

test("un elenco lungo non riempie la pagina di scheletri", () => {
  const storage = memoryStorage();
  rememberListSize(storage, "home:all", 40);

  assert.equal(expectedListSize(storage, "home:all", BOUNDS), 6);
  assert.equal(expectedListSize(storage, "home:all", { fallback: 2, max: 4 }), 4);
});

test("un elenco che era vuoto prende una riga, lo spazio del messaggio", () => {
  const storage = memoryStorage();
  rememberListSize(storage, "home:milano", 0);

  assert.equal(expectedListSize(storage, "home:milano", BOUNDS), 1);
});

test("senza chiave (filtri attivi) non si legge e non si scrive", () => {
  const storage = memoryStorage();
  rememberListSize(storage, null, 3);

  assert.deepEqual(storage.writes, []);
  assert.equal(expectedListSize(storage, null, BOUNDS), 2);
});

test("lo stesso numero non viene riscritto", () => {
  const storage = memoryStorage();
  rememberListSize(storage, "home:all", 3);
  rememberListSize(storage, "home:all", 3);
  rememberListSize(storage, "home:all", 4);

  assert.deepEqual(storage.writes, [
    ["gugd:list-size:home:all", "3"],
    ["gugd:list-size:home:all", "4"],
  ]);
});

test("un numero che non è un conteggio non si ricorda", () => {
  const storage = memoryStorage();
  for (const size of [-1, 1.5, Number.NaN, Infinity]) {
    rememberListSize(storage, "home:all", size);
  }

  assert.deepEqual(storage.writes, []);
});

test("un valore sporco in memoria vale come nessun ricordo", () => {
  for (const raw of ["", "tre", "-2", "1.5", "99999", "3 ", "null"]) {
    const storage = memoryStorage({ "gugd:list-size:home:all": raw });
    assert.equal(expectedListSize(storage, "home:all", BOUNDS), 2, JSON.stringify(raw));
  }
});

test("memoria assente o vietata: numero di base, nessun errore", () => {
  const broken = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };

  assert.equal(expectedListSize(null, "home:all", BOUNDS), 2);
  assert.equal(expectedListSize(broken, "home:all", BOUNDS), 2);
  assert.doesNotThrow(() => rememberListSize(null, "home:all", 3));
  assert.doesNotThrow(() => rememberListSize(broken, "home:all", 3));
});

test("un numero di base fuori misura resta fra uno e il massimo", () => {
  assert.equal(expectedListSize(null, "home:all", { fallback: 0, max: 4 }), 1);
  assert.equal(expectedListSize(null, "home:all", { fallback: 9, max: 4 }), 4);
});
