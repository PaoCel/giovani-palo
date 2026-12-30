// Firestore finto per l'elenco pubblico: gli stessi documenti risponde sia
// all'SDK (`getDocsCacheFirst`) sia alla richiesta REST (`fetch` di runQuery),
// ognuno applicando i filtri che riceve davvero. Così i servizi veri girano
// senza rete e senza Firebase.
//
// Comportamento per percorso ("stakes", "stakes/x/activities", "events"):
//  sdk:  "server" (base), "cache", "empty-cache", "silent", "down", una funzione
//  rest: "server" (base), "down", "silent"
//
// `cache[percorso]` sono i documenti rimasti nella cache del dispositivo da una
// visita: se la query ne trova, home e catalogo li ricevono subito e la
// risposta del server arriva a parte (`sdk`: "server", "silent", "down" o una
// funzione). Senza, la lettura è quella di sempre.

export const world = {
  docs: {},
  cache: {},
  sdk: {},
  rest: {},
  sdkQueries: [],
  restQueries: [],
  signals: [],
};

export function resetWorld() {
  Object.assign(world, { docs: {}, cache: {}, sdk: {}, rest: {}, sdkQueries: [], restQueries: [], signals: [] });
}

export class Timestamp {
  constructor(iso) {
    this.iso = iso;
  }
  static fromDate(date) {
    return new Timestamp(date.toISOString());
  }
}

const matchingIn = (source, path, filters) =>
  Object.entries(source[path] ?? {}).filter(([, data]) => filters.every(([field, value]) => data[field] === value));
const matching = (path, filters) => matchingIn(world.docs, path, filters);

export function snapshotOf(entries, fromCache = false) {
  return {
    empty: entries.length === 0,
    metadata: { fromCache },
    docs: entries.map(([id, data]) => ({ id, data: () => data })),
  };
}

// firebase/firestore
const join = (parts) => parts.filter((part) => typeof part === "string").join("/");
export const collection = (...parts) => ({ path: join(parts), filters: [] });
export const doc = (...parts) => ({ path: join(parts) });
export const where = (field, operator, value) => ({ field, operator, value });
export const query = (reference, ...constraints) => ({
  path: reference.path,
  filters: constraints.map((constraint) => [constraint.field, constraint.value]),
});
const unused = () => {
  throw new Error("Non usato dall'elenco pubblico");
};
export const collectionGroup = unused;
export const deleteDoc = unused;
export const getDoc = unused;
export const getDocFromServer = unused;
export const getDocs = unused;
export const runTransaction = unused;
export const setDoc = unused;
export const updateDoc = unused;
export const writeBatch = unused;

// @/services/firestore/cacheFirst
export async function getDocsCacheFirst(target) {
  world.sdkQueries.push({ path: target.path, filters: target.filters });
  const mode = world.sdk[target.path] ?? "server";
  if (typeof mode === "function") return mode(matching(target.path, target.filters));
  if (mode === "silent") return new Promise(() => {});
  if (mode === "down") throw Object.assign(new Error("client offline"), { code: "unavailable" });
  if (mode === "empty-cache") return snapshotOf([], true);
  return snapshotOf(matching(target.path, target.filters), mode === "cache");
}
// Home e catalogo: prima la cache del dispositivo, poi il server a parte.
export async function getDocsCacheThenServer(target) {
  const cached = matchingIn(world.cache, target.path, target.filters);
  if (cached.length === 0) return { snapshot: await getDocsCacheFirst(target), server: null };
  return { snapshot: snapshotOf(cached, true), server: readFromServer(target) };
}
async function readFromServer(target) {
  world.sdkQueries.push({ path: target.path, filters: target.filters, source: "server" });
  const mode = world.sdk[target.path] ?? "server";
  if (typeof mode === "function") return mode(matching(target.path, target.filters));
  if (mode === "silent") return new Promise(() => {});
  if (mode === "server") return snapshotOf(matching(target.path, target.filters));
  throw Object.assign(new Error("Failed to get documents from server."), { code: "unavailable" });
}
export const getDocCacheFirst = async () => ({ exists: () => false, data: () => undefined });
export const onCacheRevalidated = () => () => {};

// @/services/firebase/app e config
export const db = {};
export const firebaseConfig = { projectId: "demo-elenco", apiKey: "chiave-finta" };
export const useLocalEmulators = false;

// @/config/app
export const DEFAULT_STAKE_ID = "roma-est";
export const DEFAULT_STAKE_NAME = "Palo di Roma Est";
export const LEGACY_DATA_STAKE_ID = "roma-est";
export const LEGACY_DATA_STAKE_NAME = "Palo di Roma Est";

// @/services/firestore/eventFormsService e organizationService
export const eventFormsService = {};
export const organizationService = {};
export const getDefaultEventFormConfig = unused;

// runQuery via REST
function encode(value) {
  if (value === null) return { nullValue: null };
  if (value instanceof Timestamp) return { timestampValue: value.iso };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: encodeFields(value) } };
}
const encodeFields = (data) => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)]));

export async function fakeFetch(url, init) {
  const { pathname } = new URL(url);
  const parent = decodeURIComponent(pathname.split("/documents")[1].replace(/:runQuery$/, "")).slice(1);
  const { from, where: clause } = JSON.parse(init.body).structuredQuery;
  const path = [parent, from[0].collectionId].filter(Boolean).join("/");
  const filters = (clause?.compositeFilter?.filters ?? (clause ? [clause] : [])).map(({ fieldFilter }) => [
    fieldFilter.field.fieldPath,
    Object.values(fieldFilter.value)[0],
  ]);
  world.restQueries.push({ path, filters, credentials: init.credentials });
  world.signals.push(init.signal);
  const mode = world.rest[path] ?? "server";
  if (mode === "down") throw new TypeError("Failed to fetch");
  if (mode === "silent") {
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  }
  const readTime = "2026-12-30T10:00:00Z";
  const found = matching(path, filters).map(([id, data]) => ({
    document: { name: `projects/demo-elenco/databases/(default)/documents/${path}/${id}`, fields: encodeFields(data) },
    readTime,
  }));
  return { ok: true, status: 200, json: async () => (found.length ? found : [{ readTime }]) };
}

export const FIRESTORE_MOCKS = [
  "firebase/firestore",
  "@/services/firebase/app",
  "@/services/firebase/config",
  "@/services/firestore/cacheFirst",
  "@/services/firestore/eventFormsService",
  "@/services/firestore/organizationService",
  "@/config/app",
].map((specifier) => ({ specifier, to: import.meta.url }));

export function activity(title, extra = {}) {
  return {
    title,
    description: "Dati sintetici.",
    status: "registrations_open",
    isPublic: true,
    isVisible: true,
    startDate: "2099-02-20T17:00:00.000Z",
    endDate: "2099-02-20T21:00:00.000Z",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...extra,
  };
}
