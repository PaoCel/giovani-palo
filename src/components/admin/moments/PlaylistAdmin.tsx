import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AppModal } from "@/components/AppModal";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { PlaylistIcon } from "@/components/playlist/PlaylistIcons";
import { SongCover } from "@/components/playlist/SongCover";
import { SpotifyAttribution, SpotifyIcon } from "@/components/playlist/SpotifyMark";
import { UndoToast, type UndoToastState } from "@/components/playlist/UndoToast";
import { MOMENTI, PLAYLIST } from "@/copy/momenti";
import { fillCopy } from "@/copy/parole";
import {
  playlistService,
  spotifyConnectService,
} from "@/services/firestore/playlistService";
import type {
  ActivityMoment,
  PlaylistSourceResponse,
  ManageRequest,
  ManageSong,
  SongSearchResult,
  PlaylistManageView,
  SpotifyConnection,
} from "@/types/moments";
import { getAdminActionError } from "@/utils/adminErrors";
import { formatDateTime } from "@/utils/formatters";
import {
  artistsLine,
  createIntentStore,
  errorReason,
  isUncertainFailure,
  trackUrl,
  inverseSongAction,
  isSpotifyAuthorizeUrl,
  safePlaylistUrl,
  writeSpotifyReturn,
  type SongAdminAction,
} from "@/utils/playlistLogic";
import { useLocalEmulators } from "@/services/firebase/config";
import "@/styles/playlist.css";

// ---------------------------------------------------------------------------
// Collegamento a Spotify
// ---------------------------------------------------------------------------

export function useSpotifyConnection(stakeId: string, enabled = true) {
  const [connection, setConnection] = useState<SpotifyConnection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const response = await spotifyConnectService.status(stakeId);
      if (!mounted.current || mine !== sequence.current) return;
      setConnection(response.connection);
      setError(null);
    } catch (failure) {
      if (!mounted.current || mine !== sequence.current) return;
      setError(getAdminActionError(failure, PLAYLIST.spotifyErroreAvvio));
    } finally {
      if (mounted.current && mine === sequence.current) setLoading(false);
    }
  }, [stakeId]);
  useEffect(() => {
    mounted.current = true;
    if (enabled) void reload();
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [reload, enabled]);
  return { connection, setConnection, error, loading, reload };
}

/** Collega Spotify / Collegato come X · Scollega / Collegamento scaduto. */
export function SpotifyBlock({
  stakeId,
  returnPath,
  state,
  disabled,
}: {
  stakeId: string;
  /** Dove tornare dopo il consenso, per esempio `/admin/events/ID?tab=program`. */
  returnPath: string;
  state: ReturnType<typeof useSpotifyConnection>;
  disabled?: boolean;
}) {
  const { connection, setConnection, error, loading } = state;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const status = connection?.status ?? "none";
  const connected = status === "connected";

  async function connect() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const response = await spotifyConnectService.start(stakeId);
      if (!isSpotifyAuthorizeUrl(response.authorizeUrl, useLocalEmulators))
        throw new Error(PLAYLIST.spotifyErroreAvvio);
      writeSpotifyReturn(sessionStorage, response.state, returnPath, Date.now());
      window.location.assign(response.authorizeUrl);
    } catch (failure) {
      setProblem(getAdminActionError(failure, PLAYLIST.spotifyErroreAvvio));
      setBusy(false);
    }
  }
  async function run(
    call: () => Promise<{ connection: SpotifyConnection }>,
  ) {
    setBusy(true);
    setProblem(null);
    try {
      setConnection((await call()).connection);
      setConfirmDisconnect(false);
    } catch (failure) {
      setProblem(getAdminActionError(failure, MOMENTI.erroreAzione));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="pl-admin__box" aria-label={PLAYLIST.spotifyTitolo}>
      <div className="pl-admin__row">
        <div>
          <SpotifyAttribution tone="black" label="" />
          <p className="moments-hint">
            {loading
              ? PLAYLIST.spotifyCaricamento
              : connected
                ? fillCopy(PLAYLIST.spotifyCollegatoCome, {
                    nome: connection?.accountName ?? "",
                  })
                : status === "expired"
                  ? PLAYLIST.spotifyScaduto
                  : status === "disconnected"
                    ? PLAYLIST.spotifyScollegato
                    : PLAYLIST.spotifyCollegaPerPubblicare}
          </p>
        </div>
        {!loading && connected ? (
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={busy || disabled}
            onClick={() => setConfirmDisconnect(true)}
          >
            {PLAYLIST.spotifyScollega}
          </button>
        ) : !loading ? (
          <button
            type="button"
            className="button button--primary button--small"
            disabled={busy || disabled}
            onClick={() => void connect()}
          >
            {busy
              ? PLAYLIST.spotifyReindirizzo
              : status === "expired" || status === "disconnected"
                ? PLAYLIST.spotifyRicollega
                : PLAYLIST.spotifyCollega}
          </button>
        ) : null}
      </div>
      {connected && connection?.expiryWarning && connection.expiresAt ? (
        <p className="notice notice--warning" role="status">
          {fillCopy(PLAYLIST.spotifyScadenzaVicina, {
            data: formatDateTime(connection.expiresAt),
          })}
        </p>
      ) : null}
      {connected ? (
        <p className="moments-hint">{PLAYLIST.spotifyGestioneNota}</p>
      ) : null}
      {error || problem ? (
        <p className="notice notice--warning" role="alert">
          {problem ?? error}
        </p>
      ) : null}
      {confirmDisconnect ? (
        <ConfirmSheet
          title={PLAYLIST.spotifyScollegaTitolo}
          body={PLAYLIST.spotifyScollegaCorpo}
          cancelLabel={PLAYLIST.spotifyTieni}
          confirmLabel={PLAYLIST.spotifyScollegaConferma}
          tone="danger"
          busy={busy}
          error={problem}
          onCancel={() => {
            if (!busy) setConfirmDisconnect(false);
          }}
          onConfirm={() => void run(() => spotifyConnectService.disconnect(stakeId))}
        />
      ) : null}
      {connection?.candidate ? (
        <ConfirmSheet
          title={PLAYLIST.candidatoTitolo}
          body={
            connection.accountName
              ? fillCopy(PLAYLIST.candidatoCorpo, {
                  nuovo: connection.candidate.accountName,
                  vecchio: connection.accountName,
                })
              : fillCopy(PLAYLIST.candidatoCorpoSenzaNome, {
                  nuovo: connection.candidate.accountName,
                })
          }
          cancelLabel={MOMENTI.annulla}
          confirmLabel={PLAYLIST.sostituisci}
          busy={busy}
          error={problem}
          onCancel={() => {
            if (!busy)
              void run(() => spotifyConnectService.cancelCandidate(stakeId));
          }}
          onConfirm={() =>
            void run(() => spotifyConnectService.confirmCandidate(stakeId))
          }
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Playlist su Spotify: nuova (creata dal sito) o una che l'account ha già
// ---------------------------------------------------------------------------

const SOURCE_ERRORS: Record<string, string> = {
  invalid_link: PLAYLIST.erroreLinkPlaylist,
  playlist_not_found: PLAYLIST.errorePlaylistNonTrovata,
  playlist_not_owned: PLAYLIST.errorePlaylistNonTua,
  spotify_not_connected: PLAYLIST.collegaPerPlaylistEsistente,
  spotify_expired: PLAYLIST.spotifyRicollega,
  busy: PLAYLIST.erroreOccupato,
};

/**
 * Nell'editor del momento playlist, sotto "Canzoni a testa". Agisce subito sul
 * momento salvato (non aspetta "Salva"): `onChanged` riceve la revisione nuova,
 * che l'editor usa come expectedRevision del salvataggio dopo.
 */
export function PlaylistSourceBlock({
  stakeId,
  activityId,
  moment,
  revision,
  connected,
  disabled,
  onChanged,
  onFailed,
}: {
  stakeId: string;
  activityId: string;
  /** null finché il momento non è salvato. */
  moment: ActivityMoment | null;
  revision: number | null;
  connected: boolean;
  disabled?: boolean;
  onChanged: (result: PlaylistSourceResponse) => void;
  /** Dopo ogni errore: il server può aver già cambiato il momento, va riletto. */
  onFailed: () => void;
}) {
  const linked = moment?.playlist?.source === "existing" && moment.playlist.hasPlaylist;
  const [mode, setMode] = useState<"new" | "existing">(linked ? "existing" : "new");
  // Il momento riletto dal server decide: collegata o no.
  useEffect(() => {
    setMode(linked ? "existing" : "new");
  }, [linked]);
  const [editing, setEditing] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmNew, setConfirmNew] = useState(false);
  const intents = useRef(createIntentStore(() => crypto.randomUUID()));
  const fieldId = useId();
  const errorId = useId();

  async function run(
    key: string,
    call: (requestId: string) => Promise<PlaylistSourceResponse>,
  ) {
    if (busy || !moment || revision === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await call(intents.current.idFor(key));
      intents.current.settle(key);
      onChanged(result);
      setMode(result.source === "existing" ? "existing" : "new");
      setEditing(false);
      setConfirmNew(false);
      setLink("");
    } catch (failure) {
      const code = String((failure as { code?: string }).code ?? "");
      if (!isUncertainFailure(code)) intents.current.settle(key);
      setProblem(
        SOURCE_ERRORS[errorReason(failure)] ??
          (code.includes("aborted")
            ? MOMENTI.conflittoStato
            : getAdminActionError(failure, MOMENTI.erroreAzione)),
      );
      onFailed();
    } finally {
      setBusy(false);
    }
  }
  function linkExisting() {
    const text = link.trim();
    if (!moment || revision === null || !text) {
      setProblem(PLAYLIST.erroreLinkPlaylist);
      return;
    }
    void run(`existing|${moment.id}|${text}`, (requestId) =>
      playlistService.useExistingPlaylist(stakeId, activityId, moment.id, text, revision, requestId),
    );
  }
  function switchToNew() {
    if (!moment || revision === null) return;
    void run(`new|${moment.id}`, (requestId) =>
      playlistService.useNewPlaylist(stakeId, activityId, moment.id, revision, requestId),
    );
  }
  const off = disabled || busy;
  const linkField = (
    <div className="field">
      <label className="field__label" htmlFor={fieldId}>
        {PLAYLIST.linkPlaylist}
      </label>
      <div className="pl-admin__row">
        <input
          id={fieldId}
          className="input"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://open.spotify.com/playlist/..."
          value={link}
          disabled={off || !connected || !moment}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
          onChange={(event) => {
            setLink(event.target.value);
            setProblem(null);
          }}
          onKeyDown={(event) => {
            // Il campo sta nel modulo del momento: Invio usa il link, non salva.
            if (event.key === "Enter") {
              event.preventDefault();
              linkExisting();
            }
          }}
        />
        <button
          type="button"
          className="button button--primary button--small"
          disabled={off || !connected || !moment || !link.trim()}
          onClick={linkExisting}
        >
          {busy ? MOMENTI.salvataggio : PLAYLIST.usaQuestaPlaylist}
        </button>
      </div>
    </div>
  );

  return (
    <section className="pl-admin__box" aria-label={PLAYLIST.playlistSuSpotify}>
      <strong>{PLAYLIST.playlistSuSpotify}</strong>
      {linked ? (
        <>
          <div className="pl-admin__row">
            <div>
              <SpotifyAttribution tone="black" label="" />
              <p className="pl-manage-row__title">{moment?.playlist?.existingName || PLAYLIST.unaCheHaiGia}</p>
            </div>
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={off}
              onClick={() => {
                setEditing((value) => !value);
                setProblem(null);
              }}
              aria-expanded={editing}
            >
              {PLAYLIST.cambiaPlaylist}
            </button>
            <button
              type="button"
              className="button button--ghost button--small"
              disabled={off}
              onClick={() => {
                setConfirmNew(true);
                setProblem(null);
              }}
            >
              {PLAYLIST.usaUnaNuova}
            </button>
          </div>
          {editing ? linkField : null}
        </>
      ) : (
        <>
          <div className="moments-options">
            <button
              type="button"
              className="moments-choice"
              aria-pressed={mode === "new"}
              disabled={off}
              onClick={() => {
                setMode("new");
                setProblem(null);
              }}
            >
              <strong>{PLAYLIST.nuovaPlaylist}</strong>
              <span>
                {!moment || moment.status === "draft"
                  ? PLAYLIST.nuovaPlaylistAiuto
                  : moment.playlist?.hasPlaylist
                    ? PLAYLIST.nuovaPlaylistCreata
                    : PLAYLIST.nuovaPlaylistDaCreare}
              </span>
            </button>
            <button
              type="button"
              className="moments-choice"
              aria-pressed={mode === "existing"}
              disabled={off || !moment}
              onClick={() => {
                setMode("existing");
                setProblem(null);
              }}
            >
              <strong>{PLAYLIST.unaCheHaiGia}</strong>
              <span>{PLAYLIST.unaCheHaiGiaAiuto}</span>
            </button>
          </div>
          {!moment ? (
            <p className="moments-hint">{PLAYLIST.salvaPerPlaylistEsistente}</p>
          ) : mode === "existing" ? (
            <>
              {!connected ? <p className="moments-hint">{PLAYLIST.collegaPerPlaylistEsistente}</p> : null}
              {linkField}
            </>
          ) : moment.status !== "draft" && !moment.playlist?.hasPlaylist ? (
            // Momento pubblicato rimasto senza playlist (creazione interrotta):
            // si riprende la creazione.
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={off || !connected}
              onClick={switchToNew}
            >
              {busy ? MOMENTI.salvataggio : PLAYLIST.ritornoRiprova}
            </button>
          ) : null}
        </>
      )}
      {problem && !confirmNew ? (
        <p id={errorId} className="notice notice--warning" role="alert">
          {problem}
        </p>
      ) : null}
      {confirmNew ? (
        <ConfirmSheet
          title={PLAYLIST.usaUnaNuovaTitolo}
          body={PLAYLIST.usaUnaNuovaCorpo}
          cancelLabel={PLAYLIST.tieniQuestaPlaylist}
          confirmLabel={PLAYLIST.usaUnaNuova}
          busy={busy}
          error={problem}
          onCancel={() => {
            if (!busy) setConfirmNew(false);
          }}
          onConfirm={switchToNew}
        />
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Gestisci: quattro schede
// ---------------------------------------------------------------------------

type Tab = "playlist" | "pending" | "rejected" | "removed";

export function PlaylistManageModal({
  stakeId,
  activityId,
  moment,
  returnPath,
  onClose,
}: {
  stakeId: string;
  activityId: string;
  moment: ActivityMoment;
  returnPath: string;
  onClose: () => void;
}) {
  const [view, setView] = useState<PlaylistManageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("playlist");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const [match, setMatch] = useState<ManageRequest | null>(null);
  const mounted = useRef(true);
  const sequence = useRef(0);
  const working = useRef(false);
  const toastId = useRef(0);
  const connectionState = useSpotifyConnection(stakeId);
  const intents = useRef(createIntentStore(() => crypto.randomUUID()));
  // La vista di gestione non porta la revisione del momento: si tiene l'ultima
  // nota (la ricreazione la fa salire di uno sul server).
  // La vista di gestione (riletta dopo ogni azione) porta la revisione vera del
  // momento; la prop del padre può essere vecchia.
  const knownRevision = useRef(moment.revision);
  const latestRevision = Math.max(moment.revision, view?.momentRevision ?? 0);
  if (latestRevision > knownRevision.current)
    knownRevision.current = latestRevision;

  const load = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const next = await playlistService.manage(stakeId, activityId, moment.id);
      if (!mounted.current || mine !== sequence.current) return;
      setView(next);
      setError(null);
    } catch (failure) {
      if (mounted.current && mine === sequence.current)
        setError(getAdminActionError(failure, PLAYLIST.erroreCaricaGestione));
    }
  }, [stakeId, activityId, moment.id]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, [load]);

  // Il worker allinea Spotify qualche secondo dopo l'azione: finché resta
  // qualcosa da sincronizzare si rilegge, così il banner non resta vecchio.
  const pendingSync = view?.sync.toSync ?? 0;
  const syncPolls = useRef(0);
  useEffect(() => {
    if (pendingSync === 0) {
      syncPolls.current = 0;
      return;
    }
    if (syncPolls.current >= 20) return;
    const timer = window.setTimeout(() => {
      syncPolls.current++;
      if (!working.current) void load();
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [pendingSync, view, load]);

  function say(message: string, undo?: () => void) {
    setToast({
      id: ++toastId.current,
      message,
      kind: undo ? "undo" : "info",
      undo,
    });
  }

  /** Una azione alla volta; poi si rilegge il server (verità) e si mostra Annulla. */
  async function act(
    call: (requestId: string) => Promise<void>,
    message: string,
    inverse: (() => void) | null,
    intentKey?: string,
  ) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      // Con una chiave, l'esito incerto riusa la stessa requestId al ritentativo.
      await call(
        intentKey ? intents.current.idFor(intentKey) : crypto.randomUUID(),
      );
      if (intentKey) intents.current.settle(intentKey);
      if (!mounted.current) return;
      await load();
      say(message, inverse ?? undefined);
    } catch (failure) {
      if (!mounted.current) return;
      const code = String((failure as { code?: string }).code ?? "");
      if (intentKey && !isUncertainFailure(code)) intents.current.settle(intentKey);
      setError(
        code.includes("aborted") || code.includes("failed-precondition")
          ? `${PLAYLIST.erroreCambiataAdmin}`
          : getAdminActionError(failure, PLAYLIST.erroreGestione),
      );
      await load();
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const SONG_TOAST: Record<SongAdminAction, string> = {
    approve: PLAYLIST.toastApprovata,
    reject: PLAYLIST.toastRifiutata,
    remove: PLAYLIST.toastRimossa,
    restore: PLAYLIST.toastRipristinata,
    backToPending: PLAYLIST.toastRiportata,
  };

  function songAction(song: ManageSong, action: SongAdminAction, silent = false) {
    void act(
      async (requestId) => {
        const result = await playlistService.songAction(stakeId, activityId, {
          action,
          momentId: moment.id,
          trackId: song.trackId,
          expectedRevision: song.revision,
          requestId,
        });
        // L'inverso lavora sulla revisione di dopo.
        undoSong.current = { ...song, revision: result.revision };
      },
      silent ? PLAYLIST.toastAnnullato : SONG_TOAST[action],
      silent
        ? null
        : () => {
            const base = undoSong.current;
            if (!base) return;
            setToast(null);
            songAction(base, inverseSongAction(action, song.decision), true);
          },
    );
  }
  const undoSong = useRef<ManageSong | null>(null);

  function requestAction(
    request: ManageRequest,
    action: "dismissRequest" | "reopenRequest" | "unmatchRequest",
    message: string,
    inverseAction: "dismissRequest" | "reopenRequest" | "match" | null,
    trackId?: string,
  ) {
    void act(
      async (requestId) => {
        const result = await playlistService.requestAction(stakeId, activityId, {
          action,
          momentId: moment.id,
          entryId: request.entryId,
          expectedRevision: request.revision,
          requestId,
        });
        undoRequest.current = { ...request, revision: result.revision };
      },
      message,
      inverseAction
        ? () => {
            const base = undoRequest.current;
            if (!base) return;
            setToast(null);
            if (inverseAction === "match") {
              if (trackId) void matchRequest(base, trackId, true);
            } else
              requestAction(base, inverseAction, PLAYLIST.toastAnnullato, null);
          }
        : null,
    );
  }
  const undoRequest = useRef<ManageRequest | null>(null);

  async function matchRequest(request: ManageRequest, trackId: string, silent = false) {
    await act(
      async (requestId) => {
        const result = await playlistService.matchRequest(stakeId, activityId, {
          momentId: moment.id,
          entryId: request.entryId,
          trackId,
          expectedRevision: request.revision,
          requestId,
        });
        undoRequest.current = { ...request, revision: result.revision };
      },
      silent ? PLAYLIST.toastAnnullato : PLAYLIST.toastTrovata,
      silent
        ? null
        : () => {
            const base = undoRequest.current;
            if (!base) return;
            setToast(null);
            requestAction(base, "unmatchRequest", PLAYLIST.toastAnnullato, null);
          },
    );
    setMatch(null);
  }

  function setOpen(open: boolean) {
    void act(
      (requestId) =>
        playlistService.setOpenToParticipants(
          stakeId,
          activityId,
          moment.id,
          open,
          requestId,
        ),
      open ? PLAYLIST.toastLinkAperto : PLAYLIST.toastLinkNascosto,
      () => {
        setToast(null);
        setOpen(!open);
      },
    );
  }

  const songs = view?.songs ?? [];
  const lists: Record<Tab, ManageSong[]> = {
    playlist: songs.filter((song) => song.inPlaylist),
    // Un brano messo col link è già su Spotify: sta solo nella scheda playlist.
    pending: songs.filter((song) => song.decision === "pending" && !song.fromLink),
    rejected: songs.filter((song) => song.decision === "rejected"),
    removed: songs.filter((song) => song.decision === "removed"),
  };
  const openRequests = (view?.requests ?? []).filter(
    (request) => request.requestState === "open",
  );
  const counts: Record<Tab, number> = {
    playlist: lists.playlist.length,
    pending: lists.pending.length + openRequests.length,
    rejected: lists.rejected.length,
    removed: lists.removed.length,
  };
  const tabs: [Tab, string][] = [
    ["playlist", PLAYLIST.tabInPlaylist],
    ["pending", PLAYLIST.tabInAttesa],
    ["rejected", PLAYLIST.tabNonApprovate],
    ["removed", PLAYLIST.tabRimosse],
  ];
  const connection = view?.connection ?? connectionState.connection;
  const needsReconnect =
    connection?.status === "expired" || connection?.status === "disconnected";
  const playlistUrl = safePlaylistUrl(view?.spotifyUrl);

  function renderSong(song: ManageSong) {
    return (
      <li className="pl-manage-row" key={song.trackId}>
        <div className="pl-manage-row__main">
          <SongCover cover={song.cover} size={48} />
          <div className="pl-manage-row__text">
            <p className="pl-manage-row__title">
              {song.title}
              {song.explicit ? (
                <span
                  className="pl-explicit"
                  style={{ marginLeft: 6 }}
                  aria-label="Testo esplicito"
                >
                  E
                </span>
              ) : null}
            </p>
            <p className="pl-manage-row__meta">{artistsLine(song.artists)}</p>
          </div>
          {song.reproposed ? (
            <span className="moment-pill moment-pill--draft">
              {PLAYLIST.riproposta}
            </span>
          ) : null}
        </div>
        {song.supporterList.length ? (
          <p className="pl-manage-row__meta">
            {fillCopy(PLAYLIST.sostenitori, {
              nomi: song.supporterList.map((item) => item.displayName).join(", "),
            })}
          </p>
        ) : null}
        {song.reportCount > 0 ? (
          <p className="pl-manage-row__meta">
            <strong>
              {song.reportCount === 1
                ? PLAYLIST.unaSegnalazione
                : fillCopy(PLAYLIST.segnalazioni, { n: String(song.reportCount) })}
            </strong>
          </p>
        ) : null}
        <div className="pl-manage-row__actions">
          {tab === "playlist" ? (
            <>
              {song.fromLink ? (
                // Messa col link di Spotify: l'app non la toglie (si toglie da Spotify).
                <p className="pl-manage-row__meta">{PLAYLIST.aggiuntaColLink}</p>
              ) : (
                <button type="button" className="button button--danger button--small" disabled={busy} onClick={() => songAction(song, "remove")}>
                  {PLAYLIST.rimuovi}
                </button>
              )}
              {song.decision === "approved" ? (
                <button type="button" className="button button--ghost button--small" disabled={busy} onClick={() => songAction(song, "backToPending")}>
                  {PLAYLIST.riportaInAttesa}
                </button>
              ) : null}
            </>
          ) : tab === "pending" ? (
            <>
              <button type="button" className="button button--primary button--small" disabled={busy} onClick={() => songAction(song, "approve")}>
                {PLAYLIST.approva}
              </button>
              <button type="button" className="button button--ghost button--small" disabled={busy} onClick={() => songAction(song, "reject")}>
                {PLAYLIST.rifiuta}
              </button>
            </>
          ) : tab === "rejected" ? (
            <button type="button" className="button button--ghost button--small" disabled={busy} onClick={() => songAction(song, "backToPending")}>
              {PLAYLIST.riportaInAttesa}
            </button>
          ) : (
            <button type="button" className="button button--ghost button--small" disabled={busy} onClick={() => songAction(song, "restore")}>
              {PLAYLIST.ripristina}
            </button>
          )}
        </div>
      </li>
    );
  }

  const toSync = view?.sync.toSync ?? 0;
  return (
    <AppModal
      title={PLAYLIST.gestioneTitolo}
      subtitle={moment.title}
      size="wide"
      onClose={onClose}
      footer={
        <button type="button" className="button button--secondary" onClick={onClose}>
          {MOMENTI.chiudi}
        </button>
      }
    >
      <div className="pl-admin">
        {error ? (
          <p className="notice notice--warning" role="alert">
            {error}
          </p>
        ) : null}
        {needsReconnect ? (
          <div className="notice notice--warning" role="status">
            <p>{PLAYLIST.spotifyRicollega}</p>
          </div>
        ) : null}
        {view?.sync.error === "quota_exceeded" || view?.sync.error === "rate_limited" ? (
          <p className="notice notice--warning" role="status">
            {PLAYLIST.bannerQuota}
          </p>
        ) : null}
        {view?.sync.error === "playlist_missing" ||
        view?.sync.error === "account_changed" ? (
          <div className="notice notice--warning" role="alert">
            <p>
              {view.sync.error === "playlist_missing"
                ? PLAYLIST.bannerPlaylistPersa
                : PLAYLIST.bannerAccountCambiato}
            </p>
            <button
              type="button"
              className="button button--secondary button--small"
              disabled={busy}
              onClick={() =>
                void act(
                  async (requestId) => {
                    await playlistService.recreatePlaylist(
                      stakeId,
                      activityId,
                      moment.id,
                      knownRevision.current,
                      requestId,
                    );
                    knownRevision.current += 1;
                  },
                  PLAYLIST.fattoAnnulla,
                  null,
                  `recreate|${moment.id}`,
                )
              }
            >
              {PLAYLIST.creaNuovaPlaylist}
            </button>
          </div>
        ) : null}
        {view?.sync.error === "spotify_forbidden" ? (
          <p className="notice notice--warning" role="alert">
            {PLAYLIST.bannerSpotifyNegato}
          </p>
        ) : null}
        {toSync > 0 ? (
          <p className="notice notice--info" role="status">
            {toSync === 1
              ? PLAYLIST.bannerUnaDaSincronizzare
              : fillCopy(PLAYLIST.bannerDaSincronizzare, { n: String(toSync) })}
          </p>
        ) : null}
        <SpotifyBlock
          stakeId={stakeId}
          returnPath={returnPath}
          state={connectionState}
        />

        <div className="pl-tabs" role="tablist" aria-label={PLAYLIST.gestioneTitolo}>
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`pl-tab-${id}`}
              aria-selected={tab === id}
              aria-controls="pl-tabpanel"
              onClick={() => setTab(id)}
            >
              {label} · {counts[id]}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="pl-tabpanel" aria-labelledby={`pl-tab-${tab}`}>
          {!view ? (
            <p role="status">Caricamento...</p>
          ) : (
            <>
              {lists[tab].length === 0 && !(tab === "pending" && openRequests.length) ? (
                <p className="moments-hint">{PLAYLIST.nessunaCanzoneTab}</p>
              ) : (
                <ul className="moments-roster">{lists[tab].map(renderSong)}</ul>
              )}
              {tab === "pending" && openRequests.length ? (
                <>
                  <h3 className="moments-hint" style={{ marginTop: 12 }}>
                    <strong>{PLAYLIST.richiesteDaCercare}</strong>
                  </h3>
                  <ul className="moments-roster">
                    {openRequests.map((request) => (
                      <li className="pl-manage-row" key={request.entryId}>
                        <p className="pl-manage-row__title">
                          {request.title}
                        </p>
                        <p className="pl-manage-row__meta">
                          {request.artist} ·{" "}
                          {fillCopy(PLAYLIST.richiestaDi, {
                            nome: request.displayName,
                          })}
                        </p>
                        <div className="pl-manage-row__actions">
                          <button
                            type="button"
                            className="button button--primary button--small"
                            disabled={busy}
                            onClick={() => setMatch(request)}
                          >
                            {PLAYLIST.cercaSuSpotify}
                          </button>
                          <button
                            type="button"
                            className="button button--ghost button--small"
                            disabled={busy}
                            onClick={() =>
                              requestAction(
                                request,
                                "dismissRequest",
                                PLAYLIST.toastScartata,
                                "reopenRequest",
                              )
                            }
                          >
                            {PLAYLIST.scarta}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>

        {view?.hasPlaylist ? (
          <div className="pl-admin__box">
            <div className="pl-admin__row">
              <div>
                <strong>
                  {view.openToParticipants
                    ? PLAYLIST.nascondiAiRagazzi
                    : PLAYLIST.apriAiRagazzi}
                </strong>
                <p className="moments-hint">
                  {view.openToParticipants
                    ? PLAYLIST.linkNota
                    : PLAYLIST.linkAiutoChiuso}
                </p>
              </div>
              <button
                type="button"
                className="button button--secondary button--small"
                disabled={busy}
                onClick={() => setOpen(!view.openToParticipants)}
              >
                {view.openToParticipants
                  ? PLAYLIST.nascondiAiRagazzi
                  : PLAYLIST.apriAiRagazzi}
              </button>
            </div>
            {playlistUrl ? (
              <a
                href={playlistUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="pl-listen pl-listen--admin"
              >
                <SpotifyIcon tone="white" size={22} />
                {PLAYLIST.ascoltaSuSpotify}
              </a>
            ) : null}
          </div>
        ) : null}
        <div className="pl-admin-toast">
          <UndoToast toast={toast} busy={busy} inline onDismiss={() => setToast(null)} />
        </div>
      </div>
      {match ? (
        <MatchSheet
          stakeId={stakeId}
          activityId={activityId}
          momentId={moment.id}
          request={match}
          busy={busy}
          onCancel={() => setMatch(null)}
          onMatch={(trackId) => void matchRequest(match, trackId)}
        />
      ) : null}
    </AppModal>
  );
}

/** "Cerca su Spotify": ricerca in app (solo admin), scegliere un risultato collega la richiesta. */
function MatchSheet({
  stakeId,
  activityId,
  momentId,
  request,
  busy,
  onCancel,
  onMatch,
}: {
  stakeId: string;
  activityId: string;
  momentId: string;
  request: ManageRequest;
  busy: boolean;
  onCancel: () => void;
  onMatch: (trackId: string) => void;
}) {
  const [text, setText] = useState(`${request.title} ${request.artist}`.trim());
  const [results, setResults] = useState<SongSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    const query = text.trim();
    if (query.length < 2) {
      sequence.current++;
      setResults([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    const mine = ++sequence.current;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await playlistService.adminSearch(
          stakeId,
          activityId,
          momentId,
          query,
        );
        if (mine !== sequence.current) return;
        setResults(response.results);
        setSearched(true);
      } catch (failure) {
        if (mine !== sequence.current) return;
        setResults([]);
        setError(
          errorReason(failure) === "spotify-unavailable"
            ? PLAYLIST.spotifyNonRisponde
            : getAdminActionError(failure, PLAYLIST.spotifyNonRisponde),
        );
        setSearched(true);
      } finally {
        if (mine === sequence.current) setLoading(false);
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [text, stakeId, activityId, momentId]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  return (
    <AppModal
      title={PLAYLIST.trovaCanzoneTitolo}
      subtitle={fillCopy(PLAYLIST.trovaCanzoneAiuto, {
        titolo: `${request.title} · ${request.artist}`,
      })}
      className="pl-sheet pl-sheet--light"
      onClose={onCancel}
    >
      <div className="pl-sheet__stack">
        <label className="pl-search">
          <PlaylistIcon name="search" width={20} height={20} />
          <input
            className="pl-search__input"
            type="search"
            autoComplete="off"
            maxLength={80}
            aria-label={PLAYLIST.cercaCampoAdmin}
            placeholder={PLAYLIST.cercaCampoAdmin}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {error ? (
          <p className="pl-note pl-note--warn" role="alert">
            {error}
          </p>
        ) : null}
        {loading && results.length === 0 ? (
          <p className="pl-note" role="status">
            {PLAYLIST.cercando}
          </p>
        ) : null}
        {searched && !loading && !error && results.length === 0 ? (
          <p className="pl-note" role="status">
            {PLAYLIST.nessunRisultato}
          </p>
        ) : null}
        <ul className="pl-results">
          {results.map((result) => (
            <li className="pl-result" key={result.trackId}>
              <SongCover cover={result.cover} size={56} />
              <div className="pl-result__text">
                <p className="pl-result__title">{result.title}</p>
                <p className="pl-result__artists">
                  {result.explicit ? (
                    <span className="pl-explicit" aria-label={PLAYLIST.espliciti}>
                      E
                    </span>
                  ) : null}
                  <span>{artistsLine(result.artists)}</span>
                </p>
              </div>
              <a
                className="pl-iconbtn pl-iconbtn--ring"
                href={trackUrl(result.trackId)}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${PLAYLIST.ascoltaSuSpotify}: ${result.title}`}
              >
                <SpotifyIcon tone="black" size={22} />
              </a>
              <button
                type="button"
                className="pl-addbtn"
                disabled={busy}
                aria-label={`${PLAYLIST.usaQuesta}: ${result.title}`}
                onClick={() => onMatch(result.trackId)}
              >
                <PlaylistIcon name="check" width={20} height={20} />
              </button>
            </li>
          ))}
        </ul>
        {results.length ? <SpotifyAttribution tone="black" label={PLAYLIST.con} /> : null}
      </div>
    </AppModal>
  );
}
