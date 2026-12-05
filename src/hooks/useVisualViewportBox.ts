import { useEffect, type RefObject } from "react";

// Same heuristic as useKeyboardOpen: the keyboard shrinks the visual viewport,
// not the layout one, by more than 150 px (pinch zoom excluded).
export function keyboardShrinksViewport(viewport: VisualViewport, innerHeight: number) {
  return viewport.scale <= 1.01 && innerHeight - viewport.height > 150;
}

// Keyboard open on a phone: a fixed sheet sized on the whole screen ends up
// half under the keyboard, and its list cannot be scrolled until the keyboard
// is dismissed (playlist search, 2026-12-05). While the keyboard is up the
// layer follows the visible area: `data-keyboard` plus --vv-top / --vv-height.
export function useVisualViewportBox(layerRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const layer = layerRef.current;
    const viewport = typeof window === "undefined" ? null : window.visualViewport;
    if (!layer || !viewport) return undefined;

    const update = () => {
      if (keyboardShrinksViewport(viewport, window.innerHeight)) {
        layer.style.setProperty("--vv-top", `${Math.round(viewport.offsetTop)}px`);
        layer.style.setProperty("--vv-height", `${Math.round(viewport.height)}px`);
        layer.dataset.keyboard = "open";
      } else {
        layer.style.removeProperty("--vv-top");
        layer.style.removeProperty("--vv-height");
        delete layer.dataset.keyboard;
      }
    };

    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [layerRef]);
}
