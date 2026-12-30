import { useCallback, useMemo } from "react";

import { usePublicStake } from "@/components/publicSite/PublicStakeProvider";
import { useGuardedList } from "@/hooks/useGuardedList";
import { eventsService } from "@/services/firestore/eventsService";
import type { Event } from "@/types";

const NO_EVENTS: Event[] = [];

/**
 * Attività pubblicate del palo scelto, oppure di tutti i pali se non c'è scelta.
 *
 * `loading`: scheletro. `unread`: né i pali né le attività sono arrivati, la
 * pagina propone «Riprova» e non dice mai «nessuna attività». `partial`:
 * l'elenco c'è ma un palo non ha risposto, o il server non ha confermato ciò
 * che era in cache. `provisional`: l'elenco viene dalla cache del dispositivo
 * e il server sta ancora rispondendo; finché dura, una vista senza righe è
 * ancora attesa, non «nessuna attività».
 */
export function usePublishedActivities(stakeId: string) {
  const { stakes, ready, stakesUnread, stakesProvisional, stakesPartial, retryStakes } =
    usePublicStake();
  // «Tutta Italia» è completa solo se lo è anche l'elenco dei pali, e un palo
  // scelto che manca dai pali della cache aspetta che il server lo confermi.
  const needsStakes = !stakeId || !stakes.some((stake) => stake.id === stakeId);
  const stakesOpen = needsStakes && stakesProvisional;
  const stakesMissing = needsStakes && stakesPartial;
  const ids = useMemo(() => {
    if (!ready) {
      return [];
    }

    return stakeId ? [stakeId] : stakes.map((stake) => stake.id);
  }, [ready, stakeId, stakes]);
  const result = useGuardedList(
    ready ? `stakes:${ids.join("|")}` : null,
    () => eventsService.readPublicEventsForStakes(ids),
    NO_EVENTS,
    useMemo(() => eventsService.publicEventsKeys(ids), [ids]),
  );
  const retryEvents = result.retry;
  const retry = useCallback(() => {
    // Quando mancano i pali si rileggono quelli: le attività ripartono da sole.
    if (stakesUnread || stakesMissing) {
      retryStakes();
      return;
    }

    retryEvents();
  }, [retryEvents, retryStakes, stakesMissing, stakesUnread]);

  return {
    events: result.data,
    loading: !stakesUnread && (!ready || result.phase === "loading"),
    unread: stakesUnread || (ready && result.phase === "unread"),
    partial: ready && (result.partial || stakesMissing),
    provisional: ready && (result.provisional || stakesOpen),
    retry,
  };
}
