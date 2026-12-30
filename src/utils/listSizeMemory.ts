// Quante righe aveva un elenco l'ultima volta che è stato letto. Lo scheletro
// ne mostra altrettante, così quando l'elenco arriva la pagina sotto non salta.
// In memoria resta solo un numero per elenco: nessun dato delle attività.

export type ListSizeStorage = Pick<Storage, "getItem" | "setItem">;

export interface ListSizeBounds {
  /** Righe dello scheletro alla prima visita, quando non c'è ricordo. */
  fallback: number;
  /** Oltre queste lo scheletro uscirebbe comunque dallo schermo. */
  max: number;
}

const KEY_PREFIX = "gugd:list-size:";

/** `localStorage` del browser, o `null` dove non c'è o è vietato. */
export function browserListSizeStorage(): ListSizeStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Righe da disegnare nello scheletro: quelle dell'ultima lettura, fra 1 e
 * `max`. Un elenco che l'ultima volta era vuoto prende una riga, lo spazio del
 * messaggio «nessuna attività».
 */
export function expectedListSize(
  storage: ListSizeStorage | null,
  key: string | null,
  bounds: ListSizeBounds,
): number {
  const remembered = readSize(storage, key);
  const size = remembered === null ? bounds.fallback : remembered;

  return Math.min(Math.max(size, 1), Math.max(bounds.max, 1));
}

/** Da chiamare solo con un elenco letto davvero, mai con un «non letto». */
export function rememberListSize(
  storage: ListSizeStorage | null,
  key: string | null,
  size: number,
): void {
  if (!storage || !key || !Number.isInteger(size) || size < 0) {
    return;
  }

  try {
    const value = String(size);

    if (storage.getItem(KEY_PREFIX + key) !== value) {
      storage.setItem(KEY_PREFIX + key, value);
    }
  } catch {
    // Spazio finito o navigazione privata: lo scheletro userà il numero di base.
  }
}

function readSize(storage: ListSizeStorage | null, key: string | null): number | null {
  if (!storage || !key) {
    return null;
  }

  try {
    const raw = storage.getItem(KEY_PREFIX + key);

    return raw !== null && /^\d{1,4}$/.test(raw) ? Number(raw) : null;
  } catch {
    return null;
  }
}
