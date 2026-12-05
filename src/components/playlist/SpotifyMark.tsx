import fullBlack from "@/assets/spotify/Full_Logo_Black_RGB.svg";
import fullGreen from "@/assets/spotify/Full_Logo_Green_RGB.svg";
import fullWhite from "@/assets/spotify/Full_Logo_White_RGB.svg";
import iconBlack from "@/assets/spotify/Primary_Logo_Black_RGB.svg";
import iconGreen from "@/assets/spotify/Primary_Logo_Green_RGB.svg";
import iconWhite from "@/assets/spotify/Primary_Logo_White_RGB.svg";
import "@/styles/spotify-mark.css";

// Marchio ufficiale di Spotify, mai ridisegnato (design guidelines): verde solo
// su bianco o nero puri, nero su fondi chiari colorati, bianco su fondi scuri.
export type SpotifyMarkTone = "green" | "black" | "white";

const FULL: Record<SpotifyMarkTone, string> = {
  green: fullGreen,
  black: fullBlack,
  white: fullWhite,
};
const ICON: Record<SpotifyMarkTone, string> = {
  green: iconGreen,
  black: iconBlack,
  white: iconWhite,
};

/** "Con [Spotify]": logo completo, almeno 70 px di larghezza. */
export function SpotifyAttribution({
  tone,
  label,
  className = "",
}: {
  tone: SpotifyMarkTone;
  label: string;
  className?: string;
}) {
  return (
    <span className={`sp-attr ${className}`.trim()}>
      {label ? <span className="sp-attr__with">{label}</span> : null}
      <img
        className="sp-attr__logo"
        src={FULL[tone]}
        alt="Spotify"
        width={78}
        height={21}
      />
    </span>
  );
}

/** Icona del solo "Ascolta su Spotify": almeno 21 px. */
export function SpotifyIcon({
  tone,
  size = 22,
}: {
  tone: SpotifyMarkTone;
  size?: number;
}) {
  return (
    <img
      className="sp-icon"
      src={ICON[tone]}
      alt=""
      aria-hidden="true"
      width={Math.max(21, size)}
      height={Math.max(21, size)}
    />
  );
}
