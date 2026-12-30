// `firebase/firestore` ridotto alle letture di services/firestore/cacheFirst.ts:
// ogni prova decide che cosa risponde ciascuna funzione, e `calls` registra chi
// è stata chiamata e con quale query.
export const reads = { calls: [], handlers: {} };

export function resetReads(handlers = {}) {
  reads.calls = [];
  reads.handlers = handlers;
}

function call(name, target) {
  reads.calls.push([name, target]);
  const handler = reads.handlers[name];
  if (!handler) throw new Error(`Lettura non prevista: ${name}`);
  return handler(target);
}

export const getDoc = (target) => call("getDoc", target);
export const getDocFromCache = (target) => call("getDocFromCache", target);
export const getDocFromServer = (target) => call("getDocFromServer", target);
export const getDocs = (target) => call("getDocs", target);
export const getDocsFromCache = (target) => call("getDocsFromCache", target);
export const getDocsFromServer = (target) => call("getDocsFromServer", target);
