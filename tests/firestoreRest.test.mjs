import test from "node:test";
import assert from "node:assert/strict";

import {
  FirestoreRestError,
  buildRunQueryBody,
  decodeRestFields,
  decodeRestValue,
  decodeRunQueryResponse,
  documentIdFromName,
} from "../src/utils/firestoreRest.ts";

// Strada di riserva dell'elenco pubblico (tasks/gugd-caricamento.md): la
// risposta REST di `runQuery` deve tornare alla stessa forma di
// `snapshot.data()` dell'SDK, perché le due strade passano dalla stessa
// mappatura. E un vuoto vale solo se è il server a dichiararlo.
//
// Comando: node --test tests/firestoreRest.test.mjs

const NAME = "projects/giovani-palo/databases/(default)/documents/stakes/roma-est/activities/";

function activity(id, fields) {
  return {
    document: {
      name: NAME + id,
      fields,
      createTime: "2026-10-01T10:00:00.000000Z",
      updateTime: "2026-12-01T10:00:00.000000Z",
    },
    readTime: "2026-12-30T12:29:23.008016Z",
  };
}

test("la richiesta: gli stessi filtri di uguaglianza della query dell'SDK, in AND", () => {
  assert.deepEqual(
    buildRunQueryBody("activities", [
      ["isPublic", true],
      ["isVisible", true],
    ]),
    {
      structuredQuery: {
        from: [{ collectionId: "activities" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              { fieldFilter: { field: { fieldPath: "isPublic" }, op: "EQUAL", value: { booleanValue: true } } },
              { fieldFilter: { field: { fieldPath: "isVisible" }, op: "EQUAL", value: { booleanValue: true } } },
            ],
          },
        },
      },
    },
  );
});

test("la richiesta: un filtro solo non ha il composito, nessun filtro non ha `where`", () => {
  assert.deepEqual(buildRunQueryBody("stakes", [["isActive", true]]), {
    structuredQuery: {
      from: [{ collectionId: "stakes" }],
      where: {
        fieldFilter: { field: { fieldPath: "isActive" }, op: "EQUAL", value: { booleanValue: true } },
      },
    },
  });
  assert.deepEqual(buildRunQueryBody("stakes", []), {
    structuredQuery: { from: [{ collectionId: "stakes" }] },
  });
  assert.deepEqual(
    buildRunQueryBody("activities", [["status", "confirmed"]]).structuredQuery.where.fieldFilter.value,
    { stringValue: "confirmed" },
  );
});

test("i valori tornano ai tipi di snapshot.data()", () => {
  assert.equal(decodeRestValue({ stringValue: "Gran Galà" }), "Gran Galà");
  assert.equal(decodeRestValue({ stringValue: "" }), "");
  assert.equal(decodeRestValue({ booleanValue: true }), true);
  assert.equal(decodeRestValue({ booleanValue: false }), false);
  assert.equal(decodeRestValue({ nullValue: null }), null);
  // Gli interi arrivano come stringa.
  assert.equal(decodeRestValue({ integerValue: "2027" }), 2027);
  assert.equal(decodeRestValue({ integerValue: "0" }), 0);
  assert.equal(decodeRestValue({ doubleValue: 4.5 }), 4.5);
  assert.ok(Number.isNaN(decodeRestValue({ doubleValue: "NaN" })));
  assert.equal(decodeRestValue({ doubleValue: "Infinity" }), Infinity);
});

test("mappe ed elenchi, anche vuoti e annidati", () => {
  assert.deepEqual(decodeRestValue({ mapValue: {} }), {});
  assert.deepEqual(decodeRestValue({ arrayValue: {} }), []);
  assert.deepEqual(
    decodeRestValue({
      mapValue: {
        fields: {
          enabledStandardFields: {
            arrayValue: { values: [{ stringValue: "birthDate" }, { stringValue: "phone" }] },
          },
          fieldOverrides: { mapValue: {} },
          totals: { mapValue: { fields: { registered: { integerValue: "12" } } } },
        },
      },
    }),
    {
      enabledStandardFields: ["birthDate", "phone"],
      fieldOverrides: {},
      totals: { registered: 12 },
    },
  );
});

test("un timestamp non diventa mai una stringa: chi mappa lo tratta come l'SDK", () => {
  const plain = decodeRestValue({ timestampValue: "2027-01-16T16:00:00Z" });
  assert.ok(plain instanceof Date);
  assert.equal(plain.toISOString(), "2027-01-16T16:00:00.000Z");

  const custom = decodeRestValue(
    { mapValue: { fields: { at: { timestampValue: "2027-01-16T16:00:00Z" } } } },
    { timestamp: (iso) => ({ iso }) },
  );
  assert.deepEqual(custom, { at: { iso: "2027-01-16T16:00:00Z" } });
});

test("riferimenti e byte restano oggetti, non stringhe", () => {
  assert.equal(typeof decodeRestValue({ referenceValue: "projects/p/databases/(default)/documents/a/b" }), "object");
  assert.equal(typeof decodeRestValue({ bytesValue: "AAEC" }), "object");
  assert.deepEqual(decodeRestValue({ geoPointValue: { latitude: 41.9, longitude: 12.5 } }), {
    latitude: 41.9,
    longitude: 12.5,
  });
});

test("un valore sconosciuto è un errore, non un dato inventato", () => {
  assert.throws(() => decodeRestValue({ nuovoTipo: 1 }), FirestoreRestError);
  assert.throws(() => decodeRestValue("testo"), FirestoreRestError);
  assert.throws(() => decodeRestValue(null), FirestoreRestError);
  assert.throws(() => decodeRestFields("testo"), FirestoreRestError);
});

test("un documento senza campi è un oggetto vuoto", () => {
  assert.deepEqual(decodeRestFields(undefined), {});
});

test("l'id è l'ultimo pezzo del nome del documento", () => {
  assert.equal(documentIdFromName(NAME + "55FjHkqgib55rNXfgVk9"), "55FjHkqgib55rNXfgVk9");
  assert.equal(
    documentIdFromName("projects/giovani-palo/databases/(default)/documents/stakes/roma-est"),
    "roma-est",
  );
  assert.throws(() => documentIdFromName("projects/p/documents/stakes/"), FirestoreRestError);
});

test("la risposta: un documento per elemento, con i campi convertiti", () => {
  const documents = decodeRunQueryResponse([
    activity("gala", {
      title: { stringValue: "Gran Galà" },
      startDate: { stringValue: "2027-01-16T16:00:00.000Z" },
      year: { integerValue: "2027" },
      isPublic: { booleanValue: true },
      isVisible: { booleanValue: true },
      status: { stringValue: "registrations_open" },
      maxParticipants: { nullValue: null },
      campPublicCommunications: { arrayValue: {} },
    }),
    activity("bozza", { title: { stringValue: "Bozza" }, status: { stringValue: "draft" } }),
  ]);

  assert.deepEqual(documents, [
    {
      id: "gala",
      data: {
        title: "Gran Galà",
        startDate: "2027-01-16T16:00:00.000Z",
        year: 2027,
        isPublic: true,
        isVisible: true,
        status: "registrations_open",
        maxParticipants: null,
        campPublicCommunications: [],
      },
    },
    { id: "bozza", data: { title: "Bozza", status: "draft" } },
  ]);
});

test("vuoto vero: il server risponde con il solo readTime", () => {
  assert.deepEqual(decodeRunQueryResponse([{ readTime: "2026-12-30T12:29:23.008016Z" }]), []);
});

test("un errore nella risposta lancia, con il codice", () => {
  assert.throws(
    () =>
      decodeRunQueryResponse([
        { error: { code: 403, message: "Missing or insufficient permissions.", status: "PERMISSION_DENIED" } },
      ]),
    (error) => error instanceof FirestoreRestError && error.status === 403 && /permissions/.test(error.message),
  );
  // Anche dopo documenti validi: una risposta a metà non è un elenco.
  assert.throws(
    () => decodeRunQueryResponse([activity("gala", {}), { error: { code: 503, message: "Unavailable" } }]),
    FirestoreRestError,
  );
});

test("una risposta che non è quella di Firestore non vale come elenco vuoto", () => {
  // Pagina di un portale Wi-Fi, proxy, corpo troncato: non letto, non vuoto.
  for (const payload of [[], {}, null, undefined, "<html></html>", [{}], [null], [{ skippedResults: 1 }], [[]]]) {
    assert.throws(() => decodeRunQueryResponse(payload), FirestoreRestError, JSON.stringify(payload));
  }
});

test("un documento senza nome è un errore", () => {
  assert.throws(() => decodeRunQueryResponse([{ document: { fields: {} } }]), FirestoreRestError);
  assert.throws(() => decodeRunQueryResponse([{ document: "x" }]), FirestoreRestError);
});
