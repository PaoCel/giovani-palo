import test from "node:test";
import assert from "node:assert/strict";

import { createListReader } from "../src/utils/listReader.ts";
import { deferred, settle } from "./support/manualClock.mjs";

// Stato dell'elenco di home e catalogo (hooks/useGuardedList.ts):
// scheletro, elenco, oppure «non letto» con «Riprova».
// tasks/gugd-caricamento.md.
//
// Comando: node --test tests/listReader.test.mjs

const EMPTY = [];

function setup() {
  const reads = [];
  const seen = [];
  const reader = createListReader({
    empty: EMPTY,
    read: (key) => {
      const gate = deferred();
      reads.push({ key, ...gate });
      return gate.promise;
    },
    onChange: (snapshot) => seen.push(snapshot),
  });
  return { reader, reads, seen, phases: () => seen.map((snapshot) => snapshot.phase) };
}

const ok = (value, partial) => ({ status: "read", value, partial });
const UNREAD = { status: "unread" };

test("prima lettura: scheletro, poi elenco", async () => {
  const run = setup();
  assert.deepEqual(run.reader.snapshot(), {
    key: null,
    phase: "loading",
    data: EMPTY,
    partial: false,
    provisional: false,
  });

  run.reader.load("roma-est");
  assert.deepEqual(run.phases(), ["loading"]);
  run.reads[0].resolve(ok(["galà"]));
  await settle();

  assert.deepEqual(run.reader.snapshot(), {
    key: "roma-est",
    phase: "ready",
    data: ["galà"],
    partial: false,
    provisional: false,
  });
});

test("palo davvero senza attività: elenco vuoto letto, non «non letto»", async () => {
  const run = setup();
  run.reader.load("milano");
  run.reads[0].resolve(ok([]));
  await settle();

  assert.equal(run.reader.snapshot().phase, "ready");
  assert.deepEqual(run.reader.snapshot().data, []);
});

test("lettura non riuscita: «non letto», mai un elenco vuoto pronto", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(UNREAD);
  await settle();

  assert.deepEqual(run.phases(), ["loading", "unread"]);
});

test("una lettura che lancia vale «non letto»", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].reject(new Error("boom"));
  await settle();

  assert.equal(run.reader.snapshot().phase, "unread");
});

test("stessa chiave: nessuna lettura in più", () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.load("roma-est");

  assert.equal(run.reads.length, 1);
});

test("cambio di palo mentre una lettura è in corso: quella vecchia non conta più", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.load("milano");
  assert.deepEqual(run.reader.snapshot(), {
    key: "milano",
    phase: "loading",
    data: EMPTY,
    partial: false,
    provisional: false,
  });

  run.reads[0].resolve(ok(["galà di Roma"]));
  await settle();
  assert.equal(run.reader.snapshot().phase, "loading", "l'elenco di Roma non compare sotto Milano");

  run.reads[1].resolve(ok(["festa di Milano"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["festa di Milano"]);

  // Anche un «non letto» tardivo del palo di prima non tocca niente.
  run.reader.load("torino");
  run.reads[1 + 1].resolve(ok(["gita"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["gita"]);
});

test("«Riprova»: di nuovo lo scheletro, poi l'elenco", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(UNREAD);
  await settle();

  run.reader.retry();
  assert.equal(run.reader.snapshot().phase, "loading");
  run.reads[1].resolve(ok(["galà"]));
  await settle();

  assert.deepEqual(run.phases(), ["loading", "unread", "loading", "ready"]);
});

test("due «Riprova» di fila: decide l'ultima", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(UNREAD);
  await settle();
  run.reader.retry();
  run.reader.retry();

  run.reads[1].resolve(UNREAD);
  await settle();
  assert.equal(run.reader.snapshot().phase, "loading", "la penultima non chiude l'attesa");

  run.reads[2].resolve(UNREAD);
  await settle();
  assert.equal(run.reader.snapshot().phase, "unread");
});

test("aggiornamento silenzioso: l'elenco cambia senza tornare allo scheletro", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["galà"]));
  await settle();

  run.reader.refresh();
  assert.equal(run.reader.snapshot().phase, "ready");
  run.reads[1].resolve(ok(["galà", "campeggio"]));
  await settle();

  assert.deepEqual(run.phases(), ["loading", "ready", "ready"]);
  assert.deepEqual(run.reader.snapshot().data, ["galà", "campeggio"]);
});

test("aggiornamento silenzioso non riuscito: l'elenco a schermo resta", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["galà"]));
  await settle();

  run.reader.refresh();
  run.reads[1].resolve(UNREAD);
  await settle();

  assert.deepEqual(run.reader.snapshot().data, ["galà"]);
  assert.equal(run.reader.snapshot().phase, "ready");
});

// Il caso che in useAsyncData lascia «Caricamento» per sempre: una rilettura
// silenziosa parte mentre la prima lettura è ancora in corso.
test("rilettura silenziosa durante la prima lettura: l'attesa finisce comunque", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.refresh();

  run.reads[1].resolve(ok(["galà"]));
  await settle();
  assert.equal(run.reader.snapshot().phase, "ready");

  // La prima lettura arriva dopo, con dati più vecchi: non sostituisce i nuovi.
  run.reads[0].resolve(ok(["vecchio"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["galà"]);
});

test("rilettura silenziosa non riuscita durante la prima lettura: decide la prima", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.refresh();

  run.reads[1].resolve(UNREAD);
  await settle();
  assert.equal(run.reader.snapshot().phase, "loading");

  run.reads[0].resolve(ok(["galà"]));
  await settle();
  assert.equal(run.reader.snapshot().phase, "ready");
});

test("prima lettura non riuscita con una silenziosa ancora in corso: avviso, poi elenco", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.refresh();

  run.reads[0].resolve(UNREAD);
  await settle();
  assert.equal(run.reader.snapshot().phase, "unread");

  run.reads[1].resolve(ok(["galà"]));
  await settle();
  assert.equal(run.reader.snapshot().phase, "ready");
});

test("dopo un «non letto», i dati arrivati tardi tolgono l'avviso", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(UNREAD);
  await settle();

  run.reader.refresh();
  assert.equal(run.reader.snapshot().phase, "unread", "niente scheletro: è silenziosa");
  run.reads[1].resolve(ok(["galà"]));
  await settle();

  assert.equal(run.reader.snapshot().phase, "ready");
});

test("«Tutta Italia» con un palo che non risponde: elenco parziale", async () => {
  const run = setup();
  run.reader.load("roma-est|milano");
  run.reads[0].resolve(ok(["galà"], true));
  await settle();

  assert.deepEqual(run.reader.snapshot(), {
    key: "roma-est|milano",
    phase: "ready",
    data: ["galà"],
    partial: true,
    provisional: false,
  });
});

test("senza chiave non si legge niente", () => {
  const run = setup();
  run.reader.load(null);
  run.reader.refresh();
  run.reader.retry();

  assert.equal(run.reads.length, 0);
});

test("chiave tolta e rimessa: si rilegge", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["galà"]));
  await settle();

  run.reader.load(null);
  assert.equal(run.reader.snapshot().phase, "loading");
  run.reader.load("roma-est");
  assert.equal(run.reads.length, 2);
});

test("dopo dispose non cambia più niente", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reader.dispose();
  run.reads[0].resolve(ok(["galà"]));
  await settle();
  run.reader.retry();
  run.reader.refresh();
  run.reader.load("milano");

  assert.deepEqual(run.phases(), ["loading"]);
  assert.equal(run.reads.length, 1);
});

// Lettura in due tempi: prima la cache del dispositivo (`pending`), poi la
// risposta del server. Finché dura l'elenco è `provisional`: chi lo disegna
// non può ancora dire «non c'è niente».

const fromCache = (value) => {
  const server = deferred();
  return { result: { status: "read", value, pending: server.promise }, server };
};

test("cache e poi server: elenco provvisorio, poi confermato, senza tornare allo scheletro", async () => {
  const run = setup();
  const cache = fromCache(["passata"]);
  run.reader.load("roma-est");
  run.reads[0].resolve(cache.result);
  await settle();

  assert.deepEqual(run.reader.snapshot(), {
    key: "roma-est",
    phase: "ready",
    data: ["passata"],
    partial: false,
    provisional: true,
  });

  cache.server.resolve(ok(["passata", "galà"]));
  await settle();
  assert.deepEqual(run.reader.snapshot(), {
    key: "roma-est",
    phase: "ready",
    data: ["passata", "galà"],
    partial: false,
    provisional: false,
  });
  assert.deepEqual(run.phases(), ["loading", "ready", "ready"]);
});

test("cache e il server non conferma: le righe restano, segnate incomplete", async () => {
  const run = setup();
  const cache = fromCache(["passata"]);
  run.reader.load("roma-est");
  run.reads[0].resolve(cache.result);
  await settle();

  cache.server.resolve(ok(["passata"], true));
  await settle();
  assert.deepEqual(run.reader.snapshot(), {
    key: "roma-est",
    phase: "ready",
    data: ["passata"],
    partial: true,
    provisional: false,
  });
});

test("cache e la risposta del server è «non letto» o un errore: non resta provvisorio per sempre", async () => {
  for (const end of [(gate) => gate.resolve(UNREAD), (gate) => gate.reject(new Error("rete"))]) {
    const run = setup();
    const cache = fromCache(["passata"]);
    run.reader.load("roma-est");
    run.reads[0].resolve(cache.result);
    await settle();

    end(cache.server);
    await settle();
    const snapshot = run.reader.snapshot();
    assert.equal(snapshot.provisional, false);
    assert.equal(snapshot.partial, true);
    assert.deepEqual(snapshot.data, ["passata"]);
  }
});

test("cambio di palo con la conferma in arrivo: la risposta del palo di prima non conta", async () => {
  const run = setup();
  const cache = fromCache(["passata di Roma"]);
  run.reader.load("roma-est");
  run.reads[0].resolve(cache.result);
  await settle();

  run.reader.load("milano");
  cache.server.resolve(ok(["galà di Roma"]));
  await settle();
  assert.equal(run.reader.snapshot().phase, "loading");
  assert.deepEqual(run.reader.snapshot().data, EMPTY);
});

test("«Riprova» con le righe della cache a schermo: scheletro, cache, poi server", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["passata"], true));
  await settle();

  const cache = fromCache(["passata"]);
  run.reader.retry();
  assert.equal(run.reader.snapshot().phase, "loading");
  run.reads[1].resolve(cache.result);
  await settle();
  assert.equal(run.reader.snapshot().provisional, true);
  assert.equal(run.reader.snapshot().partial, false, "mentre si riprova l'avviso non c'è");

  cache.server.resolve(ok(["passata", "galà"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["passata", "galà"]);
  assert.equal(run.reader.snapshot().provisional, false);
});

test("rilettura silenziosa dalla cache: non sostituisce un elenco già confermato dal server", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["galà"]));
  await settle();
  const before = run.seen.length;

  const cache = fromCache(["passata"]);
  run.reader.refresh();
  run.reads[1].resolve(cache.result);
  await settle();
  assert.equal(run.seen.length, before, "la cache non tocca lo schermo");

  cache.server.resolve(ok(["galà", "campeggio"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["galà", "campeggio"]);
  assert.equal(run.reader.snapshot().provisional, false);
});

test("rilettura silenziosa dalla cache senza risposta del server: l'elenco confermato resta com'è", async () => {
  for (const end of [ok(["passata"], true), UNREAD]) {
    const run = setup();
    run.reader.load("roma-est");
    run.reads[0].resolve(ok(["galà"]));
    await settle();
    const before = run.seen.length;

    const cache = fromCache(["passata"]);
    run.reader.refresh();
    run.reads[1].resolve(cache.result);
    await settle();
    cache.server.resolve(end);
    await settle();

    assert.equal(run.seen.length, before);
    assert.deepEqual(run.reader.snapshot().data, ["galà"]);
    assert.equal(run.reader.snapshot().partial, false);
  }
});

test("rilettura silenziosa di un elenco incompleto: la cache si vede e l'avviso va via mentre si riprova", async () => {
  const run = setup();
  run.reader.load("roma-est");
  run.reads[0].resolve(ok(["passata"], true));
  await settle();

  const cache = fromCache(["passata"]);
  run.reader.refresh();
  run.reads[1].resolve(cache.result);
  await settle();
  assert.equal(run.reader.snapshot().phase, "ready");
  assert.equal(run.reader.snapshot().provisional, true);
  assert.equal(run.reader.snapshot().partial, false);

  cache.server.resolve(ok(["passata", "galà"]));
  await settle();
  assert.deepEqual(run.reader.snapshot().data, ["passata", "galà"]);
});

test("due letture della stessa cache: conta la conferma della più recente, una volta sola", async () => {
  const run = setup();
  const first = fromCache(["passata"]);
  const second = fromCache(["passata"]);
  run.reader.load("roma-est");
  run.reads[0].resolve(first.result);
  await settle();
  run.reader.refresh();
  run.reads[1].resolve(second.result);
  await settle();

  second.server.resolve(ok(["passata", "galà"]));
  await settle();
  const after = run.seen.length;
  first.server.resolve(ok(["vecchia"]));
  await settle();

  assert.equal(run.seen.length, after);
  assert.deepEqual(run.reader.snapshot().data, ["passata", "galà"]);
});
