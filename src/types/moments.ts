export type ActivityMomentType = "info" | "turni" | "playlist";
export type ActivityMomentStatus = "draft" | "published" | "hidden";
export interface MomentEntry {
  registrationId: string;
  revision: number;
  status: "approved" | "withdrawn";
  withdrawnReason:
    | "participant"
    | "registration_inactive"
    | "ownership_changed"
    | "account_deleted"
    | null;
  restoreBlockedReason: "full" | "closed" | null;
  titleSnapshot: string;
  startsAtSnapshot: string;
}
export interface ActivityMoment {
  id: string;
  type: ActivityMomentType;
  title: string;
  description: string;
  place: string;
  startsAt: string;
  endsAt: string;
  status: ActivityMomentStatus;
  revision: number;
  visibleFrom: string | null;
  capacity: number | null;
  taken: number;
  hasEntries: boolean;
  participation: {
    opensAt: string;
    closesAt: string;
    customWindow: boolean;
  } | null;
  updatedAt: string | null;
  /** Only for type "playlist". */
  playlist?: PlaylistMomentSummary | null;
}
export interface ParticipantMoment extends ActivityMoment {
  restricted: boolean;
  participationOpen: boolean;
  /** Empty for playlist moments: their proposals are in `playlistView`. */
  entries: MomentEntry[];
  /** Participant view of a playlist moment (absent when `restricted`). */
  playlistView?: PlaylistParticipantView;
}
export interface MomentPerson {
  registrationId: string;
  displayName: string;
  isSelf: boolean;
  eligible: boolean;
}
export interface MomentsContext {
  serverNow: string;
  people: MomentPerson[];
  moments: ParticipantMoment[];
}
export interface MomentFields {
  type: ActivityMomentType;
  title: string;
  startsAt: string;
  endsAt?: string;
  place?: string;
  description?: string;
  capacity?: number;
  customWindow?: boolean;
  opensAt?: string;
  closesAt?: string;
  /** Playlist only: songs per person; omitted = 5, null = no limit. */
  maxPerPerson?: number | null;
}
export type MomentAdminAction =
  | "save"
  | "publish"
  | "hide"
  | "show"
  | "draft"
  | "delete";
export interface MomentAdminRequest {
  action: MomentAdminAction;
  momentId: string;
  requestId: string;
  expectedRevision: number | null;
  fields?: MomentFields;
}
export interface MomentRosterRow {
  registrationId: string;
  displayName: string;
  status: "approved" | "active";
  /** Playlist moments: number of active proposals of this registration. */
  proposals?: number;
}

export interface MomentParticipantRequest {
  action: "join" | "withdraw";
  momentId: string;
  registrationId: string;
  expectedRevision: number | null;
  requestId: string;
}

// ---------------------------------------------------------------------------
// Playlist moment (docs/PLAYLIST_SPOTIFY.md). Server contract: every call goes
// through the callables, no client ever reads these paths.
// ---------------------------------------------------------------------------
export type PlaylistSyncState = "ok" | "pending" | "retry" | "blocked";
export type PlaylistSyncError =
  | "rate_limited"
  | "quota_exceeded"
  | "spotify_expired"
  | "spotify_not_connected"
  | "spotify_unavailable"
  | "spotify_forbidden"
  | "playlist_missing"
  | "account_changed"
  | "too_many_songs"
  | "sync_failed";
export type RequestState = "open" | "matched" | "dismissed";
export type SongDecision = "auto" | "pending" | "approved" | "rejected" | "removed";

/** Album image URLs as Spotify gives them (never stored; they expire). */
export interface SongCover {
  small: string | null; // ~64 px
  large: string; // ~300 px
}
/** Where the Spotify playlist comes from: made by the site, or one the account already had. */
export type PlaylistSource = "created" | "existing";
export interface PlaylistMomentSummary {
  maxPerPerson: number | null;
  openToParticipants: boolean;
  hasPlaylist: boolean;
  /** Missing on older servers: "created". */
  source?: PlaylistSource;
  /** Admin answers only, with source "existing": the name read from Spotify. */
  existingName?: string | null;
  syncState: PlaylistSyncState;
  syncError: PlaylistSyncError | null;
}

export interface PlaylistSong {
  trackId: string;
  title: string;
  artists: string[];
  explicit: boolean;
  spotifyUrl: string;
  /** For "N canzoni · M min"; null when Spotify did not give it. */
  durationMs: number | null;
  supporters: number;
  /** registrationIds of the caller's people that added it. */
  mine: string[];
  /** The signed-in user reported it (reports are per user, not per person). */
  reportedByMe: boolean;
  /** null only if Spotify could not be reached. */
  cover: SongCover | null;
  /** Added through the Spotify link, nobody proposed it in the app: no actions. */
  fromLink?: boolean;
}
/** One own proposal (track or free-text request), only the active ones. */
export interface PlaylistMyEntry {
  entryId: string;
  registrationId: string;
  kind: "track" | "request";
  trackId: string | null;
  title: string;
  /** For a request: [artist as typed]. */
  artists: string[];
  explicit: boolean;
  decision: SongDecision | null; // null for requests
  inPlaylist: boolean;
  /** Requests only: "Da cercare" (open), "Trovata: <titolo>" (matched), "Non trovata" (dismissed). */
  requestState: RequestState | null;
  matchedTrackId: string | null;
  matchedTitle: string | null;
  /** Entry revision: send it back as expectedRevision for undo*. */
  revision: number;
  spotifyUrl: string | null;
  cover: SongCover | null; // null for requests
}
export interface PlaylistParticipantView {
  /** Missing on older servers: "created". */
  source?: PlaylistSource;
  /**
   * false while the tracks added through the Spotify link are not known yet
   * (the context never calls Spotify; `covers` brings them): no "empty" state.
   */
  remoteLoaded?: boolean;
  maxPerPerson: number | null;
  openToParticipants: boolean;
  /** Only when the admin opened the playlist to participants. */
  spotifyUrl: string | null;
  /** false for under 14 or unknown birth date: only requestSong (always available to everyone). */
  canSearch: boolean;
  /** Spotify is behind (expired link, retry, blocked): "arriva appena Spotify torna". */
  syncDelayed: boolean;
  usage: { registrationId: string; used: number; limit: number | null }[];
  songs: PlaylistSong[];
  mine: PlaylistMyEntry[];
}

export interface SongSearchResult {
  trackId: string;
  title: string;
  artists: string[];
  explicit: boolean;
  spotifyUrl: string;
  /** Present on the admin search. */
  durationMs?: number | null;
  cover: SongCover | null;
  inPlaylist: boolean;
  supporters: number;
  /** Explicit or previously rejected/removed: goes "in attesa". */
  needsReview: boolean;
  /** registrationIds (of the caller's people) that already added it. */
  alreadyAdded: string[];
}
export interface PlaylistEntryResult {
  entryId: string;
  kind: "track" | "request";
  trackId: string | null;
  revision: number;
  status: "active" | "withdrawn";
  requestState: RequestState | null;
  decision: SongDecision | null;
  inPlaylist: boolean;
}

/**
 * Callables. Playlist actions go ONLY to these two (they declare the Spotify
 * secrets); `momentsAdmin` / `momentsParticipant` stay for info and turni and
 * refuse playlist actions with reason `use_playlist_admin`. The participant
 * `context` of `momentsParticipant` still returns `playlistView`, but always
 * without covers (it never calls Spotify).
 */
export const PLAYLIST_ADMIN_CALLABLE = "playlistAdmin";
export const PLAYLIST_PARTICIPANT_CALLABLE = "playlistParticipant";

type PlaylistBase = { momentId: string };
export type PlaylistParticipantRequest =
  | (PlaylistBase & { action: "searchSongs"; q: string; page?: 0 | 1 })
  /** The refreshed view WITH covers (fetched within ~1.5 s, null on timeout). Answer: `{ playlist: PlaylistParticipantView }`. */
  | (PlaylistBase & { action: "covers" })
  | (PlaylistBase & { action: "proposeSong"; registrationId: string; trackId: string; requestId: string })
  | (PlaylistBase & { action: "requestSong"; registrationId: string; title: string; artist: string; requestId: string })
  | (PlaylistBase & { action: "withdrawSong"; registrationId: string; entryId: string; requestId: string })
  /** `undoOf` = the requestId of the action to undo (propose/request, or withdraw). */
  | (PlaylistBase & { action: "undoWithdraw" | "undoPropose"; registrationId: string; undoOf: string; requestId: string })
  | (PlaylistBase & { action: "reportSong" | "unreportSong"; registrationId: string; trackId: string; requestId: string });
// Sent to playlistParticipant together with stakeId and activityId.

export interface SearchSongsResponse {
  results: SongSearchResult[];
  hasMore: boolean;
  page: number;
}
/** propose/request/withdraw/undo: result plus the refreshed view. */
export interface PlaylistMutationResponse {
  entry: PlaylistEntryResult;
  /** proposeSong: the song was already in the playlist (a +1 that does not use the cap). */
  alreadyInPlaylist?: boolean;
  playlist: PlaylistParticipantView;
}
export interface ReportSongResponse {
  reported: boolean;
  playlist: PlaylistParticipantView;
}

export interface ManageSong {
  trackId: string;
  title: string;
  artists: string[];
  explicit: boolean;
  spotifyUrl: string;
  durationMs: number | null;
  decision: SongDecision;
  decisionPrevious: SongDecision | null;
  /** Proposed again after being rejected/removed ("Riproposta"). */
  reproposed: boolean;
  inPlaylist: boolean;
  supporters: number;
  supporterList: { registrationId: string; displayName: string }[];
  reportCount: number;
  /** Decision revision: use it as expectedRevision for song actions. */
  revision: number;
  cover: SongCover | null;
  /** On Spotify through the link, not added by the app: it comes off only from Spotify. */
  fromLink?: boolean;
}
export interface ManageRequest {
  entryId: string;
  registrationId: string;
  displayName: string;
  title: string;
  artist: string;
  requestState: RequestState;
  matchedTrackId: string | null;
  revision: number;
  createdAt: string | null;
}
export type SpotifyConnectionStatus = "none" | "connected" | "expired" | "disconnected";
export interface SpotifyConnection {
  status: SpotifyConnectionStatus;
  accountName: string | null;
  authorizedAt: string | null;
  /** authorizedAt + 6 months (refresh token lifetime). */
  expiresAt: string | null;
  /** true from the fifth month: ask to reconnect. */
  expiryWarning: boolean;
  epoch: number;
  candidate: { accountName: string; expiresAt: string } | null;
}
export interface PlaylistManageView {
  /** Revisione del momento letta con la vista: è l'expectedRevision delle azioni. */
  momentRevision: number;
  source?: PlaylistSource;
  existingName?: string | null;
  /** false when the Spotify tracklist could not be read in time. */
  remoteLoaded?: boolean;
  maxPerPerson: number | null;
  openToParticipants: boolean;
  spotifyUrl: string | null;
  hasPlaylist: boolean;
  connection: SpotifyConnection & { accountMatches: boolean };
  sync: {
    state: PlaylistSyncState;
    error: PlaylistSyncError | null;
    nextSyncAt: string | null;
    /** Songs still to align with Spotify. */
    toSync: number;
  };
  songs: ManageSong[];
  requests: ManageRequest[];
}
// Sent to playlistAdmin together with stakeId and activityId.
export type PlaylistAdminRequest =
  | (PlaylistBase & { action: "manage" })
  /** Admin of the stake only, no enrollment; same proxy, cache, pause and rate limit as the participants' search. Answer: SearchSongsResponse. */
  | (PlaylistBase & { action: "searchSongs"; q: string; page?: 0 | 1 })
  | (PlaylistBase & {
      action: "approve" | "backToPending" | "reject" | "remove" | "restore";
      trackId: string;
      /** ManageSong.revision */
      expectedRevision: number;
      requestId: string;
    })
  | (PlaylistBase & { action: "matchRequest"; entryId: string; trackId: string; expectedRevision: number; requestId: string })
  | (PlaylistBase & { action: "unmatchRequest" | "dismissRequest" | "reopenRequest"; entryId: string; expectedRevision: number; requestId: string })
  | (PlaylistBase & { action: "setOpenToParticipants"; open: boolean; requestId: string })
  | (PlaylistBase & { action: "recreatePlaylist"; expectedRevision: number; requestId: string })
  /** A playlist the connected account already has. Answer: PlaylistSourceResponse. */
  | (PlaylistBase & { action: "useExistingPlaylist"; link: string; expectedRevision: number; requestId: string })
  /** Back to a playlist made by the site (only from source "existing"). Answer: PlaylistSourceResponse. */
  | (PlaylistBase & { action: "useNewPlaylist"; expectedRevision: number; requestId: string });
export interface PlaylistSourceResponse {
  revision: number;
  spotifyUrl: string | null;
  source: PlaylistSource;
  existingName: string | null;
  openToParticipants: boolean;
}
export interface PlaylistManageResponse {
  manage: PlaylistManageView;
}
export interface PlaylistSongActionResponse {
  trackId: string;
  decision: SongDecision;
  revision: number;
  inPlaylist: boolean;
  supporters: number;
}
export interface PlaylistRequestActionResponse {
  entryId: string;
  requestState: RequestState;
  revision: number;
  matchedTrackId: string | null;
}
// Inverse for the "Annulla" toast: approve<->backToPending, reject<->backToPending,
// remove<->restore, matchRequest<->unmatchRequest, dismissRequest<->reopenRequest.
// reject/remove withdraw the song's active entries (reason "moderated");
// backToPending/restore bring them back.

/** Error `details.reason` values the client maps to copy. */
export type PlaylistErrorReason =
  | "spotify-unavailable" // search/lookup failed: offer requestSong
  | "track-not-found"
  | "search-rate-limited"
  | "under_age" // use requestSong
  | "closed"
  | "cap_reached"
  | "too_many_requests"
  | "changed" // undo no longer possible
  | "decision_changed"
  | "request_changed"
  | "request_closed"
  | "connect_failed"
  | "busy"
  | "spotify_not_connected"
  | "spotify_expired"
  | "no_playlist"
  | "invalid_link"
  | "playlist_not_found"
  | "playlist_not_owned"
  | "not_existing";

// spotifyConnect callable (admin of the stake). Request: { action, stakeId, ... }.
export type SpotifyConnectRequest =
  | { action: "start"; stakeId: string; returnTo?: string }
  | { action: "finish"; stakeId: string; code: string; state: string }
  | { action: "confirmCandidate" | "cancelCandidate" | "disconnect" | "status"; stakeId: string };
export interface SpotifyStartResponse {
  authorizeUrl: string;
  redirectUri: string;
  state: string;
  expiresAt: string;
}
export type SpotifyFinishResponse =
  | { result: "connected"; connection: SpotifyConnection; returnTo: string | null }
  | {
      result: "candidate";
      current: { accountName: string | null };
      candidate: { accountName: string };
      returnTo: string | null;
    };
export interface SpotifyConnectionResponse {
  connection: SpotifyConnection;
}
