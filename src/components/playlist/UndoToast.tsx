import { useEffect, useRef, useState } from "react";
import { PLAYLIST } from "@/copy/momenti";

export interface UndoToastState {
  id: number;
  message: string;
  kind: "undo" | "error" | "info";
  /** Funzione di "Annulla" già legata alla ricevuta di quell'azione. */
  undo?: () => void;
}

const VISIBLE_MS = 8000;

/**
 * Avviso di 8 secondi con "Annulla". Il conto si ferma finché ci sono sopra il
 * puntatore o il focus. `inline` lo mette dentro il foglio aperto (la pagina
 * sotto è inerte), altrimenti resta fisso in basso.
 */
export function UndoToast({
  toast,
  busy,
  inline = false,
  onDismiss,
}: {
  toast: UndoToastState | null;
  busy: boolean;
  inline?: boolean;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const remaining = useRef(VISIBLE_MS);
  useEffect(() => {
    remaining.current = VISIBLE_MS;
    setPaused(false);
  }, [toast?.id]);
  useEffect(() => {
    if (!toast || paused || busy) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(onDismiss, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(
        1500,
        remaining.current - (Date.now() - startedAt),
      );
    };
  }, [toast, paused, busy, onDismiss]);
  return (
    <div
      className={`pl-toast-region${inline ? " pl-toast-region--inline" : ""}`}
      role="status"
      aria-live="polite"
    >
      {toast ? (
        <div
          className={`pl-toast pl-toast--${toast.kind}`}
          key={toast.id}
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node))
              setPaused(false);
          }}
        >
          <p className="pl-toast__text">{toast.message}</p>
          {toast.undo ? (
            <button
              className="pl-toast__action"
              type="button"
              disabled={busy}
              onClick={toast.undo}
            >
              {PLAYLIST.annullaAzione}
            </button>
          ) : null}
          <button
            className="pl-toast__close"
            type="button"
            aria-label={PLAYLIST.chiudiAvviso}
            onClick={onDismiss}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
