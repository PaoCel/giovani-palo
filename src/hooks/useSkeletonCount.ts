import { useEffect } from "react";

import {
  browserListSizeStorage,
  expectedListSize,
  rememberListSize,
  type ListSizeBounds,
} from "@/utils/listSizeMemory";

/**
 * Righe dello scheletro per un elenco: quante ne aveva all'ultima lettura.
 * `key` nullo = vista di cui non si tiene il conto (filtri attivi);
 * `size` nullo = elenco non letto (in attesa, non riuscito o parziale).
 */
export function useSkeletonCount(key: string | null, size: number | null, bounds: ListSizeBounds) {
  useEffect(() => {
    if (size !== null) {
      rememberListSize(browserListSizeStorage(), key, size);
    }
  }, [key, size]);

  return expectedListSize(browserListSizeStorage(), key, bounds);
}
