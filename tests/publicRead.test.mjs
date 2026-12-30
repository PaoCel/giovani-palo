import test from "node:test";
import assert from "node:assert/strict";

import {
  PUBLIC_READ_DEADLINE_MS,
  PUBLIC_READ_FALLBACK_AFTER_MS,
  PUBLIC_READ_STALL_MEMORY_MS,
  onPublicReadLate,
  publicRead,
  resetPublicReadForTests,
} from "../src/utils/publicRead.ts";
import {
  cachedFetch,
  cachedFetchConfirmed,
  invalidateCache,
  readFreshSessionCache,
  readSessionCache,
  writeSessionCache,
} from "../src/utils/sessionCache.ts";
import { createManualClock, deferred, settle } from "./support/manualClock.mjs";

// Elenco pubblico con strada di riserva sopra la memoria di sessione
// (tasks/gugd-caricamento.md): in memoria resta solo ciò che è stato letto dal
// server, e le altre pagine continuano a leggere le stesse chiavi con
// listPublicEvents. Un elenco uscito dalla cache del dispositivo non è «letto».
//
// Comando: node --test tests/publicRead.test.mjs

const read = (value, fresh = true) => ({ kind: "read", value, fresh });
/** Risposta dalla cache, con la lettura dal server della stessa strada ancora in corso. */
const cached = (value, server) => ({ kind: "read", value, fresh: false, server });
const UNREAD = { kind: "unread" };

function setup(key, overrides = {}) {
  const clock = overrides.clock ?? createManualClock();
  const primary = deferred();
  const fallback = deferred();
  const log = { primaryCalls: 0, fallbackCalls: 0, fallbackAt: null };
  const result = publicRead({
    key,
    ttlMs: 60000,
    isEmpty: (value) => value.length === 0,
    primary: () => {
      log.primaryCalls += 1;
      return primary.promise;
    },
    fallback: () => {
      log.fallbackCalls += 1;
      log.fallbackAt = clock.now();
      return fallback.promise;
    },
    timers: clock.timers,
    ...overrides.options,
  });
  return { clock, primary, fallback, log, result };
}

test.beforeEach(() => {
  resetPublicReadForTests();
  invalidateCache("");
});

test("i tempi decisi: riserva a circa due secondi, tempo massimo otto", () => {
  assert.equal(PUBLIC_READ_FALLBACK_AFTER_MS, 2000);
  assert.equal(PUBLIC_READ_DEADLINE_MS, 8000);
});

test("un elenco letto resta in memoria e la lettura dopo non parte", async () => {
  const first = setup("events:public:roma-est");
  first.primary.resolve(read(["galà"]));
  assert.deepEqual(await first.result, { status: "read", value: ["galà"], source: "primary" });

  const second = setup("events:public:roma-est");
  assert.deepEqual(await second.result, { status: "read", value: ["galà"], source: "memory" });
  assert.equal(second.log.primaryCalls, 0);
  assert.equal(second.log.fallbackCalls, 0);
});

test("un vuoto confermato dal server resta in memoria", async () => {
  const first = setup("events:public:milano");
  first.primary.resolve(read([], true));
  await first.result;

  assert.deepEqual(readSessionCache("events:public:milano"), []);
});

test("un «non letto» non resta in memoria: la lettura dopo riprova", async () => {
  const first = setup("events:public:roma-est");
  first.primary.resolve(UNREAD);
  await settle();
  first.fallback.reject(new Error("Failed to fetch"));
  assert.deepEqual(await first.result, { status: "unread" });
  assert.equal(readSessionCache("events:public:roma-est"), undefined);

  const second = setup("events:public:roma-est");
  second.primary.resolve(read(["galà"]));
  assert.deepEqual(await second.result, { status: "read", value: ["galà"], source: "primary" });
  assert.equal(second.log.primaryCalls, 1);
});

test("il tempo scaduto non resta in memoria", async () => {
  const run = setup("stakes:active");
  await run.clock.advance(PUBLIC_READ_DEADLINE_MS);

  assert.deepEqual(await run.result, { status: "unread" });
  assert.equal(readSessionCache("stakes:active"), undefined);
});

test("due richieste insieme per la stessa chiave: una sola lettura", async () => {
  const first = setup("events:public:roma-est");
  const second = setup("events:public:roma-est");
  first.primary.resolve(read(["galà"]));

  assert.deepEqual(await first.result, await second.result);
  assert.equal(second.log.primaryCalls, 0);
});

test("le altre pagine trovano in memoria l'elenco letto dalla riserva", async () => {
  const run = setup("events:public:roma-est");
  await run.clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  let legacyReads = 0;
  const events = await cachedFetch("events:public:roma-est", 60000, async () => {
    legacyReads += 1;
    return [];
  });
  assert.deepEqual(events, ["galà"]);
  assert.equal(legacyReads, 0);
});

test("la principale arriva tardi dal server: memoria aggiornata e avviso con la chiave", async () => {
  const heard = [];
  const stop = onPublicReadLate((key) => heard.push(key));
  const run = setup("events:public:roma-est");
  await run.clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.resolve(read(["galà", "campeggio"], true));
  await settle();
  assert.deepEqual(heard, ["events:public:roma-est"]);
  assert.deepEqual(readSessionCache("events:public:roma-est"), ["galà", "campeggio"]);

  stop();
});

test("un vuoto tardivo della principale non tocca la memoria e non avvisa", async () => {
  const heard = [];
  onPublicReadLate((key) => heard.push(key));
  const run = setup("events:public:roma-est");
  await run.clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.resolve(read([], true));
  await settle();
  assert.deepEqual(heard, []);
  assert.deepEqual(readSessionCache("events:public:roma-est"), ["galà"]);
});

test("dopo un «non letto», la principale che arriva dal server riempie la memoria e avvisa", async () => {
  const heard = [];
  onPublicReadLate((key) => heard.push(key));
  const run = setup("stakes:active");
  await run.clock.advance(PUBLIC_READ_DEADLINE_MS);
  assert.deepEqual(await run.result, { status: "unread" });

  run.primary.resolve(read(["roma-est"]));
  await settle();
  assert.deepEqual(heard, ["stakes:active"]);
  assert.deepEqual(readSessionCache("stakes:active"), ["roma-est"]);
});

test("dopo un «non letto», la principale che arriva dalla cache avvisa ma non resta in memoria", async () => {
  const heard = [];
  onPublicReadLate((key) => heard.push(key));
  const run = setup("stakes:active");
  await run.clock.advance(PUBLIC_READ_DEADLINE_MS);
  assert.deepEqual(await run.result, { status: "unread" });

  // IndexedDB si sblocca tardi: chi ascolta rilegge, e la lettura nuova chiede al server.
  run.primary.resolve(read(["roma-est"], false));
  await settle();
  assert.deepEqual(heard, ["stakes:active"]);
  assert.equal(readSessionCache("stakes:active"), undefined);
});

test("principale ancora muta: la lettura dopo fa partire subito la riserva", async () => {
  const clock = createManualClock();
  // Pali: IndexedDB occupata, la riserva parte a due secondi e risponde.
  const stakes = setup("stakes:active", { clock });
  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  stakes.fallback.resolve(read(["roma-est"]));
  await stakes.result;

  // Attività: stessa IndexedDB occupata, niente seconda attesa.
  const events = setup("events:public:roma-est", { clock });
  await settle();
  assert.equal(events.log.fallbackCalls, 1);
  assert.equal(events.log.fallbackAt, PUBLIC_READ_FALLBACK_AFTER_MS);

  events.fallback.resolve(read(["galà"]));
  assert.deepEqual(await events.result, { status: "read", value: ["galà"], source: "fallback" });
});

test("quando la principale si sblocca, la lettura dopo torna ad aspettare due secondi", async () => {
  const clock = createManualClock();
  const stakes = setup("stakes:active", { clock });
  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  stakes.fallback.resolve(read(["roma-est"]));
  await stakes.result;
  stakes.primary.resolve(read(["roma-est"], false));
  await settle();

  const events = setup("events:public:roma-est", { clock });
  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS - 1);
  assert.equal(events.log.fallbackCalls, 0);

  events.primary.resolve(read(["galà"]));
  await events.result;
  assert.equal(events.log.fallbackCalls, 0, "nessuna lettura in più se la principale risponde");
});

test("una principale che non risponde mai non raddoppia le letture per sempre", async () => {
  const clock = createManualClock();
  const stakes = setup("stakes:active", { clock });
  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  stakes.fallback.resolve(read(["roma-est"]));
  await stakes.result;

  await clock.advance(PUBLIC_READ_STALL_MEMORY_MS);
  const events = setup("events:public:roma-est", { clock });
  await settle();
  assert.equal(events.log.fallbackCalls, 0);

  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  assert.equal(events.log.fallbackCalls, 1);
});

test("la riserva partita perché la principale ha detto «non letto» non segna la principale come muta", async () => {
  const clock = createManualClock();
  const stakes = setup("stakes:active", { clock });
  stakes.primary.resolve(UNREAD);
  await settle();
  stakes.fallback.resolve(read(["roma-est"]));
  await stakes.result;

  const events = setup("events:public:roma-est", { clock });
  await settle();
  assert.equal(events.log.fallbackCalls, 0);
});

// Documenti usciti dalla cache del dispositivo: si consegnano subito, ma in
// memoria entra solo la risposta del server.

test("cache e poi server: «non confermato» subito, in memoria solo la risposta del server", async () => {
  const run = setup("events:public:roma-est");
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));

  const first = await run.result;
  assert.equal(first.status, "unconfirmed");
  assert.deepEqual(first.value, ["passata"]);
  assert.equal(readSessionCache("events:public:roma-est"), undefined);

  server.resolve(read(["passata", "galà"]));
  assert.deepEqual(await first.confirmation, { status: "read", value: ["passata", "galà"], source: "primary" });
  assert.deepEqual(readFreshSessionCache("events:public:roma-est"), ["passata", "galà"]);
  await run.clock.advance(PUBLIC_READ_DEADLINE_MS);
  assert.equal(run.log.fallbackCalls, 0, "il server ha risposto in tempo: nessuna lettura in più");
});

test("cache e server muto: la riserva conferma a due secondi e resta in memoria", async () => {
  const run = setup("events:public:roma-est");
  run.primary.resolve(cached(["passata"], new Promise(() => {})));
  const first = await run.result;

  await run.clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS - 1);
  assert.equal(run.log.fallbackCalls, 0);
  await run.clock.advance(1);
  run.fallback.resolve(read(["galà"]));

  assert.deepEqual(await first.confirmation, { status: "read", value: ["galà"], source: "fallback" });
  assert.deepEqual(readFreshSessionCache("events:public:roma-est"), ["galà"]);
});

test("cache senza nessuna risposta del server: non resta in memoria e la lettura dopo riparte", async () => {
  const run = setup("events:public:roma-est");
  run.primary.resolve(cached(["passata"], Promise.resolve(UNREAD)));
  const first = await run.result;
  await settle();
  run.fallback.reject(new Error("Failed to fetch"));

  assert.deepEqual(await first.confirmation, { status: "unconfirmed", value: ["passata"] });
  assert.equal(readSessionCache("events:public:roma-est"), undefined);

  const again = setup("events:public:roma-est");
  await settle();
  assert.equal(again.log.primaryCalls, 1);
});

test("chi chiede mentre si aspetta il server riceve la stessa cache e la stessa attesa, senza un'altra gara", async () => {
  const run = setup("events:public:roma-est");
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  const second = setup("events:public:roma-est");
  const shared = await second.result;
  assert.equal(second.log.primaryCalls, 0);
  assert.equal(shared.status, "unconfirmed");
  assert.equal(shared.confirmation, first.confirmation);

  server.resolve(read(["galà"]));
  await first.confirmation;
  const third = setup("events:public:roma-est");
  assert.deepEqual(await third.result, { status: "read", value: ["galà"], source: "memory" });
});

test("la memoria lasciata dalle altre pagine con dati della cache non vale come letto", async () => {
  // listPublicEvents di un'altra pagina: l'unica attività in cache, mai confermata.
  await cachedFetchConfirmed("events:public:roma-est", 60000, async () => ({
    value: ["passata"],
    confirmed: true,
    fresh: false,
  }));
  assert.deepEqual(readSessionCache("events:public:roma-est"), ["passata"]);

  const run = setup("events:public:roma-est");
  await settle();
  assert.equal(run.log.primaryCalls, 1, "non si fida: legge");
  run.primary.resolve(read(["passata", "galà"]));
  assert.deepEqual(await run.result, { status: "read", value: ["passata", "galà"], source: "primary" });
});

test("la memoria lasciata dalle altre pagine con dati del server vale", async () => {
  await cachedFetchConfirmed("events:public:roma-est", 60000, async () => ({
    value: ["galà"],
    confirmed: true,
    fresh: true,
  }));

  const run = setup("events:public:roma-est");
  assert.deepEqual(await run.result, { status: "read", value: ["galà"], source: "memory" });
  assert.equal(run.log.primaryCalls, 0);
});

test("memoria: senza dire da dove viene un valore non è «dal server»", async () => {
  writeSessionCache("stakes:active", 60000, ["roma-est"]);
  assert.deepEqual(readSessionCache("stakes:active"), ["roma-est"]);
  assert.equal(readFreshSessionCache("stakes:active"), undefined);

  await cachedFetch("org:profile:x", 60000, async () => ["profilo"]);
  assert.equal(readFreshSessionCache("org:profile:x"), undefined);

  writeSessionCache("stakes:active", 60000, ["roma-est"], true);
  assert.deepEqual(readFreshSessionCache("stakes:active"), ["roma-est"]);
});

test("la cache risponde ma il server è muto: la lettura dopo fa partire subito la riserva", async () => {
  const clock = createManualClock();
  const stakes = setup("stakes:active", { clock });
  const server = deferred();
  stakes.primary.resolve(cached(["roma-est"], server.promise));
  const first = await stakes.result;
  await clock.advance(PUBLIC_READ_FALLBACK_AFTER_MS);
  stakes.fallback.resolve(read(["roma-est"]));
  await first.confirmation;

  const events = setup("events:public:roma-est", { clock });
  await settle();
  assert.equal(events.log.fallbackCalls, 1, "il canale è muto: niente seconda attesa");

  // Il canale si sblocca: la lettura dopo torna ad aspettare.
  events.fallback.resolve(read(["galà"]));
  await events.result;
  server.resolve(read(["roma-est"]));
  events.primary.resolve(read(["galà"]));
  await settle();
  invalidateCache("");
  const later = setup("events:public:milano", { clock });
  await settle();
  assert.equal(later.log.fallbackCalls, 0);
});

// cachedFetchConfirmed: la lettura delle altre pagine (listPublicEvents,
// listActiveStakes) con la stessa regola sulla memoria.

test("cachedFetchConfirmed: un valore confermato resta in memoria", async () => {
  let reads = 0;
  const loader = async () => {
    reads += 1;
    return { value: ["galà"], confirmed: true };
  };

  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), ["galà"]);
  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), ["galà"]);
  assert.equal(reads, 1);
});

test("cachedFetchConfirmed: un vuoto non confermato torna a chi lo chiede e non resta", async () => {
  let reads = 0;
  const loader = async () => {
    reads += 1;
    return { value: [], confirmed: false };
  };

  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), []);
  assert.equal(readSessionCache("events:public:x"), undefined);
  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), []);
  assert.equal(reads, 2);
});

test("cachedFetchConfirmed: richieste insieme condividono la lettura, l'errore non resta", async () => {
  const gate = deferred();
  let reads = 0;
  const loader = () => {
    reads += 1;
    return gate.promise;
  };
  const first = cachedFetchConfirmed("stakes:active", 60000, loader);
  const second = cachedFetchConfirmed("stakes:active", 60000, loader);
  gate.reject(new Error("client offline"));

  await assert.rejects(first, /client offline/);
  await assert.rejects(second, /client offline/);
  assert.equal(reads, 1);

  assert.deepEqual(
    await cachedFetchConfirmed("stakes:active", 60000, async () => ({ value: ["roma-est"], confirmed: true })),
    ["roma-est"],
  );
});

test("cachedFetchConfirmed: la memoria scade e invalidateCache la svuota", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  let reads = 0;
  const loader = async () => {
    reads += 1;
    return { value: [reads], confirmed: true };
  };

  await cachedFetchConfirmed("events:public:x", 60000, loader);
  t.mock.timers.setTime(1000 + 59999);
  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), [1]);
  t.mock.timers.setTime(1000 + 60000);
  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), [2]);

  invalidateCache("events:public");
  assert.deepEqual(await cachedFetchConfirmed("events:public:x", 60000, loader), [3]);
});

test("cachedFetch resta com'era: conserva qualunque valore del loader", async () => {
  let reads = 0;
  const loader = async () => {
    reads += 1;
    return [];
  };

  assert.deepEqual(await cachedFetch("org:profile:x", 60000, loader), []);
  assert.deepEqual(await cachedFetch("org:profile:x", 60000, loader), []);
  assert.equal(reads, 1);
});
