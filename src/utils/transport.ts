// Domanda «Ti serve un passaggio per venire?» del modulo d'iscrizione.
// Nessuna dipendenza: la usano il modulo, la vista del dirigente e i test.

export const TRANSPORT_NEEDS_RIDE = "Sì, mi serve un passaggio";
export const TRANSPORT_OWN_WAY = "No, arrivo per conto mio";
export const TRANSPORT_WITH_UNIT = "Mi organizzo con il mio vescovo o presidente di ramo";

export const TRANSPORT_OPTIONS = [TRANSPORT_NEEDS_RIDE, TRANSPORT_OWN_WAY, TRANSPORT_WITH_UNIT] as const;

// Risposte che chiedono a qualcuno di occuparsi dell'arrivo. Comprende le
// voci delle versioni precedenti, che restano sulle iscrizioni già inviate:
// «Da definire» e «Passaggio» (prima del 2026-10), «Non lo so ancora» e
// «Ho bisogno di un passaggio» (fino al 2026-12-05).
const NEEDS_HELP = new Set(
  [
    TRANSPORT_NEEDS_RIDE,
    TRANSPORT_WITH_UNIT,
    "Da definire",
    "Passaggio",
    "Non lo so ancora",
    "Ho bisogno di un passaggio",
  ].map((value) => value.toLowerCase()),
);

/** Vero se l'arrivo va organizzato da qualcuno (o la risposta manca). */
export function transportNeedsHelp(value: unknown): boolean {
  const answer = typeof value === "string" ? value.trim().toLowerCase() : "";
  return !answer || NEEDS_HELP.has(answer);
}
