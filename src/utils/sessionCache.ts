// Cache in memoria con TTL per dati quasi-statici (lista pali, profilo
// organizzazione, attività pubbliche). Firestore esegue le get sempre
// server-first quando è online: senza questa cache ogni navigazione SPA
// ripaga la stessa query. La cache vive per la sessione della tab.

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
  /** Il valore viene dal server, non dalla cache del dispositivo. */
  fresh: boolean;
}

const store = new Map<string, CacheEntry<unknown>>();
const pending = new Map<string, Promise<unknown>>();

export async function cachedFetch<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const cached = store.get(key);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.value as T;
  }

  // Dedupa richieste concorrenti per la stessa chiave (es. due componenti
  // della stessa pagina che chiedono entrambi la lista pali).
  const inFlight = pending.get(key);
  if (inFlight) {
    return inFlight as Promise<T>;
  }

  const request = loader()
    .then((value) => {
      store.set(key, { value, expiresAt: Date.now() + ttlMs, fresh: false });
      return value;
    })
    .finally(() => {
      pending.delete(key);
    });

  pending.set(key, request);
  return request;
}

/** Valore ancora valido in memoria, oppure `undefined`. Non avvia letture. */
export function readSessionCache<T>(key: string): T | undefined {
  const cached = store.get(key);

  return cached && cached.expiresAt > Date.now() ? (cached.value as T) : undefined;
}

/**
 * Come `readSessionCache`, ma solo se il valore è stato letto dal server: un
 * elenco uscito dalla cache del dispositivo può essere solo una parte di
 * quello pubblicato, e chi deve dire «non c'è niente» non può fidarsene.
 */
export function readFreshSessionCache<T>(key: string): T | undefined {
  const cached = store.get(key);

  return cached && cached.fresh && cached.expiresAt > Date.now() ? (cached.value as T) : undefined;
}

/** `fresh`: il valore viene dal server, non dalla cache del dispositivo. */
export function writeSessionCache<T>(key: string, ttlMs: number, value: T, fresh = false) {
  store.set(key, { value, expiresAt: Date.now() + ttlMs, fresh });
}

/**
 * Come `cachedFetch`, ma il loader dice anche se il valore è confermato: uno
 * non confermato (elenco vuoto uscito dalla cache o da un tempo scaduto) torna
 * a chi lo ha chiesto e non resta in memoria, così la lettura dopo riprova.
 * `fresh` dice se il valore viene dal server (vedi `readFreshSessionCache`).
 */
export async function cachedFetchConfirmed<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<{ value: T; confirmed: boolean; fresh?: boolean }>,
): Promise<T> {
  const cached = readSessionCache<T>(key);

  if (cached !== undefined) {
    return cached;
  }

  const inFlight = pending.get(key);
  if (inFlight) {
    return inFlight as Promise<T>;
  }

  const request = loader()
    .then(({ value, confirmed, fresh }) => {
      if (confirmed) {
        writeSessionCache(key, ttlMs, value, fresh === true);
      }

      return value;
    })
    .finally(() => {
      pending.delete(key);
    });

  pending.set(key, request);
  return request;
}

export function invalidateCache(prefix: string) {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
}
