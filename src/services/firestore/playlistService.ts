import { httpsCallable } from "firebase/functions";
import { functions } from "@/services/firebase/app";
import type {
  PlaylistManageResponse,
  PlaylistMutationResponse,
  PlaylistParticipantRequest,
  PlaylistRequestActionResponse,
  PlaylistSongActionResponse,
  ReportSongResponse,
  PlaylistParticipantView,
  SearchSongsResponse,
  SongCover,
  PlaylistSourceResponse,
  SpotifyConnectRequest,
  SpotifyConnectionResponse,
  SpotifyFinishResponse,
  SpotifyStartResponse,
} from "@/types/moments";
import {
  PLAYLIST_ADMIN_CALLABLE,
  PLAYLIST_PARTICIPANT_CALLABLE,
} from "@/types/moments";

// Playlist actions go only to playlistParticipant / playlistAdmin (they hold
// the Spotify secrets); names come from the shared contract.
export const PLAYLIST_CALLABLES = {
  participant: PLAYLIST_PARTICIPANT_CALLABLE,
  admin: PLAYLIST_ADMIN_CALLABLE,
  connect: "spotifyConnect",
} as const;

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

  /** The view with covers (server budget ~1.5 s: covers may be null). */
  async covers(stakeId: string, activityId: string, momentId: string) {
    return (
      (
        await participantCall({
          action: "covers",
          stakeId,
          activityId,
          momentId,
        })
      ).data as { playlist: PlaylistParticipantView }
    ).playlist;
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
  /** Admin search (no enrollment needed): same results as the kids' one. */
  async adminSearch(
    stakeId: string,
    activityId: string,
    momentId: string,
    q: string,
    page: 0 | 1 = 0,
  ) {
    return (
      await adminCall({
        action: "searchSongs",
        stakeId,
        activityId,
        momentId,
        q,
        page,
      })
    ).data as SearchSongsResponse;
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
  /** A playlist the connected account already has (pasted link). */
  async useExistingPlaylist(
    stakeId: string,
    activityId: string,
    momentId: string,
    link: string,
    expectedRevision: number,
    requestId: string,
  ) {
    return (
      await adminCall({
        action: "useExistingPlaylist",
        stakeId,
        activityId,
        momentId,
        link,
        expectedRevision,
        requestId,
      })
    ).data as PlaylistSourceResponse;
  },
  /** Back to a playlist made by the site. */
  async useNewPlaylist(
    stakeId: string,
    activityId: string,
    momentId: string,
    expectedRevision: number,
    requestId: string,
  ) {
    return (
      await adminCall({
        action: "useNewPlaylist",
        stakeId,
        activityId,
        momentId,
        expectedRevision,
        requestId,
      })
    ).data as PlaylistSourceResponse;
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
