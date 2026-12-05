import { useEffect, useState } from "react";

import { keyboardShrinksViewport } from "@/hooks/useVisualViewportBox";

// Tastiera aperta (iOS e Android riducono il visual viewport, non il layout):
// il piede con la CTA torna nel flusso, così non copre il campo attivo e non
// resta a metà schermo sopra la tastiera.
export function useKeyboardOpen() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const viewport = typeof window === "undefined" ? null : window.visualViewport;

    if (!viewport) {
      return;
    }

    const update = () =>
      setOpen(keyboardShrinksViewport(viewport, window.innerHeight));

    update();
    viewport.addEventListener("resize", update);
    return () => viewport.removeEventListener("resize", update);
  }, []);

  return open;
}
