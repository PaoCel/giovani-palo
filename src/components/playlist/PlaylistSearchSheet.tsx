import { useEffect, useId, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { AppModal } from "@/components/AppModal";
import { MOMENTI, PLAYLIST } from "@/copy/momenti";
import { fillCopy } from "@/copy/parole";
import { playlistService } from "@/services/firestore/playlistService";
import type { SongSearchResult } from "@/types/moments";
import { getAdminActionError } from "@/utils/adminErrors";
import {
  artistsLine,
  errorReason,
  trackUrl,
  type CapState,
  type PlaylistTheme,
} from "@/utils/playlistLogic";
import { PlaylistIcon } from "./PlaylistIcons";
import { SongCover } from "./SongCover";
import { SpotifyAttribution, SpotifyIcon } from "./SpotifyMark";

const DEBOUNCE_MS = 400;
const MIN_CHARS = 2;

export interface SearchSheetProps {
  stakeId: string;
  activityId: string;
  momentId: string;
  registrationId: string;
  personName: string;
  theme: PlaylistTheme;
  canSearch: boolean;
  cap: CapState;
  /** Brani già proposti dalla persona: lo stato "Aggiunta" segue la vista. */
  myTrackIds: ReadonlySet<string>;
  /** Avviso con Annulla, dentro il foglio (la pagina sotto è inerte). */
  toast: ReactNode;
  /** The sheet stays open: friends add several songs in a row. */
  onPropose: (result: SongSearchResult) => Promise<{ ok: boolean; error?: string }>;
  onRequest: (title: string, artist: string) => Promise<{ ok: boolean; error?: string }>;
  onClose: () => void;
}

/** Ricerca (da 14 anni, o genitore) e modulo "Scrivila tu" (sempre disponibile). */
export function PlaylistSearchSheet(props: SearchSheetProps) {
  const { canSearch, theme, cap } = props;
  const [mode, setMode] = useState<"search" | "write">(
    canSearch ? "search" : "write",
  );
  const [text, setText] = useState("");
  const [results, setResults] = useState<SongSearchResult[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [sending, setSending] = useState(false);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const touchY = useRef<number | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sequence.current++;
    };
  }, []);

  async function run(query: string, nextPage: 0 | 1) {
    const mine = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const response = await playlistService.search(
        props.stakeId,
        props.activityId,
        props.momentId,
        query,
        nextPage,
      );
      if (!mounted.current || mine !== sequence.current) return;
      setResults((previous) =>
        nextPage === 0 ? response.results : [...previous, ...response.results],
      );
      // Ricerca nuova: si riparte dal primo risultato, non da metà lista.
      if (nextPage === 0) scrollBodyTop();
      setPage(response.page);
      setHasMore(response.hasMore);
      setSearched(true);
    } catch (searchError) {
      if (!mounted.current || mine !== sequence.current) return;
      // Risultati di un'altra ricerca non restano sotto l'errore.
      if (nextPage === 0) {
        setResults([]);
        setHasMore(false);
      }
      const reason = errorReason(searchError);
      setError(
        reason === "spotify-unavailable"
          ? PLAYLIST.spotifyNonRisponde
          : reason === "search-rate-limited" || reason === "too_many_requests"
            ? PLAYLIST.erroreTroppe
            : reason === "closed"
              ? PLAYLIST.erroreChiusa
              : getAdminActionError(searchError, PLAYLIST.spotifyNonRisponde),
      );
      setSearched(true);
    } finally {
      if (mounted.current && mine === sequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (mode !== "search") return;
    const query = text.trim();
    if (query.length < MIN_CHARS) {
      sequence.current++;
      setResults([]);
      setHasMore(false);
      setSearched(false);
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(() => void run(query, 0), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, mode]);

  function scrollBodyTop() {
    const body = stackRef.current?.closest(".app-modal__body");
    if (body && body.scrollTop > 0) body.scrollTop = 0;
  }

  // Come nelle app native: trascinare la lista abbassa la tastiera, così i
  // risultati si scorrono a tutta altezza. Un tocco breve (aggiungi, ascolta)
  // non la chiude.
  function onTouchStart(event: TouchEvent) {
    touchY.current =
      event.target === inputRef.current ? null : event.touches[0]?.clientY ?? null;
  }
  function onTouchMove(event: TouchEvent) {
    const start = touchY.current;
    const y = event.touches[0]?.clientY;
    if (start === null || y === undefined || Math.abs(y - start) < 12) return;
    touchY.current = null;
    if (document.activeElement === inputRef.current) inputRef.current?.blur();
  }

  async function add(result: SongSearchResult) {
    if (workingId) return;
    setWorkingId(result.trackId);
    setError(null);
    const outcome = await props.onPropose(result);
    if (!mounted.current) return;
    setWorkingId(null);
    if (!outcome.ok) setError(outcome.error ?? PLAYLIST.spotifyNonRisponde);
    else setJustAdded(result.trackId);
  }

  async function send() {
    if (sending || !title.trim() || !artist.trim()) return;
    setSending(true);
    setError(null);
    const outcome = await props.onRequest(title.trim(), artist.trim());
    if (!mounted.current) return;
    setSending(false);
    if (!outcome.ok) setError(outcome.error ?? PLAYLIST.spotifyNonRisponde);
  }

  const tone = theme === "dark" ? "white" : "black";
  const writeTitle =
    mode === "write" ? PLAYLIST.scrivilaTitolo : PLAYLIST.cercaTitolo;
  return (
    <AppModal
      title={writeTitle}
      subtitle={props.personName}
      className={`pl-sheet pl-sheet--${theme}`}
      onClose={props.onClose}
    >
      <div
        className="pl-sheet__stack"
        ref={stackRef}
        onTouchStart={mode === "search" ? onTouchStart : undefined}
        onTouchMove={mode === "search" ? onTouchMove : undefined}
      >
        {cap.label ? (
          <p className="pl-sheet__count" aria-live="polite">
            {fillCopy(PLAYLIST.quanteDelTetto, {
              used: String(cap.used),
              limit: String(cap.limit ?? ""),
            })}
          </p>
        ) : null}
        {mode === "search" ? (
          <>
            <label className="pl-search pl-search--sticky" htmlFor={inputId}>
              <PlaylistIcon name="search" width={20} height={20} />
              <input
                id={inputId}
                ref={inputRef}
                className="pl-search__input"
                type="search"
                inputMode="search"
                autoComplete="off"
                autoCorrect="off"
                enterKeyHint="search"
                maxLength={80}
                placeholder={PLAYLIST.cercaCampo}
                aria-label={PLAYLIST.cercaCampo}
                autoFocus
                value={text}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  // "Cerca" sulla tastiera: la chiude e lascia i risultati.
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </label>
            {cap.reached ? (
              <p className="pl-note pl-note--warn">
                {fillCopy(PLAYLIST.tettoRaggiunto, {
                  limit: String(cap.limit ?? ""),
                })}
              </p>
            ) : null}
            {text.trim().length > 0 && text.trim().length < MIN_CHARS ? (
              <p className="pl-note">{PLAYLIST.cercaVuota}</p>
            ) : null}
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
            {results.length ? (
              <ul className="pl-results">
                {results.map((result) => {
                  const added =
                    props.myTrackIds.has(result.trackId) ||
                    result.alreadyAdded.includes(props.registrationId);
                  const disabled =
                    added || cap.reached || workingId !== null;
                  return (
                    <li className="pl-result" key={result.trackId}>
                      <SongCover cover={result.cover} size={56} />
                      <div className="pl-result__text">
                        <p className="pl-result__title">{result.title}</p>
                        <p className="pl-result__artists">
                          {result.explicit ? (
                            <span
                              className="pl-explicit"
                              title={PLAYLIST.espliciti}
                              aria-label={PLAYLIST.espliciti}
                            >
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
                        <SpotifyIcon tone={tone} size={22} />
                      </a>
                      <button
                        type="button"
                        className={`pl-addbtn${added ? " pl-addbtn--done" : ""}${
                          added && justAdded === result.trackId ? " pl-addbtn--pop" : ""
                        }`}
                        disabled={disabled}
                        aria-label={
                          added
                            ? PLAYLIST.giaAggiunta
                            : fillCopy(
                                result.inPlaylist
                                  ? PLAYLIST.piuUnoCanzone
                                  : PLAYLIST.aggiungiCanzone,
                                { titolo: result.title },
                              )
                        }
                        onClick={() => void add(result)}
                      >
                        {added ? (
                          <PlaylistIcon name="check" width={20} height={20} />
                        ) : result.inPlaylist ? (
                          PLAYLIST.piuUno
                        ) : (
                          <PlaylistIcon name="plus" width={20} height={20} />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {results.length ? (
              <SpotifyAttribution tone={tone} label={PLAYLIST.con} />
            ) : null}
            {hasMore && !loading && page === 0 ? (
              <button
                type="button"
                className="pl-linkbtn"
                onClick={() => void run(text.trim(), 1)}
              >
                {PLAYLIST.altriRisultati}
              </button>
            ) : null}
            <button
              type="button"
              className="pl-linkbtn pl-linkbtn--strong"
              onClick={() => {
                setMode("write");
                setError(null);
                if (!title) setTitle(text.trim());
              }}
            >
              {PLAYLIST.nonLaTrovi}
            </button>
          </>
        ) : (
          <form
            className="pl-write"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            {!canSearch ? (
              <p className="pl-note">{PLAYLIST.sotto14}</p>
            ) : (
              <p className="pl-note">{PLAYLIST.scrivilaAiuto}</p>
            )}
            {cap.reached ? (
              <p className="pl-note pl-note--warn">
                {fillCopy(PLAYLIST.tettoRaggiunto, {
                  limit: String(cap.limit ?? ""),
                })}
              </p>
            ) : null}
            <label className="pl-field">
              <span>{MOMENTI.titolo}</span>
              <input
                className="pl-input"
                value={title}
                maxLength={80}
                required
                autoFocus={!canSearch}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="pl-field">
              <span>{PLAYLIST.cantante}</span>
              <input
                className="pl-input"
                value={artist}
                maxLength={80}
                required
                onChange={(event) => setArtist(event.target.value)}
              />
            </label>
            {error ? (
              <p className="pl-note pl-note--warn" role="alert">
                {error}
              </p>
            ) : null}
            <button
              className="pl-primary"
              type="submit"
              disabled={
                sending || cap.reached || !title.trim() || !artist.trim()
              }
            >
              {sending ? PLAYLIST.invio : PLAYLIST.invia}
            </button>
            {canSearch ? (
              <button
                type="button"
                className="pl-linkbtn"
                onClick={() => {
                  setMode("search");
                  setError(null);
                }}
              >
                {PLAYLIST.tornaAllaRicerca}
              </button>
            ) : null}
          </form>
        )}
      </div>
      {props.toast}
    </AppModal>
  );
}
