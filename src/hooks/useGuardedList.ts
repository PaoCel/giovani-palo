import { useCallback, useEffect, useRef, useState } from "react";

import { onCacheRevalidated } from "@/services/firestore/cacheFirst";
import {
  createListReader,
  type ListPhase,
  type ListReadResult,
  type ListReader,
  type ListSnapshot,
} from "@/utils/listReader";
import { onPublicReadLate } from "@/utils/publicRead";

export interface GuardedList<T> {
  data: T;
  phase: ListPhase;
  /** Elenco mostrato ma incompleto: una parte non è stata letta dal server. */
  partial: boolean;
  /** Elenco uscito dalla cache: la risposta del server sta ancora arrivando. */
  provisional: boolean;
  retry: () => void;
}

/**
 * Un elenco pubblico letto con la strada di riserva (utils/publicRead.ts):
 * scheletro mentre arriva, elenco, oppure «non letto» con «Riprova».
 *
 * `readKey` dice cosa si sta leggendo (`null`: non ancora pronto). Quando
 * cambia lo stato vale subito «in caricamento», nello stesso render: nessun
 * lampo dell'elenco di prima o di un elenco vuoto.
 * `watchKeys` sono le chiavi di memoria che questo elenco legge: se la strada
 * principale arriva tardi con dati più nuovi, l'elenco si aggiorna in silenzio.
 */
export function useGuardedList<T>(
  readKey: string | null,
  read: () => Promise<ListReadResult<T>>,
  empty: T,
  watchKeys: readonly string[],
): GuardedList<T> {
  const [snapshot, setSnapshot] = useState<ListSnapshot<T>>({
    key: null,
    phase: "loading",
    data: empty,
    partial: false,
    provisional: false,
  });
  const readerRef = useRef<ListReader<T> | null>(null);
  const readRef = useRef(read);
  const watchRef = useRef(watchKeys);

  useEffect(() => {
    readRef.current = read;
    watchRef.current = watchKeys;
  });

  useEffect(() => {
    const reader = createListReader<T>({
      empty,
      read: () => readRef.current(),
      onChange: setSnapshot,
    });
    readerRef.current = reader;

    // Una lettura cache-first ha scoperto dati diversi sul server: si rilegge
    // senza tornare allo scheletro, come fa useAsyncData.
    const stopRevalidated = onCacheRevalidated(() => reader.refresh());
    const stopLate = onPublicReadLate((key) => {
      if (watchRef.current.includes(key)) {
        reader.refresh();
      }
    });

    // Avviso «Riprova» a schermo e la rete torna, o la scheda torna in primo
    // piano: si riprova da soli, una volta per evento. Senza elenco si riparte
    // dallo scheletro; con un elenco incompleto o non confermato dal server si
    // rilegge lasciando a schermo le righe che ci sono.
    function retryIfIncomplete() {
      if (document.visibilityState === "hidden") {
        return;
      }

      const { phase, partial } = reader.snapshot();

      if (phase === "unread") {
        reader.retry();
      } else if (phase === "ready" && partial) {
        reader.refresh();
      }
    }

    window.addEventListener("online", retryIfIncomplete);
    document.addEventListener("visibilitychange", retryIfIncomplete);

    return () => {
      reader.dispose();
      readerRef.current = null;
      stopRevalidated();
      stopLate();
      window.removeEventListener("online", retryIfIncomplete);
      document.removeEventListener("visibilitychange", retryIfIncomplete);
    };
  }, [empty]);

  useEffect(() => {
    readerRef.current?.load(readKey);
  }, [readKey]);

  const retry = useCallback(() => readerRef.current?.retry(), []);
  const current = readKey !== null && snapshot.key === readKey ? snapshot : null;

  return {
    data: current ? current.data : empty,
    phase: current ? current.phase : "loading",
    partial: current ? current.partial : false,
    provisional: current ? current.provisional : false,
    retry,
  };
}
