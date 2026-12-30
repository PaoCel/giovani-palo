// Orologio a mano per i moduli che accettano `timers` (utils/guardedRead.ts,
// utils/publicRead.ts): il tempo avanza solo con `advance`, così una prova sul
// «dopo due secondi» non aspetta due secondi.

export function createManualClock() {
  let now = 0;
  let nextHandle = 1;
  const pending = new Map();

  return {
    timers: {
      setTimeout(callback, delayMs) {
        const handle = nextHandle++;
        pending.set(handle, { at: now + delayMs, callback });
        return handle;
      },
      clearTimeout(handle) {
        pending.delete(handle);
      },
    },
    now: () => now,
    pending: () => pending.size,
    /** Avanza di `ms` e chiama, in ordine di scadenza, i timer scaduti. */
    async advance(ms) {
      const target = now + ms;

      for (;;) {
        const due = [...pending.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort((left, right) => left[1].at - right[1].at)[0];

        if (!due) {
          break;
        }

        pending.delete(due[0]);
        now = due[1].at;
        due[1].callback();
        await settle();
      }

      now = target;
      await settle();
    },
  };
}

/** Lascia girare le promesse già risolte. */
export function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
