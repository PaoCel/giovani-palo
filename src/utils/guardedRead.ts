// Gara fra due strade di lettura, senza Firebase e senza React (lo prova
// tests/guardedRead.test.mjs).
//
// La strada principale parte subito. La riserva parte solo se la principale
// non ha ancora dato dati del server dopo `fallbackAfterMs`, oppure appena la
// principale dice di non aver letto: quando il server risponde in tempo alla
// principale non c'è nessuna lettura in più.
//
// «Non letto» non è «vuoto»: un elenco vuoto è un dato solo se chi lo legge lo
// ha avuto dal server. Un errore, un tempo scaduto o una cache senza documenti
// sono `unread`, e chi mostra l'elenco deve proporre di riprovare invece di
// dire che non c'è niente.
//
// «Dalla cache» non è «letto»: i documenti rimasti in cache da una visita
// possono essere solo una parte di quelli pubblicati (un'attività aperta dal
// suo link, quelle di settimane fa). Si consegnano subito come `unconfirmed`,
// e la gara continua finché il server non risponde da una delle due strade.

/**
 * Esito di una strada sola. `fresh`: il dato viene dal server, non dalla cache.
 * `server`, solo con `fresh: false`: la stessa lettura chiesta al server dalla
 * stessa strada, per chi ha già risposto dalla cache.
 */
export type ReadAttempt<T> =
  | { kind: "read"; value: T; fresh: boolean; server?: Promise<ReadAttempt<T>> }
  | { kind: "unread" };

export type ReadSource = "primary" | "fallback";

export type ReadOutcome<T> =
  /** Letto dal server. */
  | { status: "read"; value: T; source: ReadSource }
  /**
   * Uscito dalla cache, senza conferma del server. Con `confirmation` il server
   * sta ancora rispondendo: la promessa dice come va a finire (`read`, oppure
   * `unconfirmed` senza altro da aspettare). Senza, non ha risposto nessuno.
   */
  | { status: "unconfirmed"; value: T; confirmation?: Promise<ReadOutcome<T>> }
  | { status: "unread" };

/** Perché parte la riserva: tempo scaduto, oppure la principale non ha letto. */
export type FallbackReason = "timer" | "primary-unread";

export interface ReadTimers {
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface GuardedReadOptions<T> {
  primary: () => Promise<ReadAttempt<T>>;
  /** Il segnale si chiude quando la riserva non serve più o il tempo è finito. */
  fallback: (signal: AbortSignal) => Promise<ReadAttempt<T>>;
  /** Attesa prima di far partire la riserva. Zero: parte insieme alla principale. */
  fallbackAfterMs: number;
  /** Tempo massimo complessivo: oltre, l'esito è «non letto» o «non confermato». */
  deadlineMs: number;
  isEmpty: (value: T) => boolean;
  /**
   * La strada principale è arrivata dopo la fine della gara con dati che la
   * migliorano: dati dopo un «non letto», oppure dati del server (`fresh`) dopo
   * quelli della riserva o dopo un «non confermato». Mai un vuoto al posto di
   * un elenco già mostrato dalla riserva, mai la cache al posto del server.
   */
  onLate?: (value: T, fresh: boolean) => void;
  onFallbackStart?: (reason: FallbackReason) => void;
  /** Errore vero di una strada (non un «non letto» dichiarato): da registrare. */
  onError?: (source: ReadSource, error: unknown) => void;
  timers?: ReadTimers;
}

const UNREAD: ReadAttempt<never> = { kind: "unread" };

export const defaultReadTimers: ReadTimers = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Una strada che lancia un errore non ha letto: non decide mai «vuoto». */
async function attempt<T>(
  run: () => Promise<ReadAttempt<T>>,
  source: ReadSource,
  onError: GuardedReadOptions<T>["onError"],
  silenced: () => boolean,
): Promise<ReadAttempt<T>> {
  try {
    return await run();
  } catch (error) {
    // La riserva chiusa da noi (dato già arrivato, tempo finito) non è un guasto.
    if (!silenced()) {
      onError?.(source, error);
    }

    return UNREAD;
  }
}

export function guardedRead<T>(options: GuardedReadOptions<T>): Promise<ReadOutcome<T>> {
  const timers = options.timers ?? defaultReadTimers;

  return new Promise((resolve) => {
    const controller = new AbortController();
    // Esito con cui la gara è finita: da lì in poi contano solo gli arrivi tardivi.
    let final: ReadOutcome<T> | null = null;
    // Dati della cache già consegnati a chi ha chiesto, in attesa del server.
    let held: { value: T; confirm: (outcome: ReadOutcome<T>) => void } | null = null;
    let primarySettled = false;
    // La principale ha risposto dalla cache e sta ancora chiedendo al server.
    let primaryAsking = false;
    let fallbackState: "idle" | "running" | "settled" = "idle";
    let fallbackTimer: unknown = null;
    let deadlineTimer: unknown = null;

    function close(next: ReadOutcome<T>) {
      if (final) {
        return;
      }

      final = next;
      timers.clearTimeout(fallbackTimer);
      timers.clearTimeout(deadlineTimer);

      if (fallbackState === "running") {
        controller.abort();
      }

      if (held) {
        held.confirm(next);
      } else {
        resolve(next);
      }
    }

    /** Nessuna delle due strade ha (o avrà) una risposta del server. */
    function closeWithoutServer() {
      close(held ? { status: "unconfirmed", value: held.value } : { status: "unread" });
    }

    function late(value: T, fresh: boolean) {
      if (!final) {
        return;
      }

      if (final.status === "unread") {
        options.onLate?.(value, fresh);
        return;
      }

      if (!fresh) {
        return;
      }

      if (final.status === "read") {
        if (final.source !== "fallback") {
          return;
        }

        if (options.isEmpty(value) && !options.isEmpty(final.value)) {
          return;
        }
      }

      options.onLate?.(value, true);
    }

    function startFallback(reason: FallbackReason) {
      if (final || fallbackState !== "idle") {
        return;
      }

      fallbackState = "running";
      timers.clearTimeout(fallbackTimer);
      options.onFallbackStart?.(reason);

      void attempt(
        () => options.fallback(controller.signal),
        "fallback",
        options.onError,
        () => controller.signal.aborted,
      ).then((result) => {
        fallbackState = "settled";

        if (final) {
          return;
        }

        if (result.kind === "read") {
          close({ status: "read", value: result.value, source: "fallback" });
          return;
        }

        // La riserva non ha letto: decide la principale, se non l'ha già fatto.
        if (primarySettled && !primaryAsking) {
          closeWithoutServer();
        }
      });
    }

    /** La principale ha risposto dalla cache: questa è la sua lettura dal server. */
    function followServer(server: Promise<ReadAttempt<T>>) {
      void attempt(
        () => server,
        "primary",
        options.onError,
        // A gara finita con dati del server, un canale che cade non è una notizia.
        () => final?.status === "read",
      ).then((result) => {
        primaryAsking = false;
        const confirmed = result.kind === "read" && result.fresh ? result : null;

        if (final) {
          if (confirmed) {
            late(confirmed.value, true);
          }

          return;
        }

        if (confirmed) {
          close({ status: "read", value: confirmed.value, source: "primary" });
          return;
        }

        if (fallbackState === "settled") {
          closeWithoutServer();
          return;
        }

        // Inutile aspettare il timer: il server ha già detto di no alla principale.
        startFallback("primary-unread");
      });
    }

    void attempt(options.primary, "primary", options.onError, () => false).then((result) => {
      primarySettled = true;

      if (result.kind !== "read") {
        if (final) {
          return;
        }

        if (fallbackState === "settled") {
          closeWithoutServer();
          return;
        }

        // Inutile aspettare il timer: la principale ha già detto di no.
        startFallback("primary-unread");
        return;
      }

      if (result.fresh) {
        if (final) {
          late(result.value, true);
        } else {
          close({ status: "read", value: result.value, source: "primary" });
        }

        return;
      }

      // Dalla cache. A gara finita vale solo come dato dopo un «non letto»; la
      // sua lettura dal server, se c'è, può ancora migliorare l'esito.
      if (final) {
        late(result.value, false);

        if (result.server) {
          followServer(result.server);
        }

        return;
      }

      if (!result.server && fallbackState === "settled") {
        // Solo la cache, e nessuno a cui chiedere conferma.
        close({ status: "unconfirmed", value: result.value });
        return;
      }

      // Chi ha chiesto vede subito i dati della cache; la gara continua, con la
      // riserva ancora armata, finché il server non risponde o il tempo finisce.
      const confirmation = new Promise<ReadOutcome<T>>((confirm) => {
        held = { value: result.value, confirm };
      });
      resolve({ status: "unconfirmed", value: result.value, confirmation });

      if (result.server) {
        primaryAsking = true;
        followServer(result.server);
      } else {
        startFallback("primary-unread");
      }
    });

    if (options.fallbackAfterMs <= 0) {
      startFallback("timer");
    } else {
      fallbackTimer = timers.setTimeout(() => startFallback("timer"), options.fallbackAfterMs);
    }

    deadlineTimer = timers.setTimeout(closeWithoutServer, options.deadlineMs);
  });
}
