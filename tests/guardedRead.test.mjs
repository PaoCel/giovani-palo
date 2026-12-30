import test from "node:test";
import assert from "node:assert/strict";

import { guardedRead } from "../src/utils/guardedRead.ts";
import { createManualClock, deferred, settle } from "./support/manualClock.mjs";

// Gara fra la strada principale (SDK di Firestore) e la riserva (REST) per
// l'elenco pubblico: tasks/gugd-caricamento.md. La riserva parte dopo due
// secondi di silenzio, o subito se la principale dice di non aver letto; un
// «non letto» non diventa mai un elenco vuoto. I documenti usciti dalla cache
// si consegnano subito ma non chiudono la gara: «non confermato» finché il
// server non risponde da una delle due strade.
//
// Comando: node --test tests/guardedRead.test.mjs

const read = (value, fresh = true) => ({ kind: "read", value, fresh });
/** Risposta dalla cache, con la lettura dal server della stessa strada ancora in corso. */
const cached = (value, server) => ({ kind: "read", value, fresh: false, server });
const UNREAD = { kind: "unread" };

function setup(overrides = {}) {
  const clock = createManualClock();
  const primary = deferred();
  const fallback = deferred();
  const log = { fallbackStarts: [], late: [], lateFresh: [], errors: [], signal: null, primaryCalls: 0 };
  const result = guardedRead({
    primary: () => {
      log.primaryCalls += 1;
      return primary.promise;
    },
    fallback: (signal) => {
      log.signal = signal;
      return fallback.promise;
    },
    fallbackAfterMs: 2000,
    deadlineMs: 8000,
    isEmpty: (value) => value.length === 0,
    onLate: (value, fresh) => {
      log.late.push(value);
      log.lateFresh.push(fresh);
    },
    onFallbackStart: (reason) => log.fallbackStarts.push(reason),
    onError: (source, error) => log.errors.push([source, error.message]),
    timers: clock.timers,
    ...overrides,
  });
  let outcome = null;
  result.then((value) => {
    outcome = value;
  });
  return { clock, primary, fallback, log, result, outcome: () => outcome };
}

test("la principale risponde in tempo: nessuna lettura di riserva", async () => {
  const run = setup();
  await run.clock.advance(1999);
  run.primary.resolve(read(["galà"]));

  assert.deepEqual(await run.result, { status: "read", value: ["galà"], source: "primary" });
  await run.clock.advance(10000);
  assert.deepEqual(run.log.fallbackStarts, []);
  assert.equal(run.log.signal, null);
  assert.equal(run.clock.pending(), 0, "nessun timer resta acceso");
});

test("un vuoto confermato dal server è un dato, non un «non letto»", async () => {
  const run = setup();
  run.primary.resolve(read([], true));

  assert.deepEqual(await run.result, { status: "read", value: [], source: "primary" });
  assert.deepEqual(run.log.fallbackStarts, []);
});

test("la principale tace: la riserva parte a due secondi, non prima", async () => {
  const run = setup();
  await run.clock.advance(1999);
  assert.deepEqual(run.log.fallbackStarts, []);

  await run.clock.advance(1);
  assert.deepEqual(run.log.fallbackStarts, ["timer"]);

  run.fallback.resolve(read(["galà"]));
  assert.deepEqual(await run.result, { status: "read", value: ["galà"], source: "fallback" });
});

test("la principale dice «non letto» subito: la riserva non aspetta il timer", async () => {
  const run = setup();
  await run.clock.advance(320);
  run.primary.resolve(UNREAD);
  await settle();

  assert.deepEqual(run.log.fallbackStarts, ["primary-unread"]);
  assert.equal(run.outcome(), null);

  run.fallback.resolve(read(["galà"]));
  assert.deepEqual(await run.result, { status: "read", value: ["galà"], source: "fallback" });
});

test("la principale lancia un errore: vale «non letto», l'errore si registra", async () => {
  const run = setup();
  run.primary.reject(new Error("permission-denied"));
  await settle();

  assert.deepEqual(run.log.fallbackStarts, ["primary-unread"]);
  assert.deepEqual(run.log.errors, [["primary", "permission-denied"]]);

  run.fallback.resolve(read([]));
  assert.deepEqual(await run.result, { status: "read", value: [], source: "fallback" });
});

test("nessuna delle due strade legge: «non letto», mai un elenco vuoto", async () => {
  const run = setup();
  run.primary.resolve(UNREAD);
  await settle();
  run.fallback.reject(new Error("Failed to fetch"));

  assert.deepEqual(await run.result, { status: "unread" });
  assert.deepEqual(run.log.errors, [["fallback", "Failed to fetch"]]);
  assert.equal(run.clock.pending(), 0);
});

test("la riserva fallisce e la principale è ancora in corso: si aspetta la principale", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.reject(new Error("Failed to fetch"));
  await settle();
  assert.equal(run.outcome(), null);

  run.primary.resolve(read(["dal server"]));
  assert.deepEqual(await run.result, {
    status: "read",
    value: ["dal server"],
    source: "primary",
  });
});

test("la riserva fallisce e la principale ha solo la cache: «non confermato», senza altro da aspettare", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.reject(new Error("Failed to fetch"));
  await settle();

  run.primary.resolve(read(["dalla cache"], false));
  assert.deepEqual(await run.result, { status: "unconfirmed", value: ["dalla cache"] });
  assert.equal(run.clock.pending(), 0);
});

test("la riserva fallisce e poi la principale dice «non letto»: «non letto»", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(UNREAD);
  await settle();
  run.primary.resolve(UNREAD);

  assert.deepEqual(await run.result, { status: "unread" });
});

test("tempo massimo: a otto secondi l'esito è «non letto» e la riserva viene chiusa", async () => {
  const run = setup();
  await run.clock.advance(7999);
  assert.equal(run.outcome(), null);
  assert.equal(run.log.signal.aborted, false);

  await run.clock.advance(1);
  assert.deepEqual(run.outcome(), { status: "unread" });
  assert.equal(run.log.signal.aborted, true);

  // La riserva chiusa da noi lancia un AbortError: non è un guasto da registrare.
  run.fallback.reject(new DOMException("aborted", "AbortError"));
  await settle();
  assert.deepEqual(run.log.errors, []);
});

test("la principale arriva mentre la riserva è in volo: vince e la riserva viene chiusa", async () => {
  const run = setup();
  await run.clock.advance(2500);
  run.primary.resolve(read(["dal server"]));

  assert.deepEqual(await run.result, { status: "read", value: ["dal server"], source: "primary" });
  assert.equal(run.log.signal.aborted, true);

  run.fallback.resolve(read(["dalla riserva"]));
  await settle();
  assert.deepEqual(run.log.late, []);
});

test("dopo la riserva, la principale arriva dal server con dati più nuovi: aggiornamento silenzioso", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.resolve(read(["galà", "campeggio"], true));
  await settle();
  assert.deepEqual(run.log.late, [["galà", "campeggio"]]);
});

test("dopo la riserva, la principale arriva dalla cache: più vecchia, si ignora", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà", "campeggio"]));
  await run.result;

  run.primary.resolve(read(["galà"], false));
  await settle();
  assert.deepEqual(run.log.late, []);
});

test("dopo la riserva, un vuoto tardivo della principale non cancella l'elenco", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.resolve(read([], true));
  await settle();
  assert.deepEqual(run.log.late, []);
});

test("dopo un vuoto della riserva, la principale arriva dal server con attività: aggiornamento", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(read([]));
  assert.deepEqual(await run.result, { status: "read", value: [], source: "fallback" });

  run.primary.resolve(read(["galà"], true));
  await settle();
  assert.deepEqual(run.log.late, [["galà"]]);
});

test("dopo la riserva, la principale dice «non letto» o lancia: niente cambia", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.reject(new Error("client offline"));
  await settle();
  assert.deepEqual(run.log.late, []);
});

test("dopo il tempo massimo, qualunque dato della principale è meglio dell'avviso", async () => {
  const run = setup();
  await run.clock.advance(8000);
  assert.deepEqual(run.outcome(), { status: "unread" });

  // IndexedDB si sblocca dopo quindici secondi con la cache di una visita fa.
  run.primary.resolve(read(["dalla cache"], false));
  await settle();
  assert.deepEqual(run.log.late, [["dalla cache"]]);
});

test("dopo il tempo massimo, un «non letto» tardivo non avvisa nessuno", async () => {
  const run = setup();
  await run.clock.advance(8000);
  run.primary.resolve(UNREAD);
  await settle();

  assert.deepEqual(run.log.late, []);
});

test("attesa zero: la riserva parte insieme alla principale", async () => {
  const run = setup({ fallbackAfterMs: 0 });
  await settle();

  assert.equal(run.log.primaryCalls, 1);
  assert.deepEqual(run.log.fallbackStarts, ["timer"]);
  run.fallback.resolve(read(["galà"]));
  assert.deepEqual(await run.result, { status: "read", value: ["galà"], source: "fallback" });
});

test("la riserva parte una volta sola", async () => {
  const run = setup();
  await run.clock.advance(2000);
  run.primary.resolve(UNREAD);
  await settle();

  assert.deepEqual(run.log.fallbackStarts, ["timer"]);
});

// Documenti usciti dalla cache del dispositivo: possono essere solo una parte
// di quelli pubblicati (un'attività aperta dal suo link, quelle di settimane
// fa). Si vedono subito, ma finché il server non risponde non sono «letti».

test("cache e poi server dalla principale: subito «non confermato», poi letto, nessuna riserva", async () => {
  const run = setup();
  const server = deferred();
  await run.clock.advance(150);
  run.primary.resolve(cached(["passata"], server.promise));

  const first = await run.result;
  assert.equal(first.status, "unconfirmed");
  assert.deepEqual(first.value, ["passata"]);
  assert.ok(first.confirmation instanceof Promise);
  assert.equal(run.clock.pending(), 2, "riserva e tempo massimo restano armati");

  await run.clock.advance(250);
  server.resolve(read(["passata", "galà"]));
  assert.deepEqual(await first.confirmation, { status: "read", value: ["passata", "galà"], source: "primary" });
  await run.clock.advance(10000);
  assert.deepEqual(run.log.fallbackStarts, []);
  assert.equal(run.clock.pending(), 0);
  assert.deepEqual(run.log.late, []);
});

test("cache e server muto: la riserva parte a due secondi dall'inizio e conferma lei", async () => {
  const run = setup();
  const server = deferred();
  await run.clock.advance(150);
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  await run.clock.advance(1849);
  assert.deepEqual(run.log.fallbackStarts, []);
  await run.clock.advance(1);
  assert.deepEqual(run.log.fallbackStarts, ["timer"]);

  run.fallback.resolve(read(["passata", "galà"]));
  assert.deepEqual(await first.confirmation, { status: "read", value: ["passata", "galà"], source: "fallback" });
  assert.equal(run.clock.pending(), 0);
});

test("cache, il server dice di no alla principale: la riserva non aspetta il timer", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  server.reject(new Error("unavailable"));
  await settle();
  assert.deepEqual(run.log.fallbackStarts, ["primary-unread"]);
  assert.deepEqual(run.log.errors, [["primary", "unavailable"]]);

  run.fallback.resolve(read(["galà"]));
  assert.deepEqual(await first.confirmation, { status: "read", value: ["galà"], source: "fallback" });
});

test("cache e nessuna risposta del server: resta «non confermato» con i dati della cache, mai «letto»", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  server.resolve(UNREAD);
  await settle();
  run.fallback.reject(new Error("Failed to fetch"));

  assert.deepEqual(await first.confirmation, { status: "unconfirmed", value: ["passata"] });
  assert.equal(run.clock.pending(), 0);
});

test("cache, la riserva fallisce e il server tace: si aspetta fino al tempo massimo", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;
  let settled = null;
  first.confirmation.then((value) => {
    settled = value;
  });

  await run.clock.advance(2000);
  run.fallback.reject(new Error("Failed to fetch"));
  await run.clock.advance(5999);
  assert.equal(settled, null);

  await run.clock.advance(1);
  assert.deepEqual(settled, { status: "unconfirmed", value: ["passata"] });
});

test("cache e tutto muto: a otto secondi «non confermato» e la riserva viene chiusa", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  await run.clock.advance(7999);
  assert.equal(run.log.signal.aborted, false);
  await run.clock.advance(1);

  assert.deepEqual(await first.confirmation, { status: "unconfirmed", value: ["passata"] });
  assert.equal(run.log.signal.aborted, true);
});

test("cache senza una lettura dal server in corso: la riserva parte subito", async () => {
  const run = setup();
  run.primary.resolve(read(["passata"], false));
  const first = await run.result;

  assert.equal(first.status, "unconfirmed");
  assert.deepEqual(run.log.fallbackStarts, ["primary-unread"]);
  run.fallback.resolve(read(["galà"]));
  assert.deepEqual(await first.confirmation, { status: "read", value: ["galà"], source: "fallback" });
});

test("il server dice che non c'è più niente: vale lui, non la cache", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;

  server.resolve(read([]));
  assert.deepEqual(await first.confirmation, { status: "read", value: [], source: "primary" });
});

test("la conferma arriva dalla riserva, poi il server risponde alla principale: aggiornamento silenzioso", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await first.confirmation;

  server.resolve(read(["galà", "campeggio"]));
  await settle();
  assert.deepEqual(run.log.late, [["galà", "campeggio"]]);
  assert.deepEqual(run.log.lateFresh, [true]);
});

test("rimasto «non confermato», poi il server risponde alla principale: aggiornamento", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;
  await run.clock.advance(8000);
  assert.equal((await first.confirmation).status, "unconfirmed");

  server.resolve(read(["passata", "galà"]));
  await settle();
  assert.deepEqual(run.log.late, [["passata", "galà"]]);
  assert.deepEqual(run.log.lateFresh, [true]);
});

test("dopo la riserva la principale arriva dalla cache: si ignora, ma la sua lettura dal server conta", async () => {
  const run = setup();
  const server = deferred();
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await run.result;

  run.primary.resolve(cached(["passata"], server.promise));
  await settle();
  assert.deepEqual(run.log.late, []);

  server.resolve(read(["galà", "campeggio"]));
  await settle();
  assert.deepEqual(run.log.late, [["galà", "campeggio"]]);
});

test("dopo il tempo massimo la cache che arriva non è dato del server: lo dice a chi ascolta", async () => {
  const run = setup();
  await run.clock.advance(8000);
  run.primary.resolve(read(["dalla cache"], false));
  await settle();

  assert.deepEqual(run.log.late, [["dalla cache"]]);
  assert.deepEqual(run.log.lateFresh, [false]);
});

test("a gara chiusa con dati del server, un canale che cade non è un guasto da registrare", async () => {
  const run = setup();
  const server = deferred();
  run.primary.resolve(cached(["passata"], server.promise));
  const first = await run.result;
  await run.clock.advance(2000);
  run.fallback.resolve(read(["galà"]));
  await first.confirmation;

  server.reject(new Error("unavailable"));
  await settle();
  assert.deepEqual(run.log.errors, []);
  assert.deepEqual(run.log.late, []);
});
