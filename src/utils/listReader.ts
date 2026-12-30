// Stato di un elenco letto dalla rete, senza React (lo prova
// tests/listReader.test.mjs): scheletro, elenco, oppure «non letto».
//
// Due tipi di lettura. Quella «a voce alta» (prima lettura, cambio di chiave,
// «Riprova») mostra lo scheletro e decide sempre come finisce l'attesa. Quella
// silenziosa (dati più nuovi in arrivo) non tocca lo schermo finché non ha
// dati: non riporta allo scheletro e un suo «non letto» non cancella l'elenco.
// Una lettura silenziosa non ferma mai quella a voce alta in corso: è così che
// l'attesa non resta appesa.
//
// Una lettura può arrivare in due tempi: prima i dati della cache del
// dispositivo (`pending`), poi la risposta del server. Nel frattempo l'elenco è
// `provisional`: si mostra, ma chi lo disegna non può ancora dire che cosa
// manca. Se il server non risponde l'elenco resta, segnato `partial`.

export type ListPhase = "loading" | "ready" | "unread";

export interface ListSnapshot<T> {
  /** Chiave a cui appartiene lo stato. `null`: non c'è ancora niente da leggere. */
  key: string | null;
  phase: ListPhase;
  data: T;
  /** Elenco mostrato ma incompleto: una parte non è stata letta dal server. */
  partial: boolean;
  /** Elenco uscito dalla cache: la risposta del server sta ancora arrivando. */
  provisional: boolean;
}

export type ListReadResult<T> =
  | {
      status: "read";
      value: T;
      partial?: boolean;
      /** Dati della cache: la promessa porta la risposta del server, o la sua mancanza. */
      pending?: Promise<ListReadResult<T>>;
    }
  | { status: "unread" };

export interface ListReaderOptions<T> {
  empty: T;
  read: (key: string) => Promise<ListReadResult<T>>;
  onChange: (snapshot: ListSnapshot<T>) => void;
}

export interface ListReader<T> {
  snapshot: () => ListSnapshot<T>;
  /** Cambia cosa si legge. Stessa chiave: non fa niente. */
  load: (key: string | null) => void;
  /** «Riprova»: di nuovo lo scheletro e una lettura nuova. */
  retry: () => void;
  /** Rilegge senza toccare lo schermo finché non arrivano dati. */
  refresh: () => void;
  dispose: () => void;
}

export function createListReader<T>(options: ListReaderOptions<T>): ListReader<T> {
  let state: ListSnapshot<T> = {
    key: null,
    phase: "loading",
    data: options.empty,
    partial: false,
    provisional: false,
  };
  let disposed = false;
  // Cambia a ogni chiave nuova: le letture della chiave di prima non contano più.
  let generation = 0;
  let sequence = 0;
  let loudRun = 0;
  let appliedRun = 0;

  function publish(next: ListSnapshot<T>) {
    state = next;
    options.onChange(next);
  }

  function run(loud: boolean) {
    const key = state.key;

    if (disposed || key === null) {
      return;
    }

    const runGeneration = generation;
    const id = ++sequence;

    if (loud) {
      loudRun = id;
    }

    // `settles`: è la risposta del server attesa da un elenco già consegnato
    // dalla cache in questa stessa lettura.
    const finish = (result: ListReadResult<T>, settles: boolean) => {
      // Un risultato più nuovo è già a schermo, o la chiave è cambiata.
      if (disposed || runGeneration !== generation || id < appliedRun) {
        return;
      }

      if (result.status === "read") {
        const pending = result.pending;
        const confirmed = state.phase === "ready" && !state.provisional && !state.partial;
        // Una rilettura silenziosa non peggiora un elenco che il server ha già
        // confermato: non ci mette la cache, e nemmeno la cache rimasta senza
        // risposta. Aspetta il server e conta solo se risponde.
        const keepsScreen =
          !loud && confirmed && (Boolean(pending) || (settles && result.partial === true));

        if (!keepsScreen) {
          appliedRun = id;
          publish({
            key,
            phase: "ready",
            data: result.value,
            partial: result.partial === true,
            provisional: Boolean(pending),
          });
        }

        pending?.then(
          (next) => finish(next, true),
          () => finish({ status: "unread" }, true),
        );
        return;
      }

      // Il server non ha risposto e a schermo c'è la cache di questa lettura:
      // resta, ma non è più «in arrivo».
      if (settles && id === appliedRun && state.provisional) {
        publish({ ...state, partial: true, provisional: false });
        return;
      }

      // «Non letto» chiude solo l'attesa della lettura a voce alta più recente.
      if (loud && id === loudRun && state.phase === "loading") {
        publish({ key, phase: "unread", data: options.empty, partial: false, provisional: false });
      }
    };

    options.read(key).then(
      (result) => finish(result, false),
      () => finish({ status: "unread" }, false),
    );
  }

  return {
    snapshot: () => state,
    load(key) {
      if (disposed || key === state.key) {
        return;
      }

      generation += 1;
      publish({ key, phase: "loading", data: options.empty, partial: false, provisional: false });
      run(true);
    },
    retry() {
      if (disposed || state.key === null) {
        return;
      }

      publish({
        key: state.key,
        phase: "loading",
        data: options.empty,
        partial: false,
        provisional: false,
      });
      run(true);
    },
    refresh() {
      run(false);
    },
    dispose() {
      disposed = true;
    },
  };
}
