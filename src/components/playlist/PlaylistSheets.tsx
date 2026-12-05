import { AppModal } from "@/components/AppModal";
import { PLAYLIST } from "@/copy/momenti";
import { fillCopy } from "@/copy/parole";
import type { PlaylistMyEntry, PlaylistSong } from "@/types/moments";
import {
  artistsLine,
  groupMyEntries,
  proposalGroupOf,
  trackUrl,
  type CapState,
  type PlaylistTheme,
  type ProposalGroupKey,
} from "@/utils/playlistLogic";
import type { ReactNode } from "react";
import { PlaylistIcon } from "./PlaylistIcons";
import { SongCover } from "./SongCover";
import { SpotifyIcon } from "./SpotifyMark";

const GROUP_LABEL: Record<ProposalGroupKey, string> = {
  playlist: PLAYLIST.statoInPlaylist,
  pending: PLAYLIST.statoInAttesa,
  requests: PLAYLIST.statoInAttesa,
  rejected: PLAYLIST.statoNonApprovata,
  removed: PLAYLIST.statoTolta,
};

function entryStatus(entry: PlaylistMyEntry) {
  if (entry.kind === "request") {
    if (entry.requestState === "matched")
      return fillCopy(PLAYLIST.richiestaTrovata, {
        titolo: entry.matchedTitle ?? entry.title,
      });
    if (entry.requestState === "dismissed") return PLAYLIST.richiestaNonTrovata;
    return PLAYLIST.richiestaDaCercare;
  }
  return GROUP_LABEL[proposalGroupOf(entry)];
}

/** "Le tue proposte": le proprie, per stato, con Togli / Ritira. */
export function MyProposalsSheet({
  entries,
  registrationId,
  personName,
  cap,
  theme,
  busy,
  closed,
  toast,
  onWithdraw,
  onClose,
}: {
  entries: PlaylistMyEntry[];
  registrationId: string;
  personName: string;
  cap: CapState;
  theme: PlaylistTheme;
  busy: boolean;
  closed: boolean;
  toast: ReactNode;
  onWithdraw: (entry: PlaylistMyEntry) => void;
  onClose: () => void;
}) {
  const groups = groupMyEntries(entries, registrationId);
  const total = groups.reduce((sum, group) => sum + group.entries.length, 0);
  return (
    <AppModal
      title={`${PLAYLIST.leTueProposte} · ${total}`}
      subtitle={personName}
      className={`pl-sheet pl-sheet--${theme}`}
      onClose={onClose}
    >
      <div className="pl-sheet__stack">
        {cap.reached ? (
          <p className="pl-note pl-note--warn">
            {fillCopy(PLAYLIST.tettoRaggiunto, {
              limit: String(cap.limit ?? ""),
            })}
          </p>
        ) : null}
        {total === 0 ? <p className="pl-note">{PLAYLIST.nessunaProposta}</p> : null}
        <ul className="pl-proposals">
          {groups.flatMap((group) =>
            group.entries.map((entry) => {
              const key = proposalGroupOf(entry);
              return (
                <li className="pl-proposal" key={entry.entryId}>
                  <SongCover cover={entry.cover} size={44} />
                  <div className="pl-proposal__text">
                    <p className="pl-proposal__title">{entry.title}</p>
                    <p className="pl-proposal__meta">
                      <span className={`pl-state pl-state--${key}`}>
                        {entryStatus(entry)}
                      </span>
                      {entry.artists.length ? (
                        <span> · {artistsLine(entry.artists)}</span>
                      ) : null}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="pl-ghostbtn"
                    disabled={busy}
                    aria-label={`${key === "playlist" ? PLAYLIST.togli : PLAYLIST.ritira}: ${entry.title}`}
                    onClick={() => onWithdraw(entry)}
                  >
                    {key === "playlist" ? PLAYLIST.togli : PLAYLIST.ritira}
                  </button>
                </li>
              );
            }),
          )}
        </ul>
        {closed ? <p className="pl-note">{PLAYLIST.proposteChiuse}</p> : null}
      </div>
      {toast}
    </AppModal>
  );
}

/** Il menu "⋯" di una riga: Ascolta su Spotify, Togli dalla playlist, Segnala. */
export function SongMenuSheet({
  song,
  mineEntry,
  theme,
  busy,
  toast,
  onWithdraw,
  onReport,
  onClose,
}: {
  song: PlaylistSong;
  /** La proposta della persona scelta su questa canzone, se c'è. */
  mineEntry: PlaylistMyEntry | null;
  theme: PlaylistTheme;
  busy: boolean;
  toast: ReactNode;
  onWithdraw: (entry: PlaylistMyEntry) => void;
  onReport: (song: PlaylistSong) => void;
  onClose: () => void;
}) {
  const tone = theme === "dark" ? "white" : "black";
  return (
    <AppModal
      title={song.title}
      subtitle={artistsLine(song.artists)}
      className={`pl-sheet pl-sheet--${theme}`}
      size="compact"
      onClose={onClose}
    >
      <div className="pl-sheet__stack pl-actions">
        <div className="pl-actions__head">
          <SongCover cover={song.cover} size={48} eager />
        </div>
        <a
          className="pl-action"
          href={trackUrl(song.trackId)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onClose}
        >
          <SpotifyIcon tone={tone} size={24} />
          {PLAYLIST.ascoltaSuSpotify}
        </a>
        {mineEntry ? (
          <button
            type="button"
            className="pl-action"
            disabled={busy}
            onClick={() => onWithdraw(mineEntry)}
          >
            <PlaylistIcon name="x" width={24} height={24} />
            {PLAYLIST.togliDallaPlaylist}
          </button>
        ) : null}
        {/* Messa col link di Spotify: nessuno l'ha proposta nell'app, non si segnala. */}
        {(!mineEntry || song.reportedByMe) && !song.fromLink ? (
          <button
            type="button"
            className="pl-action pl-action--danger"
            disabled={busy}
            onClick={() => onReport(song)}
          >
            <PlaylistIcon name="flag" width={24} height={24} />
            {song.reportedByMe ? PLAYLIST.annullaSegnalazione : PLAYLIST.segnala}
          </button>
        ) : null}
      </div>
      {toast}
    </AppModal>
  );
}
