// Lettura dell'elenco pubblico (pali attivi, attività pubblicate) con una
// strada di riserva. Sopra `guardedRead` mette la memoria di sessione, la
// richiesta condivisa fra chi chiede la stessa cosa e l'avviso degli arrivi
// tardivi. Niente alias "@/" negli import: lo carica anche Node (test).
//
// In memoria finisce solo ciò che ha risposto il server: un «non letto» e un
// elenco uscito dalla cache non si conservano mai, così la lettura successiva
// riprova subito.

import {
  defaultReadTimers,
  guardedRead,
  type ReadAttempt,
  type ReadOutcome,
  type ReadSource,
  type ReadTimers,
} from "./guardedRead.ts";
import { readFreshSessionCache, writeSessionCache } from "./sessionCache.ts";

/** Se la strada principale tace per questo tempo, parte la riserva. */
export const PUBLIC_READ_FALLBACK_AFTER_MS = 2000;
/** Oltre questo tempo l'elenco è «non letto» e la pagina propone «Riprova». */
export const PUBLIC_READ_DEADLINE_MS = 8000;
/** Per quanto una strada principale muta fa partire subito la riserva alle letture dopo. */
export const PUBLIC_READ_STALL_MEMORY_MS = 30000;

export type PublicReadOutcome<T> =
  | { status: "read"; value: T; source: ReadSource | "memory" }
  /**
   * Uscito dalla cache del dispositivo, senza conferma del server: può essere
   * solo una parte di ciò che è pubblicato. Con `confirmation` il server sta
   * ancora rispondendo; senza, non ha risposto da nessuna delle due strade.
   */
  | { status: "unconfirmed"; value: T; confirmation?: Promise<PublicReadOutcome<T>> }
  | { status: "unread" };

export interface PublicReadOptions<T> {
  /** Stessa chiave della memoria di sessione letta dalle altre pagine. */
  key: string;
  ttlMs: number;
  primary: () => Promise<ReadAttempt<T>>;
  fallback: (signal: AbortSignal) => Promise<ReadAttempt<T>>;
  isEmpty: (value: T) => boolean;
  fallbackAfterMs?: number;
  deadlineMs?: number;
  onError?: (source: ReadSource, error: unknown) => void;
  timers?: ReadTimers;
}

type LateListener = (key: string) => void;

const inFlight = new Map<string, Promise<PublicReadOutcome<unknown>>>();
// Chiavi già consegnate dalla cache e in attesa del server: chi le chiede nel
// frattempo riceve lo stesso esito e la stessa attesa, senza una gara in più.
const confirming = new Map<string, Promise<PublicReadOutcome<unknown>>>();
const lateListeners = new Set<LateListener>();
// Letture la cui strada principale non ha ancora risposto dopo il tempo di
// attesa: finché ce n'è una, la lettura successiva non aspetta di nuovo e fa
// partire subito anche la riserva (pali e poi attività: un'attesa, non due).
let stalledPrimaries = 0;

/**
 * La strada principale è arrivata dopo l'esito e la memoria ha dati migliori
 * per `key`. Ritorna la funzione che toglie l'ascolto.
 */
export function onPublicReadLate(listener: LateListener) {
  lateListeners.add(listener);

  return () => {
    lateListeners.delete(listener);
  };
}

function notifyLate(key: string) {
  for (const listener of [...lateListeners]) {
    try {
      listener(key);
    } catch {
      // Un ascoltatore rotto non ferma gli altri.
    }
  }
}

export function publicRead<T>(options: PublicReadOptions<T>): Promise<PublicReadOutcome<T>> {
  // Dalla memoria solo ciò che ha risposto il server: le altre pagine ci
  // lasciano anche elenchi usciti dalla cache del dispositivo.
  const cached = readFreshSessionCache<T>(options.key);

  if (cached !== undefined) {
    return Promise.resolve({ status: "read", value: cached, source: "memory" });
  }

  const shared = inFlight.get(options.key) ?? confirming.get(options.key);
  if (shared) {
    return shared as Promise<PublicReadOutcome<T>>;
  }

  const timers = options.timers ?? defaultReadTimers;
  // La strada principale ha finito: ha dato dati del server, oppure ha detto
  // di non averne. Una risposta dalla cache non basta, il server manca ancora.
  let primarySettled = false;
  let countedAsStalled = false;
  let stallTimer: unknown = null;

  function releaseStall() {
    if (!countedAsStalled) {
      return;
    }

    countedAsStalled = false;
    stalledPrimaries -= 1;
    timers.clearTimeout(stallTimer);
  }

  function primaryDone() {
    primarySettled = true;
    releaseStall();
  }

  const request: Promise<PublicReadOutcome<T>> = guardedRead<T>({
    primary: async () => {
      let attempt: ReadAttempt<T>;

      try {
        attempt = await options.primary();
      } catch (error) {
        primaryDone();
        throw error;
      }

      if (attempt.kind === "read" && !attempt.fresh && attempt.server) {
        return { ...attempt, server: attempt.server.finally(primaryDone) };
      }

      primaryDone();
      return attempt;
    },
    fallback: options.fallback,
    fallbackAfterMs:
      stalledPrimaries > 0 ? 0 : (options.fallbackAfterMs ?? PUBLIC_READ_FALLBACK_AFTER_MS),
    deadlineMs: options.deadlineMs ?? PUBLIC_READ_DEADLINE_MS,
    isEmpty: options.isEmpty,
    onError: options.onError,
    timers,
    onFallbackStart: (reason) => {
      if (reason === "timer" && !primarySettled) {
        countedAsStalled = true;
        stalledPrimaries += 1;
        // Una strada che non risponde mai non raddoppia le letture per sempre.
        stallTimer = timers.setTimeout(releaseStall, PUBLIC_READ_STALL_MEMORY_MS);
      }
    },
    onLate: (value, fresh) => {
      // Un arrivo tardivo dalla cache non resta in memoria: chi ascolta rilegge,
      // e la lettura nuova chiede conferma al server.
      if (fresh) {
        writeSessionCache(options.key, options.ttlMs, value, true);
      }

      notifyLate(options.key);
    },
  })
    .then((outcome: ReadOutcome<T>): PublicReadOutcome<T> | Promise<PublicReadOutcome<T>> => {
      if (outcome.status === "read") {
        writeSessionCache(options.key, options.ttlMs, outcome.value, true);
      }

      if (outcome.status !== "unconfirmed" || !outcome.confirmation) {
        return outcome;
      }

      const waiting: Promise<PublicReadOutcome<T>> = Promise.resolve({
        status: "unconfirmed",
        value: outcome.value,
        confirmation: outcome.confirmation.then((settled) => {
          if (confirming.get(options.key) === waiting) {
            confirming.delete(options.key);
          }

          if (settled.status === "read") {
            writeSessionCache(options.key, options.ttlMs, settled.value, true);
          }

          return settled;
        }),
      });

      confirming.set(options.key, waiting as Promise<PublicReadOutcome<unknown>>);
      return waiting;
    })
    .finally(() => {
      inFlight.delete(options.key);
    });

  inFlight.set(options.key, request as Promise<PublicReadOutcome<unknown>>);
  return request;
}

/** Solo per i test: stato condiviso fra una prova e l'altra. */
export function resetPublicReadForTests() {
  inFlight.clear();
  confirming.clear();
  lateListeners.clear();
  stalledPrimaries = 0;
}
