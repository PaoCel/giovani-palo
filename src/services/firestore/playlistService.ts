import { httpsCallable } from "firebase/functions";
import { functions } from "@/services/firebase/app";
import type {
  PlaylistManageResponse,
  PlaylistMutationResponse,
  PlaylistParticipantRequest,
  PlaylistRequestActionResponse,
  PlaylistSongActionResponse,
  ReportSongResponse,
  SearchSongsResponse,
  SongCover,
  SpotifyConnectRequest,
  SpotifyConnectionResponse,
  SpotifyFinishResponse,
  SpotifyStartResponse,
} from "@/types/moments";

// Every callable and action name lives here: when the server contract moves
// (coordinator: playlistParticipant / playlistAdmin, covers as a separate
// action) only these constants change.
export const PLAYLIST_CALLABLES = {
  participant: "playlistParticipant",
  admin: "playlistAdmin",
  connect: "spotifyConnect",
} as const;
export const PLAYLIST_COVERS_ACTION = "covers";

const participantCall = httpsCallable<Record<string, unknown>, unknown>(
  functions,
  PLAYLIST_CALLABLES.participant,
  { timeout: 30_000 },
);
const adminCall = httpsCallable<Record<string, unknown>, unknown>(
  functions,
  PLAYLIST_CALLABLES.admin,
  { timeout: 30_000 },
);
const connectCall = httpsCallable<Record<string, unknown>, unknown>(
  functions,
  PLAYLIST_CALLABLES.connect,
  { timeout: 30_000 },
);

export type PlaylistSongAdminAction =
  | "approve"
  | "backToPending"
  | "reject"
  | "remove"
  | "restore";
export type PlaylistRequestAdminAction =
  | "unmatchRequest"
  | "dismissRequest"
  | "reopenRequest";

/** Callable "momentsParticipant" and "momentsAdmin" for playlist moments. */
export const playlistService = {
  // --- participant -------------------------------------------------------
  async search(
    stakeId: string,
    activityId: string,
    momentId: string,
    q: string,
    page: 0 | 1 = 0,
  ) {
    return (
      await participantCall({
        action: "searchSongs",
        stakeId,
        activityId,
        momentId,
        q,
        page,
      })
    ).data as SearchSongsResponse;
  },
  async mutate(
    stakeId: string,
    activityId: string,
    request: Extract<
      PlaylistParticipantRequest,
      {
        action:
          | "proposeSong"
          | "requestSong"
          | "withdrawSong"
          | "undoWithdraw"
          | "undoPropose";
      }
    >,
  ) {
    return (await participantCall({ ...request, stakeId, activityId }))
      .data as PlaylistMutationResponse;
  },
  async report(
    stakeId: string,
    activityId: string,
    request: Extract<
      PlaylistParticipantRequest,
      { action: "reportSong" | "unreportSong" }
    >,
  ) {
    return (await participantCall({ ...request, stakeId, activityId }))
      .data as ReportSongResponse;
  },

  /** Covers load apart from the view, progressively: trackId -> cover. */
  async covers(
    stakeId: string,
    activityId: string,
    momentId: string,
    trackIds: string[],
  ) {
    return (
      (
        await participantCall({
          action: PLAYLIST_COVERS_ACTION,
          stakeId,
          activityId,
          momentId,
          trackIds,
        })
      ).data as { covers: Record<string, SongCover | null> }
    ).covers;
  },

  // --- admin -------------------------------------------------------------
  async manage(stakeId: string, activityId: string, momentId: string) {
    return (
      (
        await adminCall({
          action: "manage",
          stakeId,
          activityId,
          momentId,
        })
      ).data as PlaylistManageResponse
    ).manage;
  },
  async songAction(
    stakeId: string,
    activityId: string,
    request: {
      action: PlaylistSongAdminAction;
      momentId: string;
      trackId: string;
      expectedRevision: number;
      requestId: string;
    },
  ) {
    return (await adminCall({ ...request, stakeId, activityId }))
      .data as PlaylistSongActionResponse;
  },
  async matchRequest(
    stakeId: string,
    activityId: string,
    request: {
      momentId: string;
      entryId: string;
      trackId: string;
      expectedRevision: number;
      requestId: string;
    },
  ) {
    return (
      await adminCall({
        ...request,
        action: "matchRequest",
        stakeId,
        activityId,
      })
    ).data as PlaylistRequestActionResponse;
  },
  async requestAction(
    stakeId: string,
    activityId: string,
    request: {
      action: PlaylistRequestAdminAction;
      momentId: string;
      entryId: string;
      expectedRevision: number;
      requestId: string;
    },
  ) {
    return (await adminCall({ ...request, stakeId, activityId }))
      .data as PlaylistRequestActionResponse;
  },
  async setOpenToParticipants(
    stakeId: string,
    activityId: string,
    momentId: string,
    open: boolean,
    requestId: string,
  ) {
    await adminCall({
      action: "setOpenToParticipants",
      stakeId,
      activityId,
      momentId,
      open,
      requestId,
    });
  },
  async recreatePlaylist(
    stakeId: string,
    activityId: string,
    momentId: string,
    expectedRevision: number,
    requestId: string,
  ) {
    await adminCall({
      action: "recreatePlaylist",
      stakeId,
      activityId,
      momentId,
      expectedRevision,
      requestId,
    });
  },
};

/** Callable "spotifyConnect": the Spotify account of the stake. */
export const spotifyConnectService = {
  async start(stakeId: string, returnTo?: string) {
    const request: SpotifyConnectRequest = {
      action: "start",
      stakeId,
      ...(returnTo ? { returnTo } : {}),
    };
    return (await connectCall({ ...request })).data as SpotifyStartResponse;
  },
  async finish(stakeId: string, code: string, state: string) {
    return (
      await connectCall({ action: "finish", stakeId, code, state })
    ).data as SpotifyFinishResponse;
  },
  async status(stakeId: string) {
    return (await connectCall({ action: "status", stakeId }))
      .data as SpotifyConnectionResponse;
  },
  async disconnect(stakeId: string) {
    return (await connectCall({ action: "disconnect", stakeId }))
      .data as SpotifyConnectionResponse;
  },
  async confirmCandidate(stakeId: string) {
    return (await connectCall({ action: "confirmCandidate", stakeId }))
      .data as SpotifyConnectionResponse;
  },
  async cancelCandidate(stakeId: string) {
    return (await connectCall({ action: "cancelCandidate", stakeId }))
      .data as SpotifyConnectionResponse;
  },
};
