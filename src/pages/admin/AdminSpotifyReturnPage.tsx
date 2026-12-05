import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppLoader } from "@/components/AppLoader";
import { DEFAULT_STAKE_ID } from "@/config/app";
import { PLAYLIST } from "@/copy/momenti";
import { useAuth } from "@/hooks/useAuth";
import { spotifyConnectService } from "@/services/firestore/playlistService";
import {
  readSpotifyReturn,
  safeAdminReturn,
  SPOTIFY_RETURN_KEY,
} from "@/utils/playlistLogic";

type Phase =
  | { kind: "working" }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

/**
 * Ritorno da Spotify (`/admin/spotify`): legge `code` e `state` dall'indirizzo,
 * li toglie subito dalla barra, chiude il collegamento sul server e riporta
 * l'admin dove era partito. L'indirizzo di ritorno è quello salvato prima di
 * partire (o quello che dà il server), mai uno preso dalla query.
 */
export function AdminSpotifyReturnPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const stakeId = session?.profile.stakeId || DEFAULT_STAKE_ID;
  const [phase, setPhase] = useState<Phase>({ kind: "working" });
  const [returnPath, setReturnPath] = useState("/admin");
  // Il codice vale una volta sola: l'effetto non deve ripartire (StrictMode).
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code") ?? "";
    const state = params.get("state") ?? "";
    const denied = params.get("error");
    // Via il codice dalla barra e dalla cronologia, subito.
    window.history.replaceState(null, "", window.location.pathname);
    const saved = readSpotifyReturn(sessionStorage, state, Date.now());
    if (saved) setReturnPath(saved);
    try {
      sessionStorage.removeItem(SPOTIFY_RETURN_KEY);
    } catch {
      // niente: l'indirizzo scade da solo
    }
    if (denied) {
      setPhase({ kind: "cancelled" });
      return;
    }
    if (!code || !state) {
      setPhase({ kind: "failed", message: PLAYLIST.ritornoFallito });
      return;
    }
    void (async () => {
      try {
        const response = await spotifyConnectService.finish(stakeId, code, state);
        const fromServer = safeAdminReturn(
          (response as { returnTo?: unknown }).returnTo,
        );
        // L'esito (collegato o account diverso da confermare) lo mostra il
        // programma: legge lo stato dal server.
        navigate(saved ?? fromServer ?? "/admin", { replace: true });
      } catch {
        setPhase({ kind: "failed", message: PLAYLIST.ritornoFallito });
      }
    })();
  }, [navigate, stakeId]);

  if (phase.kind === "working") return <AppLoader label={PLAYLIST.ritornoInCorso} />;
  return (
    <div className="page">
      <section className="surface-panel" aria-labelledby="spotify-return">
        <h1 id="spotify-return">{PLAYLIST.ritornoTitolo}</h1>
        <p className="notice notice--warning" role="alert">
          {phase.kind === "cancelled" ? PLAYLIST.ritornoAnnullato : phase.message}
        </p>
        <div className="inline-actions">
          <button
            type="button"
            className="button button--primary"
            onClick={() => navigate(returnPath, { replace: true })}
          >
            {PLAYLIST.ritornoTorna}
          </button>
        </div>
      </section>
    </div>
  );
}
