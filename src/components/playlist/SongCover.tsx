import { useEffect, useState } from "react";
import type { SongCover as SongCoverData } from "@/types/moments";
import { safeCoverUrl } from "@/utils/playlistLogic";
import { useLocalEmulators } from "@/services/firebase/config";
import { PlaylistIcon } from "./PlaylistIcons";

/**
 * Copertina come la dà Spotify: quadrata, angoli 4 px, mai ritagliata né coperta
 * da testo o marchi. Dimensione fissa e caricamento pigro (niente salti di
 * layout). Senza copertina (richiesta scritta a mano o Spotify irraggiungibile)
 * un segnaposto nostro, con la nota musicale.
 */
export function SongCover({
  cover,
  size,
  eager = false,
  className = "",
}: {
  cover: SongCoverData | null;
  size: number;
  eager?: boolean;
  className?: string;
}) {
  const small = safeCoverUrl(cover?.small, useLocalEmulators);
  const large = safeCoverUrl(cover?.large, useLocalEmulators);
  // Sotto i 100 px basta la copertina da 64; sopra serve quella da 300.
  const url = size <= 100 ? (small ?? large) : (large ?? small);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const style = { width: size, height: size };
  if (!url || failed)
    return (
      <span
        className={`pl-cover pl-cover--empty ${className}`.trim()}
        style={style}
        aria-hidden="true"
      >
        <PlaylistIcon name="music" width={Math.round(size * 0.46)} />
      </span>
    );
  return (
    <img
      className={`pl-cover ${className}`.trim()}
      src={url}
      width={size}
      height={size}
      alt=""
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      referrerPolicy="no-referrer"
      style={style}
      onError={() => setFailed(true)}
    />
  );
}
