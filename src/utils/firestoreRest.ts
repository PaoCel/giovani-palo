// Formato REST di Firestore (`runQuery`), senza SDK: costruisce la richiesta e
// riporta i documenti alla stessa forma di `snapshot.data()`, così la strada
// di riserva passa dalla stessa mappatura della strada principale.
// Lo prova tests/firestoreRest.test.mjs.

export interface RestDocument {
  id: string;
  data: Record<string, unknown>;
}

/** Filtri di uguaglianza, in AND. Gli stessi campi e valori della query dell'SDK. */
export type EqualityFilters = readonly (readonly [field: string, value: boolean | string])[];

export interface RestDecodeOptions {
  /**
   * Un timestamp non è una stringa nemmeno nell'SDK (`Timestamp`): chi mappa
   * controlla `typeof === "string"` e deve vedere lo stesso tipo sulle due strade.
   */
  timestamp?: (iso: string) => unknown;
}

export class FirestoreRestError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "FirestoreRestError";
    this.status = status;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeValue(value: boolean | string) {
  return typeof value === "boolean" ? { booleanValue: value } : { stringValue: value };
}

export function buildRunQueryBody(collectionId: string, filters: EqualityFilters) {
  const fieldFilters = filters.map(([field, value]) => ({
    fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: encodeValue(value) },
  }));

  return {
    structuredQuery: {
      from: [{ collectionId }],
      ...(fieldFilters.length === 0
        ? {}
        : {
            where:
              fieldFilters.length === 1
                ? fieldFilters[0]
                : { compositeFilter: { op: "AND", filters: fieldFilters } },
          }),
    },
  };
}

function decodeNumber(value: unknown) {
  // I numeri non finiti arrivano come stringa ("NaN", "Infinity", "-Infinity").
  return typeof value === "number" ? value : Number(value);
}

export function decodeRestValue(value: unknown, options: RestDecodeOptions = {}): unknown {
  if (!isRecord(value)) {
    throw new FirestoreRestError("Valore Firestore non riconosciuto.");
  }

  if ("nullValue" in value) {
    return null;
  }

  if ("booleanValue" in value) {
    return value.booleanValue === true;
  }

  if ("stringValue" in value) {
    return String(value.stringValue);
  }

  if ("integerValue" in value) {
    return Number(value.integerValue);
  }

  if ("doubleValue" in value) {
    return decodeNumber(value.doubleValue);
  }

  if ("timestampValue" in value) {
    const iso = String(value.timestampValue);
    return options.timestamp ? options.timestamp(iso) : new Date(iso);
  }

  if ("mapValue" in value) {
    return decodeRestFields(isRecord(value.mapValue) ? value.mapValue.fields : undefined, options);
  }

  if ("arrayValue" in value) {
    const values = isRecord(value.arrayValue) ? value.arrayValue.values : undefined;
    return Array.isArray(values) ? values.map((item) => decodeRestValue(item, options)) : [];
  }

  // Riferimenti e byte nell'SDK sono oggetti: qui restano oggetti, mai stringhe.
  if ("referenceValue" in value) {
    return { referencePath: String(value.referenceValue) };
  }

  if ("geoPointValue" in value) {
    const point = isRecord(value.geoPointValue) ? value.geoPointValue : {};
    return { latitude: Number(point.latitude ?? 0), longitude: Number(point.longitude ?? 0) };
  }

  if ("bytesValue" in value) {
    return { base64: String(value.bytesValue) };
  }

  throw new FirestoreRestError("Valore Firestore non riconosciuto.");
}

/** Un documento senza campi arriva senza `fields`. */
export function decodeRestFields(
  fields: unknown,
  options: RestDecodeOptions = {},
): Record<string, unknown> {
  if (fields === undefined || fields === null) {
    return {};
  }

  if (!isRecord(fields)) {
    throw new FirestoreRestError("Campi del documento non riconosciuti.");
  }

  const data: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(fields)) {
    data[key] = decodeRestValue(value, options);
  }

  return data;
}

/** `projects/p/databases/(default)/documents/stakes/roma-est` diventa `roma-est`. */
export function documentIdFromName(name: string) {
  const id = name.slice(name.lastIndexOf("/") + 1);

  if (!id) {
    throw new FirestoreRestError("Nome del documento non riconosciuto.");
  }

  return id;
}

/**
 * Risposta di `runQuery`: un elemento per documento, oppure un solo elemento
 * con `readTime` quando la query non trova niente. Qualunque altra forma (una
 * pagina di errore, un elenco senza `readTime`, un elemento `error`) lancia:
 * un vuoto si accetta solo se il server lo dichiara.
 */
export function decodeRunQueryResponse(
  payload: unknown,
  options: RestDecodeOptions = {},
): RestDocument[] {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new FirestoreRestError("Risposta di Firestore non riconosciuta.");
  }

  const documents: RestDocument[] = [];

  for (const item of payload) {
    if (!isRecord(item)) {
      throw new FirestoreRestError("Risposta di Firestore non riconosciuta.");
    }

    if ("error" in item) {
      const error = isRecord(item.error) ? item.error : {};
      throw new FirestoreRestError(
        typeof error.message === "string" ? error.message : "Errore di Firestore.",
        typeof error.code === "number" ? error.code : null,
      );
    }

    if (item.document === undefined) {
      if (typeof item.readTime !== "string") {
        throw new FirestoreRestError("Risposta di Firestore non riconosciuta.");
      }

      continue;
    }

    if (!isRecord(item.document) || typeof item.document.name !== "string") {
      throw new FirestoreRestError("Documento di Firestore non riconosciuto.");
    }

    documents.push({
      id: documentIdFromName(item.document.name),
      data: decodeRestFields(item.document.fields, options),
    });
  }

  return documents;
}
