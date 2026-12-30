// Strada di riserva per le letture pubbliche: una richiesta REST a Firestore
// (`runQuery`), senza SDK. Non passa da IndexedDB, non aspetta Auth e non usa
// il canale Listen: è la via che resta quando uno dei tre non risponde.
//
// Parte senza credenziali, quindi le rules la trattano da visitatore: legge
// solo ciò che è pubblico, con gli stessi filtri della query dell'SDK.

import { Timestamp } from "firebase/firestore";

import { firebaseConfig, useLocalEmulators } from "@/services/firebase/config";
import {
  FirestoreRestError,
  buildRunQueryBody,
  decodeRunQueryResponse,
  type EqualityFilters,
  type RestDocument,
} from "@/utils/firestoreRest";

function documentsUrl() {
  const path = `/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;

  if (useLocalEmulators) {
    // Stessa porta di connectFirestoreEmulator in services/firebase/app.ts.
    const port = Number(import.meta.env.VITE_EMULATOR_PORT_FIRESTORE);
    return `http://127.0.0.1:${Number.isInteger(port) && port > 0 ? port : 8180}${path}`;
  }

  return `https://firestore.googleapis.com${path}`;
}

/**
 * `parentPath` è il documento che contiene la collection ("/stakes/roma-est"),
 * vuoto per una collection di primo livello.
 */
export async function runPublicQuery(
  parentPath: string,
  collectionId: string,
  filters: EqualityFilters,
  signal: AbortSignal,
): Promise<RestDocument[]> {
  // La chiave web è la stessa che l'SDK manda a ogni richiesta. `text/plain`
  // evita la richiesta di preflight: un giro di rete in meno proprio quando
  // la rete è lenta (Firestore legge comunque il corpo come JSON).
  const url = `${documentsUrl()}${parentPath}:runQuery?key=${encodeURIComponent(firebaseConfig.apiKey)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify(buildRunQueryBody(collectionId, filters)),
    credentials: "omit",
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    throw new FirestoreRestError(`Firestore REST ha risposto ${response.status}.`, response.status);
  }

  return decodeRunQueryResponse(await response.json(), {
    timestamp: (iso) => Timestamp.fromDate(new Date(iso)),
  });
}
