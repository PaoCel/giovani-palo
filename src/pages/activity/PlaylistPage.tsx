import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type SetStateAction,
} from "react";
import { Link, useParams } from "react-router-dom";
import { PlaylistIcon } from "@/components/playlist/PlaylistIcons";
import { PlaylistSearchSheet } from "@/components/playlist/PlaylistSearchSheet";
import {
  MyProposalsSheet,
  SongMenuSheet,
} from "@/components/playlist/PlaylistSheets";
import { SongCover } from "@/components/playlist/SongCover";
import { SpotifyAttribution, SpotifyIcon } from "@/components/playlist/SpotifyMark";
import { UndoToast, type UndoToastState } from "@/components/playlist/UndoToast";
import { DEFAULT_STAKE_ID } from "@/config/app";
import { MOMENTI, PLAYLIST } from "@/copy/momenti";
import { fillCopy } from "@/copy/parole";
import { useAuth } from "@/hooks/useAuth";
import { eventsService } from "@/services/firestore/eventsService";
import { momentsService } from "@/services/firestore/momentsService";
import { playlistService } from "@/services/firestore/playlistService";
import type {
  MomentsContext,
  ParticipantMoment,
  PlaylistMyEntry,
  PlaylistParticipantView,
  PlaylistSong,
  SongCover as SongCoverData,
  SongSearchResult,
} from "@/types/moments";
import { getAdminActionError } from "@/utils/adminErrors";
import {
  artistsLine,
  canApplyUndo,
  capState,
  countMyEntries,
  createIntentStore,
  errorReason,
  formatTotalDuration,
  isUncertainFailure,
  keepRemoteTracklist,
  mosaicCovers,
  otherTheme,
  pageContextKey,
  proposalOutcome,
  readPlaylistTheme,
  safePlaylistUrl,
  undoAction,
  writePlaylistTheme,
  type PlaylistTheme,
  type UndoReceipt,
} from "@/utils/playlistLogic";
import "@/styles/playlist.css";

type Sheet = "search" | "mine" | null;

/** I brani di una vista: le copertine si chiedono di nuovo solo se cambiano. */
function trackKeyOf(view: PlaylistParticipantView | null) {
  const ids = new Set<string>();
  for (const song of view?.songs ?? []) ids.add(song.trackId);
  for (const entry of view?.mine ?? []) if (entry.trackId) ids.add(entry.trackId);
  const key = [...ids].sort().join(",");
  // Playlist che l'account ha già, brani di Spotify non ancora letti: la chiave
  // non è mai vuota, così "covers" parte anche senza nessun brano dell'app.
  return view?.source === "existing" && view.remoteLoaded === false ? `pending|${key}` : key;
}

/** Pagina della playlist di un momento: ragazzo e genitore (tutti i ruoli con un account). */
// Righe finte mentre arriva la tracklist (prima lettura o brani di Spotify).
function TrackSkeletons({ count }: { count: number }) {
  return (
    <ol className="pl-tracks" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li className="pl-track pl-track--skel" key={index}>
          <span className="pl-track__n" />
          <span className="pl-skel pl-skel-cover" />
          <span className="pl-track__text">
            <span className="pl-skel pl-skel-line" />
            <span className="pl-skel pl-skel-line pl-skel-line--short" />
          </span>
        </li>
      ))}
    </ol>
  );
}

export function PlaylistPage() {
  const { eventId = "", momentId = "" } = useParams<{
    eventId: string;
    momentId: string;
  }>();
  const { session } = useAuth();
  if (!session || session.isAnonymous) return null;
  const stakeId = session.profile.stakeId || DEFAULT_STAKE_ID;
  const pageKey = pageContextKey({
    uid: session.firebaseUser.uid,
    stakeId,
    activityId: eventId,
    momentId,
  });
  return (
    <PlaylistContent
      key={pageKey}
      pageKey={pageKey}
      stakeId={stakeId}
      activityId={eventId}
      momentId={momentId}
    />
  );
}

function PlaylistContent({
  pageKey,
  stakeId,
  activityId,
  momentId,
}: {
  pageKey: string;
  stakeId: string;
  activityId: string;
  momentId: string;
}) {
  const { session } = useAuth();
  const [data, setData] = useState<MomentsContext | null>(null);
  const [view, setView] = useState<PlaylistParticipantView | null>(null);
  // Ogni vista nuova (contesto o scrittura) alza il contatore: la tracklist di
  // "covers" si applica solo se nel frattempo non è arrivato niente di più nuovo.
  const viewStamp = useRef(0);
  function showView(next: SetStateAction<PlaylistParticipantView | null>) {
    viewStamp.current++;
    setView(next);
  }
  // Risposta di una scrittura: con una playlist che l'account ha già può non
  // portare i brani di Spotify (lettura lenta): si tiene la tracklist di prima.
  function showMutationView(next: PlaylistParticipantView) {
    showView((previous) => keepRemoteTracklist(previous, next));
  }
  const [covers, setCovers] = useState<Record<string, SongCoverData | null>>({});
  const [activityTitle, setActivityTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [personId, setPersonId] = useState("");
  const [theme, setTheme] = useState<PlaylistTheme>(() =>
    readPlaylistTheme(typeof localStorage === "undefined" ? null : localStorage),
  );
  const [sheet, setSheet] = useState<Sheet>(null);
  const [menuSong, setMenuSong] = useState<PlaylistSong | null>(null);
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const mounted = useRef(true);
  const generation = useRef(0);
  const working = useRef(false);
  const toastId = useRef(0);
  const clock = useRef({ server: 0, monotonic: 0 });
  const intents = useRef(createIntentStore(() => crypto.randomUUID()));

  const moment: ParticipantMoment | null =
    data?.moments.find((item) => item.id === momentId && item.type === "playlist") ??
    null;

  // Un refresh riuscito mostra l'esito: le intenzioni già visibili si chiudono
  // (una proposta presente, un ritiro che ha tolto la voce).
  function settleVisibleIntents(mine: PlaylistMyEntry[]) {
    const entryIds = new Set(mine.map((entry) => entry.entryId));
    const proposed = new Set(
      mine.flatMap((entry) =>
        entry.kind === "track" && entry.trackId
          ? [`propose|${entry.registrationId}|${entry.trackId}`]
          : [
              `request|${entry.registrationId}|${entry.title.toLowerCase()}|${(entry.artists[0] ?? "").toLowerCase()}`,
            ],
      ),
    );
    intents.current.settleWhere(
      (key) =>
        proposed.has(key) ||
        (key.startsWith("withdraw|") && !entryIds.has(key.slice(9))),
    );
  }

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const result = await momentsService.context(stakeId, activityId);
      if (!mounted.current || mine !== generation.current) return;
      clock.current = {
        server: Date.parse(result.serverNow),
        monotonic: performance.now(),
      };
      setData(result);
      const found = result.moments.find((item) => item.id === momentId);
      if (found?.playlistView) {
        const next = found.playlistView;
        // Playlist che l'account ha già: il contesto non porta i brani messi col
        // link; si tiene la tracklist di prima e "covers" porta quella nuova.
        viewStamp.current++;
        setView((previous) => keepRemoteTracklist(previous, next));
        settleVisibleIntents(next.mine);
        if (next.source === "existing") {
          coversLoadedFor.current = "";
          setCoverTick((tick) => tick + 1);
        }
      }
      setPersonId((previous) => {
        const eligible = result.people.filter((person) => person.eligible);
        if (eligible.some((person) => person.registrationId === previous))
          return previous;
        if (eligible.length === 1) return eligible[0].registrationId;
        return "";
      });
      setError(null);
    } catch (loadError) {
      if (mounted.current && mine === generation.current)
        setError(getAdminActionError(loadError, PLAYLIST.erroreCarica));
    }
  }, [stakeId, activityId, momentId]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    eventsService
      .getEventById(stakeId, activityId)
      .then((event) => {
        if (mounted.current && event?.title) setActivityTitle(event.title);
      })
      .catch(() => {});
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, [refresh, stakeId, activityId]);

  useEffect(() => {
    let last = 0;
    const onFocus = () => {
      if (
        document.visibilityState !== "visible" ||
        working.current ||
        Date.now() - last < 5000
      )
        return;
      last = Date.now();
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const timer = window.setInterval(() => tick((value) => value + 1), 15_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.clearInterval(timer);
    };
  }, [refresh]);

  // Le copertine arrivano a parte (azione "covers", ~1,5 s di budget, anche
  // null): finché non ci sono resta il segnaposto della stessa misura. Si
  // chiede di nuovo solo quando compaiono brani nuovi.
  const trackKey = useMemo(() => trackKeyOf(view), [view]);
  const coversLoadedFor = useRef("");
  const coverAttempts = useRef(0);
  const coverRetry = useRef<number | undefined>(undefined);
  const [coverTick, setCoverTick] = useState(0);
  // Una lettura di "covers" è in corso o in coda: le copertine non ancora
  // arrivate pulsano invece di sembrare mancanti.
  const [coversBusy, setCoversBusy] = useState(true);
  // Solo l'ultima lettura partita può dire "finito": una vecchia che chiude
  // dopo non spegne l'attesa di quella nuova.
  const coversRequest = useRef(0);
  // Brani di Spotify (playlist che l'account ha già) non letti: nuovi tentativi
  // con attese crescenti, poi un errore con "Riprova".
  const remoteAttempts = useRef(0);
  const [remoteFailed, setRemoteFailed] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  function retryRemote() {
    window.clearTimeout(coverRetry.current);
    remoteAttempts.current = 0;
    setRemoteFailed(false);
    coversLoadedFor.current = "";
    setCoverTick((tick) => tick + 1);
  }
  useEffect(() => {
    if (!trackKey || coversLoadedFor.current === trackKey) return;
    coversLoadedFor.current = trackKey;
    const stamp = viewStamp.current;
    const request = ++coversRequest.current;
    const settle = () => {
      if (request === coversRequest.current) setCoversBusy(false);
    };
    void (async () => {
      setCoversBusy(true);
      try {
        const withCovers = await playlistService.covers(
          stakeId,
          activityId,
          momentId,
        );
        if (!mounted.current) return;
        // Playlist che l'account ha già: "covers" porta la tracklist completa di
        // Spotify (anche i brani messi col link). Si applica solo se nessuna
        // vista più nuova è arrivata nel frattempo.
        if (withCovers.source === "existing" && withCovers.remoteLoaded) {
          remoteAttempts.current = 0;
          setRemoteFailed(false);
          if (stamp === viewStamp.current) {
            coversLoadedFor.current = trackKeyOf(withCovers);
            setView(withCovers);
          }
        }
        const found: Record<string, SongCoverData | null> = {};
        let missing = false;
        for (const song of withCovers.songs)
          if (song.cover) found[song.trackId] = song.cover;
          else missing = true;
        for (const entry of withCovers.mine)
          if (entry.trackId && entry.cover) found[entry.trackId] = entry.cover;
          else if (entry.trackId) missing = true;
        setCovers((previous) => ({ ...previous, ...found }));
        // Brani di Spotify non letti: ritenta con attese crescenti.
        if (withCovers.source === "existing" && !withCovers.remoteLoaded) retryPending();
        // Budget di 1,5 s scaduto su qualche brano: ritenta, al massimo 3 volte.
        else if (missing) retryCovers();
        else {
          coverAttempts.current = 0;
          settle();
        }
      } catch {
        if (pendingRemote()) retryPending();
        else retryCovers();
      }
    })();
    function pendingRemote() {
      const current = viewRef.current;
      return current?.source === "existing" && current.remoteLoaded === false;
    }
    function retryPending() {
      if (remoteAttempts.current >= 4) {
        setRemoteFailed(true);
        settle();
        return;
      }
      remoteAttempts.current++;
      window.clearTimeout(coverRetry.current);
      coverRetry.current = window.setTimeout(() => {
        coversLoadedFor.current = "";
        setCoverTick((tick) => tick + 1);
      }, 1500 * 2 ** (remoteAttempts.current - 1));
    }
    function retryCovers() {
      if (coverAttempts.current >= 3) {
        settle();
        return;
      }
      coverAttempts.current++;
      coverRetry.current = window.setTimeout(() => {
        coversLoadedFor.current = "";
        setCoverTick((tick) => tick + 1);
      }, 2000 * coverAttempts.current);
    }
  }, [trackKey, coverTick, stakeId, activityId, momentId]);
  useEffect(() => () => window.clearTimeout(coverRetry.current), []);
  // Chiusa la ricerca, la pagina scende sull'ultima canzone aggiunta e la
  // illumina per un attimo: si vede dove è finita, senza cercarla.
  const lastAdded = useRef<string | null>(null);
  const [flashTrackId, setFlashTrackId] = useState<string | null>(null);
  useEffect(() => {
    if (sheet !== null) return;
    const trackId = lastAdded.current;
    lastAdded.current = null;
    if (!trackId) return;
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(
        `.pl-track[data-track-id="${CSS.escape(trackId)}"]`,
      );
      if (!row) return;
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      row.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      setFlashTrackId(trackId);
    });
    return () => cancelAnimationFrame(frame);
  }, [sheet]);
  useEffect(() => {
    if (!flashTrackId) return;
    const timer = window.setTimeout(() => setFlashTrackId(null), 2200);
    return () => window.clearTimeout(timer);
  }, [flashTrackId]);
  const coverOf = (trackId: string | null, own: SongCoverData | null) =>
    (trackId ? covers[trackId] : null) ?? own;
  const coverPending = (trackId: string | null, own: SongCoverData | null) =>
    coversBusy && Boolean(trackId) && !coverOf(trackId, own);

  const people = data?.people ?? [];
  const eligible = people.filter((person) => person.eligible);
  const person = people.find((item) => item.registrationId === personId);
  const now = clock.current.server + performance.now() - clock.current.monotonic;
  const open =
    Boolean(moment) &&
    moment?.status === "published" &&
    Boolean(moment.participation) &&
    now >= Date.parse(moment?.participation?.opensAt ?? "") &&
    now < Date.parse(moment?.participation?.closesAt ?? "");
  const cap = capState(view, personId);
  const spotifyUrl = safePlaylistUrl(view?.spotifyUrl);

  function showToast(next: Omit<UndoToastState, "id">) {
    setToast({ ...next, id: ++toastId.current });
  }
  function failureText(failure: unknown): string {
    const reason = errorReason(failure);
    switch (reason) {
      case "closed":
        return PLAYLIST.erroreChiusa;
      case "cap_reached":
        return fillCopy(PLAYLIST.tettoRaggiunto, {
          limit: String(cap.limit ?? ""),
        });
      case "changed":
      case "decision_changed":
        return PLAYLIST.erroreCambiata;
      case "spotify-unavailable":
        return PLAYLIST.spotifyNonRisponde;
      case "search-rate-limited":
      case "too_many_requests":
        return PLAYLIST.erroreTroppe;
      case "busy":
        return PLAYLIST.erroreOccupato;
      case "under_age":
        return PLAYLIST.erroreSotto14;
      default:
        return getAdminActionError(failure, MOMENTI.erroreAzione);
    }
  }

  // Esegue una scrittura alla volta. Con esito incerto la stessa intenzione
  // riusa la requestId (un solo sostegno anche se la risposta si è persa).
  async function perform<T>(
    key: string,
    run: (requestId: string) => Promise<T>,
    { closes = [], undoneId }: { closes?: string[]; undoneId?: string } = {},
  ): Promise<{ ok: true; value: T; requestId: string } | { ok: false; error: string }> {
    if (working.current) return { ok: false, error: MOMENTI.inCorso };
    working.current = true;
    setBusy(true);
    // Un refresh partito prima della scrittura non deve sovrascrivere la vista nuova.
    generation.current++;
    const requestId = intents.current.idFor(key);
    try {
      const value = await run(requestId);
      intents.current.settle(key);
      // Un'azione diversa sulla stessa persona e canzone chiude le intenzioni
      // vecchie (altrimenti una riproposta riuserebbe la vecchia requestId).
      for (const other of closes) intents.current.settle(other);
      if (undoneId) intents.current.settleById(undoneId);
      return { ok: true, value, requestId };
    } catch (failure) {
      const code = String((failure as { code?: string }).code ?? "");
      if (!isUncertainFailure(code)) intents.current.settle(key);
      void refresh();
      return {
        ok: false,
        error: code.includes("deadline-exceeded")
          ? MOMENTI.inCorso
          : failureText(failure),
      };
    } finally {
      working.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function undoToast(
    message: string,
    receipt: Omit<UndoReceipt, "pageKey">,
  ): Omit<UndoToastState, "id"> {
    const full: UndoReceipt = { ...receipt, pageKey };
    return { message, kind: "undo", undo: () => void undo(full) };
  }

  async function undo(receipt: UndoReceipt) {
    // Contesto cambiato (altro account, palo, attività, momento): niente.
    if (!canApplyUndo(receipt, pageKey)) return;
    setToast(null);
    const result = await perform(
      `undo|${receipt.registrationId}|${receipt.undoOf}`,
      (requestId) =>
        playlistService.mutate(stakeId, activityId, {
          action: undoAction(receipt.kind),
          momentId,
          registrationId: receipt.registrationId,
          undoOf: receipt.undoOf,
          requestId,
        }),
      { undoneId: receipt.undoOf },
    );
    if (!mounted.current) return;
    if (result.ok) {
      showMutationView(result.value.playlist);
      showToast({ message: PLAYLIST.toastAnnullato, kind: "info" });
    } else showToast({ message: result.error, kind: "error" });
  }

  async function propose(result: SongSearchResult) {
    const registrationId = personId;
    const outcome = await perform(`propose|${registrationId}|${result.trackId}`, (requestId) =>
      playlistService.mutate(stakeId, activityId, {
        action: "proposeSong",
        momentId,
        registrationId,
        trackId: result.trackId,
        requestId,
      }),
    );
    if (!outcome.ok) return { ok: false as const, error: outcome.error };
    intents.current.settle(`withdraw|${outcome.value.entry.entryId}`);
    if (!mounted.current) return { ok: true as const };
    showMutationView(outcome.value.playlist);
    lastAdded.current = result.trackId;
    const kind = proposalOutcome(outcome.value.entry);
    // La ricerca resta aperta: si possono aggiungere più canzoni di fila.
    showToast(
      undoToast(
        outcome.value.alreadyInPlaylist
          ? PLAYLIST.toastGiaInPlaylist
          : kind === "pending"
            ? PLAYLIST.toastInAttesa
            : PLAYLIST.toastAggiunta,
        { registrationId, kind: "propose", undoOf: outcome.requestId },
      ),
    );
    return { ok: true as const };
  }

  async function requestSong(title: string, artist: string) {
    const registrationId = personId;
    const outcome = await perform(
      `request|${registrationId}|${title.toLowerCase()}|${artist.toLowerCase()}`,
      (requestId) =>
        playlistService.mutate(stakeId, activityId, {
          action: "requestSong",
          momentId,
          registrationId,
          title,
          artist,
          requestId,
        }),
    );
    if (!outcome.ok) return { ok: false as const, error: outcome.error };
    intents.current.settle(`withdraw|${outcome.value.entry.entryId}`);
    if (!mounted.current) return { ok: true as const };
    showMutationView(outcome.value.playlist);
    setSheet(null);
    showToast(
      undoToast(PLAYLIST.toastRichiesta, {
        registrationId,
        kind: "propose",
        undoOf: outcome.requestId,
      }),
    );
    return { ok: true as const };
  }

  async function withdraw(entry: PlaylistMyEntry) {
    const outcome = await perform(`withdraw|${entry.entryId}`, (requestId) =>
      playlistService.mutate(stakeId, activityId, {
        action: "withdrawSong",
        momentId,
        registrationId: entry.registrationId,
        entryId: entry.entryId,
        requestId,
      }),
      {
        closes: [
          entry.kind === "track" && entry.trackId
            ? `propose|${entry.registrationId}|${entry.trackId}`
            : `request|${entry.registrationId}|${entry.title.toLowerCase()}|${(entry.artists[0] ?? "").toLowerCase()}`,
        ],
      },
    );
    if (!mounted.current) return;
    if (!outcome.ok) {
      showToast({ message: outcome.error, kind: "error" });
      return;
    }
    showMutationView(outcome.value.playlist);
    setMenuSong(null);
    showToast(
      undoToast(
        entry.kind === "track" && entry.inPlaylist
          ? PLAYLIST.toastTolta
          : PLAYLIST.toastRitirata,
        {
          registrationId: entry.registrationId,
          kind: "withdraw",
          undoOf: outcome.requestId,
        },
      ),
    );
  }

  async function report(song: PlaylistSong) {
    const registrationId = personId;
    const removing = song.reportedByMe;
    const outcome = await perform(
      `report|${registrationId}|${song.trackId}|${removing}`,
      (requestId) =>
        playlistService.report(stakeId, activityId, {
          action: removing ? "unreportSong" : "reportSong",
          momentId,
          registrationId,
          trackId: song.trackId,
          requestId,
        }),
      {
        closes: [
          `report|${registrationId}|${song.trackId}|${!removing}`,
        ],
      },
    );
    if (!mounted.current) return;
    setMenuSong(null);
    if (!outcome.ok) {
      showToast({ message: outcome.error, kind: "error" });
      return;
    }
    showMutationView(outcome.value.playlist);
    showToast({
      message: removing
        ? PLAYLIST.toastSegnalazioneAnnullata
        : PLAYLIST.toastSegnalata,
      kind: "info",
    });
  }

  function toggleTheme() {
    const next = otherTheme(theme);
    setTheme(next);
    writePlaylistTheme(
      typeof localStorage === "undefined" ? null : localStorage,
      next,
    );
  }

  const backHref =
    session?.isAdmin
      ? `/admin/events/${activityId}`
      : session?.isUnitLeader
        ? `/unit/activities/${activityId}`
        : session?.isParent
          ? `/activities/${activityId}`
          : `/me/activities/${activityId}`;
  const tone = theme === "dark" ? "white" : "black";
  const toastNode = (inline: boolean) => (
    <UndoToast
      toast={toast}
      busy={busy}
      inline={inline}
      onDismiss={() => setToast(null)}
    />
  );

  if (!data && !error)
    return (
      <div className={`pl pl--${theme}`}>
        <div className="pl-inner">
          <header className="pl-top">
            <Link className="pl-iconbtn pl-iconbtn--back" to={backHref} aria-label={PLAYLIST.indietro}>
              <PlaylistIcon name="back" width={22} height={22} />
            </Link>
          </header>
          <span className="sr-only" role="status">
            {PLAYLIST.caricoPlaylist}
          </span>
          <div className="pl-mosaic pl-skel" aria-hidden="true" />
          <div className="pl-title pl-skel-title" aria-hidden="true">
            <span className="pl-skel" />
            <span className="pl-skel" />
          </div>
          <span className="pl-skel pl-skel-add" aria-hidden="true" />
          <TrackSkeletons count={6} />
        </div>
      </div>
    );
  if (!moment || !view)
    return (
      <div className={`pl pl--${theme}`}>
        <header className="pl-top">
          <Link className="pl-iconbtn pl-iconbtn--back" to={backHref} aria-label={PLAYLIST.indietro}>
            <PlaylistIcon name="back" width={22} height={22} />
          </Link>
        </header>
        <p className="pl-note pl-note--page" role="alert">
          {error ?? PLAYLIST.nonDisponibile}
        </p>
      </div>
    );

  const songs = view.songs;
  const myForPerson = view.mine.filter(
    (entry) => entry.registrationId === personId,
  );
  const mineOnSong = (song: PlaylistSong) =>
    view.mine.find(
      (entry) =>
        entry.registrationId === personId &&
        entry.trackId === song.trackId &&
        entry.kind === "track",
    ) ?? null;
  const myTrackIds = new Set(
    myForPerson
      .filter((entry) => entry.kind === "track" && entry.trackId)
      .map((entry) => entry.trackId as string),
  );
  const mosaic = mosaicCovers(
    songs.map((song) => ({ ...song, cover: coverOf(song.trackId, song.cover) })),
  );
  const count = songs.length;
  // Momento nascosto: il server manda solo le proposte della persona, non
  // l'elenco; conteggio ed "elenco vuoto" sarebbero falsi.
  const restricted = Boolean(moment?.restricted);
  // Playlist che l'account ha già: si contano tutti i brani di Spotify, e finché
  // la lettura di Spotify non è arrivata niente "Ancora nessuna canzone".
  const existing = view.source === "existing";
  const remotePending = existing && view.remoteLoaded === false;
  const meta = [
    activityTitle,
    restricted || remotePending
      ? null
      : existing
        ? count === 1
          ? PLAYLIST.unBrano
          : fillCopy(PLAYLIST.nBrani, { n: String(count) })
        : count === 0
      ? PLAYLIST.cardNessunaCanzone
      : count === 1
        ? PLAYLIST.unaCanzone
        : fillCopy(PLAYLIST.nCanzoni, { n: String(count) }),
    formatTotalDuration(songs.map((song) => song.durationMs)),
  ].filter(Boolean);
  const canAdd = open && Boolean(person?.eligible) && !cap.reached;

  return (
    <div className={`pl pl--${theme}`}>
      <div className="pl-inner">
        <header className="pl-top">
          <Link
            className="pl-iconbtn pl-iconbtn--back"
            to={backHref}
            aria-label={PLAYLIST.indietro}
          >
            <PlaylistIcon name="back" width={22} height={22} />
          </Link>
          <button
            type="button"
            className="pl-iconbtn pl-iconbtn--back"
            aria-label={theme === "dark" ? PLAYLIST.temaChiaro : PLAYLIST.temaScuro}
            onClick={toggleTheme}
          >
            <PlaylistIcon
              name={theme === "dark" ? "sun" : "moon"}
              width={22}
              height={22}
            />
          </button>
        </header>

        <div
          className={`pl-mosaic${
            remotePending && songs.length === 0 && !remoteFailed
              ? " pl-skel"
              : mosaic.length === 1
                ? " pl-mosaic--single"
                : ""
          }`}
          aria-hidden="true"
        >
          {remotePending && songs.length === 0 && !remoteFailed ? null : mosaic.map((cover, index) => (
            <SongCover
              key={index}
              cover={cover}
              size={mosaic.length === 1 ? 200 : 100}
              pending={!cover && coversBusy && songs.some((song) => song.trackId)}
              eager
              className="pl-mosaic__cell"
            />
          ))}
        </div>

        <div className="pl-title">
          <h1>{moment.title}</h1>
          <p className="pl-meta">{meta.join(" · ")}</p>
          <SpotifyAttribution tone={tone} label={PLAYLIST.con} />
        </div>

        {eligible.length > 1 ? (
          <div className="pl-who" role="group" aria-label={PLAYLIST.perChi}>
            <p className="pl-label">{PLAYLIST.perChi}</p>
            <div className="pl-chips">
              {eligible.map((item) => (
                <button
                  key={item.registrationId}
                  type="button"
                  className="pl-chip"
                  aria-pressed={item.registrationId === personId}
                  onClick={() => setPersonId(item.registrationId)}
                >
                  {item.displayName}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="pl-actions-bar">
          {open ? (
            <button
              type="button"
              className="pl-add"
              disabled={!canAdd || busy}
              onClick={() => setSheet("search")}
            >
              <span className="pl-add__plus">
                <PlaylistIcon name="plus" width={20} height={20} />
              </span>
              <span className="pl-add__label">{PLAYLIST.aggiungi}</span>
              {cap.label ? <em>{cap.label}</em> : null}
            </button>
          ) : (
            <p className="pl-closed">{PLAYLIST.proposteChiuse}</p>
          )}
          {open && !person?.eligible && eligible.length > 1 ? (
            <p className="pl-note">{PLAYLIST.perChiAiuto}</p>
          ) : null}
          {open && cap.reached ? (
            <p className="pl-note">
              {fillCopy(PLAYLIST.tettoRaggiunto, {
                limit: String(cap.limit ?? ""),
              })}
            </p>
          ) : null}
          {view.openToParticipants && spotifyUrl ? (
            <a
              className="pl-listen"
              href={spotifyUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <SpotifyIcon tone={theme === "dark" ? "black" : "white"} size={22} />
              {PLAYLIST.ascoltaSuSpotify}
            </a>
          ) : null}
          {personId ? (
            <button
              type="button"
              className="pl-mine"
              onClick={() => setSheet("mine")}
            >
              <span className="pl-mine__label">
                {PLAYLIST.leTueProposte} · {countMyEntries(view.mine, personId)}
              </span>
              <PlaylistIcon name="chevron-right" width={18} height={18} />
            </button>
          ) : null}
          {view.syncDelayed ? (
            <p className="pl-note">{PLAYLIST.attesaSync}</p>
          ) : null}
          {error ? (
            <p className="pl-note pl-note--warn" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        {!restricted && remotePending && remoteFailed ? (
          <div className="pl-note pl-note--page pl-note--warn" role="alert">
            <p>{PLAYLIST.erroreCarica}</p>
            <button type="button" className="button button--ghost button--small" onClick={retryRemote}>
              {PLAYLIST.ritornoRiprova}
            </button>
          </div>
        ) : null}
        {restricted ? null : songs.length === 0 && remotePending ? (
          remoteFailed ? null : (
            <>
              <span className="sr-only" role="status">
                {PLAYLIST.caricoPlaylist}
              </span>
              <TrackSkeletons count={6} />
            </>
          )
        ) : songs.length === 0 ? (
          <p className="pl-note pl-note--page">{PLAYLIST.elencoVuoto}</p>
        ) : (
          <ol className="pl-tracks">
            {songs.map((song, index) => {
              // "Tua" solo per la persona scelta: il genitore vede le
              // proposte del figlio selezionato, non di tutti.
              const ownForPerson = song.mine.includes(personId);
              const own = ownForPerson;
              return (
                <li
                  className={`pl-track${song.trackId === flashTrackId ? " pl-track--new" : ""}`}
                  key={song.trackId}
                  data-track-id={song.trackId ?? undefined}
                >
                  <span className="pl-track__n" aria-hidden="true">
                    {index + 1}
                  </span>
                  <SongCover
                    cover={coverOf(song.trackId, song.cover)}
                    pending={coverPending(song.trackId, song.cover)}
                    size={48}
                  />
                  <div className="pl-track__text">
                    <p className={`pl-track__title${own ? " pl-track__title--own" : ""}`}>
                      {own ? <span className="pl-owndot" aria-hidden="true" /> : null}
                      <span>{song.title}</span>
                      {own ? <span className="sr-only"> ({PLAYLIST.tua})</span> : null}
                    </p>
                    <p className="pl-track__artists">
                      {song.explicit ? (
                        <span
                          className="pl-explicit"
                          title={PLAYLIST.espliciti}
                          aria-label={PLAYLIST.espliciti}
                        >
                          E
                        </span>
                      ) : null}
                      <span>{artistsLine(song.artists)}</span>
                    </p>
                  </div>
                  {song.supporters > 1 ? (
                    <span className="pl-track__count">+{song.supporters}</span>
                  ) : null}
                  <button
                    type="button"
                    className="pl-iconbtn pl-iconbtn--plain"
                    aria-label={fillCopy(PLAYLIST.menuCanzone, { titolo: song.title })}
                    aria-haspopup="dialog"
                    onClick={() => setMenuSong(song)}
                    data-own={ownForPerson ? "1" : undefined}
                  >
                    <PlaylistIcon name="dots" width={22} height={22} />
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {!restricted && songs.length > 0 && remotePending && !remoteFailed ? (
          <>
            <span className="sr-only" role="status">
              {PLAYLIST.caricoPlaylist}
            </span>
            <TrackSkeletons count={3} />
          </>
        ) : null}
      </div>

      {!sheet && !menuSong ? toastNode(false) : null}

      {sheet === "search" && personId ? (
        <PlaylistSearchSheet
          key={personId}
          stakeId={stakeId}
          activityId={activityId}
          momentId={momentId}
          registrationId={personId}
          personName={person?.displayName ?? ""}
          theme={theme}
          canSearch={view.canSearch}
          cap={cap}
          myTrackIds={myTrackIds}
          toast={toastNode(true)}
          onPropose={propose}
          onRequest={requestSong}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === "mine" && personId ? (
        <MyProposalsSheet
          entries={myForPerson.map((entry) => ({
            ...entry,
            cover: coverOf(entry.trackId, entry.cover),
          }))}
          registrationId={personId}
          personName={person?.displayName ?? ""}
          cap={cap}
          theme={theme}
          busy={busy}
          closed={!open}
          toast={toastNode(true)}
          onWithdraw={(entry) => void withdraw(entry)}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {menuSong ? (
        <SongMenuSheet
          song={{ ...menuSong, cover: coverOf(menuSong.trackId, menuSong.cover) }}
          mineEntry={personId ? mineOnSong(menuSong) : null}
          theme={theme}
          busy={busy || !personId}
          toast={toastNode(true)}
          onWithdraw={(entry) => void withdraw(entry)}
          onReport={(song) => void report(song)}
          onClose={() => setMenuSong(null)}
        />
      ) : null}
    </div>
  );
}
