import test from "node:test";
import assert from "node:assert/strict";

import {
  TRANSPORT_NEEDS_RIDE,
  TRANSPORT_OPTIONS,
  TRANSPORT_OWN_WAY,
  TRANSPORT_WITH_UNIT,
  transportNeedsHelp,
} from "../src/utils/transport.ts";

// Domanda «Ti serve un passaggio per venire?», src/utils/transport.ts.
// transportNeedsHelp dice se l'arrivo va organizzato da qualcuno (o la
// risposta manca). Le voci legacy restano sulle iscrizioni già inviate.

test("risposta mancante conta come da organizzare", () => {
  assert.equal(transportNeedsHelp(undefined), true);
  assert.equal(transportNeedsHelp(null), true);
  assert.equal(transportNeedsHelp(""), true);
  assert.equal(transportNeedsHelp("   "), true);
});

test("valori non stringa contano come mancanti", () => {
  assert.equal(transportNeedsHelp(true), true);
  assert.equal(transportNeedsHelp(3), true);
});

test("le risposte attuali che chiedono aiuto", () => {
  assert.equal(transportNeedsHelp(TRANSPORT_NEEDS_RIDE), true);
  assert.equal(transportNeedsHelp(TRANSPORT_WITH_UNIT), true);
});

test("la risposta attuale che non chiede aiuto", () => {
  assert.equal(transportNeedsHelp(TRANSPORT_OWN_WAY), false);
});

test("le voci legacy che chiedono aiuto", () => {
  assert.equal(transportNeedsHelp("Da definire"), true);
  assert.equal(transportNeedsHelp("Passaggio"), true);
  assert.equal(transportNeedsHelp("Non lo so ancora"), true);
  assert.equal(transportNeedsHelp("Ho bisogno di un passaggio"), true);
});

test("le voci legacy in altro maiuscolo/minuscolo chiedono aiuto", () => {
  assert.equal(transportNeedsHelp("ho bisogno di un passaggio"), true);
  assert.equal(transportNeedsHelp("PASSAGGIO"), true);
  assert.equal(transportNeedsHelp("da definire"), true);
});

test("le voci legacy che non chiedono aiuto", () => {
  assert.equal(transportNeedsHelp("Vengo con la mia famiglia"), false);
  assert.equal(transportNeedsHelp("Posso dare un passaggio ad altri"), false);
  assert.equal(transportNeedsHelp("Pullman organizzato"), false);
  assert.equal(transportNeedsHelp("Treno"), false);
  assert.equal(transportNeedsHelp("Altro"), false);
});

test("TRANSPORT_OPTIONS ha tre voci distinte e include le costanti", () => {
  assert.equal(TRANSPORT_OPTIONS.length, 3);
  assert.equal(new Set(TRANSPORT_OPTIONS).size, 3);
  assert.ok(TRANSPORT_OPTIONS.includes(TRANSPORT_NEEDS_RIDE));
  assert.ok(TRANSPORT_OPTIONS.includes(TRANSPORT_OWN_WAY));
  assert.ok(TRANSPORT_OPTIONS.includes(TRANSPORT_WITH_UNIT));
});
