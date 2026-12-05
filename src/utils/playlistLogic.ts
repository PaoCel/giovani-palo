// Logica pura della playlist Spotify (docs/PLAYLIST_SPOTIFY.md): raggruppamento
// delle proprie proposte, tetto, tema salvato sul dispositivo, legame tra un
// "Annulla" e il contesto in cui è nato, ritenti con la stessa requestId.
//
// Questo file lo carica anche Node (tests/): niente DOM e niente alias "@/".

import type {
  PlaylistMyEntry,
  PlaylistParticipantView,
  PlaylistSong,
  SongCover,
} from "../types/moments.ts";

// ---------------------------------------------------------------------------
// Proprie proposte
// ---------------------------------------------------------------------------

export type ProposalGroupKey =
  | "playlist"
  | "pending"
  | "requests"
  | "rejected"
  | "removed";

export interface ProposalGroup {
  key: ProposalGroupKey;
  entries: PlaylistMyEntry[];
}

const GROUP_ORDER: ProposalGroupKey[] = [
  "playlist",
  "pending",
  "requests",
  "rejected",
  "removed",
];

export function proposalGroupOf(entry: PlaylistMyEntry): ProposalGroupKey {
  if (entry.kind === "request") return "requests";
  if (entry.decision === "rejected") return "rejected";
  if (entry.decision === "removed") return "removed";
  if (entry.inPlaylist) return "playlist";
  return "pending";
}

/** Le proposte di una persona, per stato, nell'ordine in cui si leggono. */
export function groupMyEntries(
  entries: readonly PlaylistMyEntry[],
  registrationId: string,
): ProposalGroup[] {
  const groups = new Map<ProposalGroupKey, PlaylistMyEntry[]>();
  for (const entry of entries) {
    if (entry.registrationId !== registrationId) continue;
    const key = proposalGroupOf(entry);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }
  return GROUP_ORDER.filter((key) => groups.has(key)).map((key) => ({
    key,
    entries: groups.get(key) ?? [],
  }));
}

export function countMyEntries(
  entries: readonly PlaylistMyEntry[],
  registrationId: string,
) {
  return entries.filter((entry) => entry.registrationId === registrationId)
    .length;
}

// ---------------------------------------------------------------------------
// Tetto
// ---------------------------------------------------------------------------

export interface CapState {
  used: number;
  limit: number | null;
  reached: boolean;
  /** "2 di 5", o null senza tetto. */
  label: string | null;
}

export function capState(
  view: Pick<PlaylistParticipantView, "usage" | "maxPerPerson"> | null,
  registrationId: string,
): CapState {
  const row = view?.usage.find((item) => item.registrationId === registrationId);
  const limit = row ? row.limit : (view?.maxPerPerson ?? null);
  const used = row?.used ?? 0;
  return {
    used,
    limit,
    reached: limit !== null && used >= limit,
    label: limit === null ? null : `${used} di ${limit}`,
  };
}

// ---------------------------------------------------------------------------
// Copertine e link
// ---------------------------------------------------------------------------

/** Link al brano costruito dall'id: mai un indirizzo preso da fuori. */
export function trackUrl(trackId: string) {
  return `https://open.spotify.com/track/${encodeURIComponent(trackId)}`;
}

/** Il link alla playlist vale solo se è davvero su open.spotify.com. */
export function safePlaylistUrl(url: string | null | undefined) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "open.spotify.com"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

/** Solo indirizzi https: le copertine arrivano da Spotify ma non ci si fida. */
// Spotify image CDNs (album art). Anything else is dropped: covers are
// rendered as <img src>, so the host list is the guard.
const SPOTIFY_IMAGE_HOSTS = /^(i\.scdn\.co|mosaic\.scdn\.co|image-cdn-[a-z0-9-]+\.spotifycdn\.com)$/u;

export function safeCoverUrl(
  url: string | null | undefined,
  allowLoopback = false,
) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === "https:" && SPOTIFY_IMAGE_HOSTS.test(parsed.hostname))
      return url;
    // QA against the emulators: the fake Spotify serves covers on loopback.
    if (allowLoopback && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1")
      return url;
    return null;
  } catch {
    return null;
  }
}

/**
 * Copertina della playlist, come su Spotify: quattro copertine diverse (album
 * diversi) nell'ordine dei brani; con meno di quattro, la prima da sola.
 * Restituisce 4 elementi (mosaico) oppure 1 (copertina singola, anche null).
 */
export function mosaicCovers(
  songs: readonly Pick<PlaylistSong, "cover">[],
): (SongCover | null)[] {
  const seen = new Set<string>();
  const distinct: SongCover[] = [];
  for (const song of songs) {
    const key = song.cover?.large;
    if (!song.cover || !key || seen.has(key)) continue;
    seen.add(key);
    distinct.push(song.cover);
    if (distinct.length === 4) return distinct;
  }
  return [distinct[0] ?? null];
}

// ---------------------------------------------------------------------------
// Tema della vista playlist (per dispositivo)
// ---------------------------------------------------------------------------

export type PlaylistTheme = "dark" | "light";
export const PLAYLIST_THEME_KEY = "gugd.playlist.theme";
export const DEFAULT_PLAYLIST_THEME: PlaylistTheme = "dark";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Scuro di default; un valore sconosciuto o un archivio rotto valgono "scuro". */
export function readPlaylistTheme(storage: StorageLike | null | undefined): PlaylistTheme {
  try {
    const value = storage?.getItem(PLAYLIST_THEME_KEY);
    return value === "light" ? "light" : DEFAULT_PLAYLIST_THEME;
  } catch {
    return DEFAULT_PLAYLIST_THEME;
  }
}

export function writePlaylistTheme(
  storage: StorageLike | null | undefined,
  theme: PlaylistTheme,
) {
  try {
    storage?.setItem(PLAYLIST_THEME_KEY, theme);
    return true;
  } catch {
    // Archivio pieno o bloccato (navigazione privata): la scelta vale finché
    // la pagina è aperta.
    return false;
  }
}

export function otherTheme(theme: PlaylistTheme): PlaylistTheme {
  return theme === "dark" ? "light" : "dark";
}

// ---------------------------------------------------------------------------
// Contesto di un "Annulla"
// ---------------------------------------------------------------------------

/** Contesto di pagina: account, palo, attività, momento. Cambia ⇒ si scarta. */
export function pageContextKey(parts: {
  uid: string;
  stakeId: string;
  activityId: string;
  momentId: string;
}) {
  return [parts.uid, parts.stakeId, parts.activityId, parts.momentId].join("|");
}

/** Contesto di una ricerca o di una scrittura: quello di pagina più la persona. */
export function personContextKey(pageKey: string, registrationId: string) {
  return `${pageKey}|${registrationId}`;
}

export type UndoKind = "propose" | "withdraw";

/**
 * Il "Annulla" resta legato all'iscrizione che ha ricevuto la canzone (A), non
 * a quella scelta adesso (B), e al contesto di pagina in cui è nato.
 */
export interface UndoReceipt {
  pageKey: string;
  registrationId: string;
  kind: UndoKind;
  /** requestId dell'azione da annullare. */
  undoOf: string;
}

export function canApplyUndo(receipt: UndoReceipt, currentPageKey: string) {
  return receipt.pageKey === currentPageKey;
}

export function undoAction(kind: UndoKind) {
  return kind === "propose" ? "undoPropose" : "undoWithdraw";
}

// ---------------------------------------------------------------------------
// Ritenti: stessa requestId finché l'esito è incerto
// ---------------------------------------------------------------------------

/** Errori dopo cui non si sa se il server ha eseguito. */
export function isUncertainFailure(code: string) {
  return /deadline-exceeded|unavailable|internal|unknown/.test(code);
}

/** Scadenza delle intenzioni con esito incerto: oltre, si riparte da una requestId nuova. */
export const INTENT_TTL_MS = 10 * 60 * 1000;

export function createIntentStore(
  newId: () => string,
  options: { now?: () => number; ttlMs?: number } = {},
) {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? INTENT_TTL_MS;
  const ids = new Map<string, { id: string; at: number }>();
  const alive = (key: string) => {
    const existing = ids.get(key);
    if (!existing) return null;
    if (now() - existing.at >= ttlMs) {
      ids.delete(key);
      return null;
    }
    return existing;
  };
  return {
    /** La stessa intenzione (stessa chiave) riusa l'id finché non si chiude o scade. */
    idFor(key: string) {
      const existing = alive(key);
      if (existing) return existing.id;
      const id = newId();
      ids.set(key, { id, at: now() });
      return id;
    },
    settle(key: string) {
      ids.delete(key);
    },
    /** Chiude tutte le intenzioni la cui chiave soddisfa il predicato. */
    settleWhere(predicate: (key: string) => boolean) {
      for (const key of [...ids.keys()]) if (predicate(key)) ids.delete(key);
    },
    /** Chiude l'intenzione che ha usato quella requestId (es. l'annulla di una proposta). */
    settleById(id: string) {
      for (const [key, value] of [...ids.entries()])
        if (value.id === id) ids.delete(key);
    },
    clear() {
      ids.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Errori
// ---------------------------------------------------------------------------

/**
 * Playlist che l'account ha già: il contesto (che non chiama Spotify) porta solo
 * le canzoni dell'app. Finché "covers" non porta la tracklist nuova si tiene
 * quella completa di prima: le righe dell'app prendono i dati nuovi, quelle
 * messe col link restano, quelle dell'app uscite dalla playlist spariscono, le
 * nuove dell'app vanno in fondo. Con una vista già completa vince la nuova.
 */
export function keepRemoteTracklist(
  previous: PlaylistParticipantView | null,
  next: PlaylistParticipantView,
): PlaylistParticipantView {
  if (
    next.source !== "existing" ||
    next.remoteLoaded !== false ||
    previous?.source !== "existing" ||
    previous.remoteLoaded === false
  )
    return next;
  const fresh = new Map(next.songs.map((song) => [song.trackId, song]));
  const songs: PlaylistSong[] = [];
  const seen = new Set<string>();
  for (const song of previous.songs) {
    const row = fresh.get(song.trackId);
    if (row) songs.push(row);
    else if (song.fromLink) songs.push(song);
    else continue;
    seen.add(song.trackId);
  }
  for (const song of next.songs) if (!seen.has(song.trackId)) songs.push(song);
  return { ...next, songs, remoteLoaded: true };
}

export function errorReason(error: unknown): string {
  const details = (error as { details?: { reason?: unknown } } | null)?.details;
  return typeof details?.reason === "string" ? details.reason : "";
}

/** Un solo brano alla volta nel risultato di una proposta. */
export type ProposalOutcome = "request" | "pending" | "added";

export function proposalOutcome(entry: {
  kind: "track" | "request";
  decision: string | null;
  inPlaylist: boolean;
}): ProposalOutcome {
  if (entry.kind === "request") return "request";
  return entry.inPlaylist && entry.decision !== "pending" ? "added" : "pending";
}

/** Titoli di una canzone: "Titolo, Artista, Artista". */
export function artistsLine(artists: readonly string[]) {
  return artists.join(", ");
}

// ---------------------------------------------------------------------------
// Durata totale
// ---------------------------------------------------------------------------

/** "47 min", "1 h 5 min", "2 h": null se nessuna canzone ha la durata. */
export function formatTotalDuration(
  durations: readonly (number | null | undefined)[],
): string | null {
  const known = durations.filter(
    (value): value is number => typeof value === "number" && value > 0,
  );
  if (!known.length) return null;
  const minutes = Math.max(
    1,
    Math.round(known.reduce((sum, value) => sum + value, 0) / 60_000),
  );
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

// ---------------------------------------------------------------------------
// Ritorno dall'autorizzazione di Spotify
// ---------------------------------------------------------------------------

export const SPOTIFY_RETURN_KEY = "gugd.spotify.return";
const RETURN_MAX_AGE_MS = 15 * 60 * 1000;
const ADMIN_PATH = /^\/admin(?:\/[A-Za-z0-9_-]{1,100}){0,4}(?:\?tab=program)?$/;

/** Solo un indirizzo interno dell'area admin: mai un URL preso dalla query. */
export function safeAdminReturn(path: unknown): string | null {
  return typeof path === "string" && path.length <= 200 && ADMIN_PATH.test(path)
    ? path
    : null;
}

/** L'indirizzo salvato prima di partire, valido solo per quello `state`. */
export function readSpotifyReturn(
  storage: Pick<StorageLike, "getItem"> | null | undefined,
  state: string,
  now: number,
): string | null {
  try {
    const raw = storage?.getItem(SPOTIFY_RETURN_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { state?: unknown; path?: unknown; at?: unknown };
    if (saved.state !== state || typeof saved.at !== "number") return null;
    if (now - saved.at > RETURN_MAX_AGE_MS || now < saved.at) return null;
    return safeAdminReturn(saved.path);
  } catch {
    return null;
  }
}

export function writeSpotifyReturn(
  storage: StorageLike | null | undefined,
  state: string,
  path: string,
  now: number,
) {
  const safe = safeAdminReturn(path);
  if (!safe) return false;
  try {
    storage?.setItem(SPOTIFY_RETURN_KEY, JSON.stringify({ state, path: safe, at: now }));
    return true;
  } catch {
    return false;
  }
}

/** Solo la pagina di consenso di Spotify: il server la dà, ma si controlla. */
export function isSpotifyAuthorizeUrl(url: string, allowLoopback = false) {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:" && parsed.hostname === "accounts.spotify.com")
      return true;
    // QA against the emulators: the fake Spotify authorizes on loopback.
    return allowLoopback && parsed.protocol === "http:" && parsed.hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Inversi delle azioni dei dirigenti (toast "Annulla")
// ---------------------------------------------------------------------------

export type SongAdminAction =
  | "approve"
  | "backToPending"
  | "reject"
  | "remove"
  | "restore";

/** L'azione che riporta una canzone com'era; `before` = decisione di partenza. */
export function inverseSongAction(
  action: SongAdminAction,
  before: string,
): SongAdminAction {
  switch (action) {
    case "approve":
    case "reject":
      return "backToPending";
    case "remove":
      return "restore";
    case "restore":
      return "remove";
    default:
      return before === "rejected" ? "reject" : "approve";
  }
}
