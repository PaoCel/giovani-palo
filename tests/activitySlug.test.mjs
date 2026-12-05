import test from "node:test";
import assert from "node:assert/strict";
import { looksLikeActivityId, pickActivityBySlug } from "../src/utils/activitySlug.ts";

const NOW = "2026-12-05T12:00:00.000Z";

function activity(id, slug, stakeId, startDate, endDate) {
  return { id, slug, stakeId, startDate, endDate };
}

test("looksLikeActivityId: UUID e auto-id Firestore sono id", () => {
  assert.equal(looksLikeActivityId("6b1dcca7-1e52-4b2f-bbd5-e4cc89532b50"), true);
  assert.equal(looksLikeActivityId("6B1DCCA7-1E52-4B2F-BBD5-E4CC89532B50"), true);
  assert.equal(looksLikeActivityId("55FjHkqgib55rNXfgVk9"), true);
});

test("looksLikeActivityId: slug e stringhe vuote non sono id", () => {
  for (const value of ["gran-gala", "galà", "", "gran-gala-2026-roma"]) {
    assert.equal(looksLikeActivityId(value), false);
  }
});

test("pickActivityBySlug: nessuna corrispondenza restituisce null", () => {
  const events = [activity("a", "gran-gala", "roma-est", "2026-12-20T18:00:00.000Z", "2026-12-20T23:00:00.000Z")];
  assert.equal(pickActivityBySlug(events, "altro", NOW), null);
  assert.equal(pickActivityBySlug([], "gran-gala", NOW), null);
});

test("pickActivityBySlug: slug vuoto o solo spazi restituisce null", () => {
  const events = [activity("a", "", "roma-est", "2026-12-20T18:00:00.000Z", "2026-12-20T23:00:00.000Z")];
  assert.equal(pickActivityBySlug(events, "", NOW), null);
  assert.equal(pickActivityBySlug(events, "   ", NOW), null);
  assert.equal(pickActivityBySlug(events, "---", NOW), null);
});

test("pickActivityBySlug: lo slug in ingresso è normalizzato con slugify", () => {
  const events = [activity("a", "gran-gala", "roma-est", "2026-12-20T18:00:00.000Z", "2026-12-20T23:00:00.000Z")];
  assert.equal(pickActivityBySlug(events, "Gran-Galà", NOW)?.id, "a");
  assert.equal(pickActivityBySlug(events, "  GRAN gala ", NOW)?.id, "a");
});

test("pickActivityBySlug: stesso slug, vince la prossima su quella già finita", () => {
  const past = activity("scorsa", "gran-gala", "roma-est", "2025-12-20T18:00:00.000Z", "2025-12-20T23:00:00.000Z");
  const next = activity("prossima", "gran-gala", "roma-est", "2026-12-20T18:00:00.000Z", "2026-12-20T23:00:00.000Z");
  assert.equal(pickActivityBySlug([past, next], "gran-gala", NOW)?.id, "prossima");
  assert.equal(pickActivityBySlug([next, past], "gran-gala", NOW)?.id, "prossima");
});

test("pickActivityBySlug: tra più future vince la più vicina", () => {
  const later = activity("dopo", "gran-gala", "roma-est", "2027-12-20T18:00:00.000Z", "2027-12-20T23:00:00.000Z");
  const sooner = activity("prima", "gran-gala", "roma-est", "2026-12-20T18:00:00.000Z", "2026-12-20T23:00:00.000Z");
  assert.equal(pickActivityBySlug([later, sooner], "gran-gala", NOW)?.id, "prima");
});

test("pickActivityBySlug: solo attività finite, vince la più recente per startDate", () => {
  const old = activity("vecchia", "gran-gala", "roma-est", "2024-12-20T18:00:00.000Z", "2024-12-20T23:00:00.000Z");
  const recent = activity("recente", "gran-gala", "roma-est", "2025-12-20T18:00:00.000Z", "2025-12-20T23:00:00.000Z");
  assert.equal(pickActivityBySlug([old, recent], "gran-gala", NOW)?.id, "recente");
  assert.equal(pickActivityBySlug([recent, old], "gran-gala", NOW)?.id, "recente");
});

test("pickActivityBySlug: attività in corso conta come in arrivo", () => {
  const ongoing = activity("in-corso", "campo", "roma-est", "2026-12-04T09:00:00.000Z", "2026-12-06T18:00:00.000Z");
  const past = activity("passata", "campo", "roma-est", "2025-12-04T09:00:00.000Z", "2025-12-06T18:00:00.000Z");
  assert.equal(pickActivityBySlug([past, ongoing], "campo", NOW)?.id, "in-corso");
});

test("pickActivityBySlug: senza endDate si usa startDate per decidere se è finita", () => {
  const noEnd = activity("senza-fine", "veglia", "roma-est", "2026-12-10T18:00:00.000Z", "");
  const past = activity("passata", "veglia", "roma-est", "2025-12-10T18:00:00.000Z", "");
  assert.equal(pickActivityBySlug([past, noEnd], "veglia", NOW)?.id, "senza-fine");
});

test("pickActivityBySlug: il palo preferito vince anche se l'altro è più vicino", () => {
  const sooner = activity("altro-palo", "gran-gala", "roma-nord", "2026-12-10T18:00:00.000Z", "2026-12-10T23:00:00.000Z");
  const later = activity("mio-palo", "gran-gala", "roma-est", "2027-03-10T18:00:00.000Z", "2027-03-10T23:00:00.000Z");
  assert.equal(pickActivityBySlug([sooner, later], "gran-gala", NOW)?.id, "altro-palo");
  assert.equal(pickActivityBySlug([sooner, later], "gran-gala", NOW, "roma-est")?.id, "mio-palo");
});

test("pickActivityBySlug: palo preferito senza corrispondenze ripiega su tutte", () => {
  const sooner = activity("vicina", "gran-gala", "roma-nord", "2026-12-10T18:00:00.000Z", "2026-12-10T23:00:00.000Z");
  const later = activity("lontana", "gran-gala", "roma-est", "2027-03-10T18:00:00.000Z", "2027-03-10T23:00:00.000Z");
  assert.equal(pickActivityBySlug([later, sooner], "gran-gala", NOW, "milano")?.id, "vicina");
});
