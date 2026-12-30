import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useSearchParams } from "react-router-dom";

import { useGuardedList } from "@/hooks/useGuardedList";
import { stakesService } from "@/services/firestore/stakesService";
import type { StakeSummary } from "@/types";
import type { ListReadResult } from "@/utils/listReader";
import type { PublicReadOutcome } from "@/utils/publicRead";
import { resolvePublicCatalogStakeId } from "@/utils/publicCatalog";
import { getStoredPublicStakeId, storePublicStakeId } from "@/utils/stakeSelection";

interface PublicStakeContextValue {
  stakes: StakeSummary[];
  /** L'elenco dei pali è arrivato. */
  ready: boolean;
  /** L'elenco dei pali non è stato letto: la scelta già fatta resta valida. */
  stakesUnread: boolean;
  /**
   * I pali a schermo vengono dalla cache del dispositivo e il server non li ha
   * confermati: sta ancora rispondendo (`stakesProvisional`), oppure non ha
   * risposto (`stakesPartial`). «Tutta Italia» può non essere tutta.
   */
  stakesProvisional: boolean;
  stakesPartial: boolean;
  retryStakes: () => void;
  /** Stringa vuota: tutta Italia. */
  stakeId: string;
  stakeName: string;
  /** Ricorda la scelta. Su /activities aggiorna anche l'indirizzo. */
  selectStake: (stakeId: string, extraDeletes?: readonly string[]) => void;
}

const PublicStakeContext = createContext<PublicStakeContextValue | null>(null);

const NO_STAKES: StakeSummary[] = [];
const STAKES_WATCH_KEYS = [stakesService.activeStakesKey];

// I pali rimasti in cache bastano per far partire l'elenco: `pending` porta la
// risposta del server, e se non arriva l'elenco dei pali resta `partial`.
function toListResult(outcome: PublicReadOutcome<StakeSummary[]>): ListReadResult<StakeSummary[]> {
  if (outcome.status === "unread") {
    return { status: "unread" };
  }

  if (outcome.status === "read") {
    return { status: "read", value: outcome.value };
  }

  return outcome.confirmation
    ? { status: "read", value: outcome.value, pending: outcome.confirmation.then(toListResult) }
    : { status: "read", value: outcome.value, partial: true };
}

async function readStakes(): Promise<ListReadResult<StakeSummary[]>> {
  return toListResult(await stakesService.readActiveStakes());
}

export function PublicStakeProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    data: stakes,
    phase,
    partial: stakesPartial,
    provisional: stakesProvisional,
    retry: retryStakes,
  } = useGuardedList("stakes", readStakes, NO_STAKES, STAKES_WATCH_KEYS);
  const [override, setOverride] = useState<string | null>(null);
  const ready = phase === "ready";
  const stakesUnread = phase === "unread";
  const onActivities = location.pathname === "/activities";
  const requested = onActivities ? searchParams.get("stake") : null;
  const stored = override ?? getStoredPublicStakeId();
  const activeIds = useMemo(() => stakes.map((stake) => stake.id), [stakes]);
  // Solo il server può dire che il palo scelto non c'è più: se manca da un
  // elenco uscito dalla cache la scelta resta valida e non si cancella.
  const stakesConfirmed = ready && !stakesProvisional && !stakesPartial;
  const stakeId = resolvePublicCatalogStakeId(
    requested,
    stored,
    stakesConfirmed ? activeIds : null,
  );
  const stakeName = stakes.find((stake) => stake.id === stakeId)?.name ?? "";

  // Un palo arrivato dall'indirizzo si ricorda solo quando si sa che esiste:
  // un link sbagliato non deve sostituire il palo già salvato.
  const canRemember = stakesConfirmed || activeIds.includes(stakeId);

  useEffect(() => {
    if (!canRemember || getStoredPublicStakeId() === stakeId) {
      return;
    }

    storePublicStakeId(stakeId);
  }, [canRemember, stakeId]);

  const value = useMemo<PublicStakeContextValue>(
    () => ({
      stakes,
      ready,
      stakesUnread,
      stakesProvisional,
      stakesPartial,
      retryStakes,
      stakeId,
      stakeName,
      selectStake: (nextStakeId, extraDeletes = []) => {
        storePublicStakeId(nextStakeId);
        setOverride(nextStakeId);

        if (location.pathname !== "/activities") {
          return;
        }

        setSearchParams(
          (current) => {
            const next = new URLSearchParams(current);

            if (nextStakeId) {
              next.set("stake", nextStakeId);
            } else {
              next.delete("stake");
            }

            for (const key of extraDeletes) {
              next.delete(key);
            }

            return next;
          },
          { replace: true },
        );
      },
    }),
    [
      location.pathname,
      ready,
      retryStakes,
      setSearchParams,
      stakeId,
      stakeName,
      stakes,
      stakesPartial,
      stakesProvisional,
      stakesUnread,
    ],
  );

  return <PublicStakeContext.Provider value={value}>{children}</PublicStakeContext.Provider>;
}

export function usePublicStake() {
  const value = useContext(PublicStakeContext);

  if (!value) {
    throw new Error("usePublicStake va usato dentro PublicStakeProvider.");
  }

  return value;
}
