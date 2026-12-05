import type { SVGProps } from "react";

export type PlaylistIconName =
  | "search"
  | "music"
  | "sun"
  | "moon"
  | "chevron-right"
  | "back"
  | "plus"
  | "check"
  | "dots"
  | "flag"
  | "x";

// Icone proprie della vista playlist (stesso tratto di AppIcon: 24 px, 1.8).
export function PlaylistIcon({
  name,
  ...props
}: { name: PlaylistIconName } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {name === "search" ? (
        <>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m20 20-4.2-4.2" />
        </>
      ) : name === "music" ? (
        <>
          <path d="M9 18V6l10-2v12" />
          <circle cx="6.5" cy="18" r="2.5" />
          <circle cx="16.5" cy="16" r="2.5" />
        </>
      ) : name === "sun" ? (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
        </>
      ) : name === "moon" ? (
        <path d="M20 14.2A8 8 0 0 1 9.8 4 8.5 8.5 0 1 0 20 14.2Z" />
      ) : name === "chevron-right" ? (
        <path d="m9 5 7 7-7 7" />
      ) : name === "back" ? (
        <path d="m15 5-7 7 7 7" />
      ) : name === "plus" ? (
        <path d="M12 5v14M5 12h14" />
      ) : name === "check" ? (
        <path d="m5 12.5 4.2 4.2L19 7" />
      ) : name === "dots" ? (
        <>
          <circle cx="5.5" cy="12" r="1.2" fill="currentColor" />
          <circle cx="12" cy="12" r="1.2" fill="currentColor" />
          <circle cx="18.5" cy="12" r="1.2" fill="currentColor" />
        </>
      ) : name === "flag" ? (
        <>
          <path d="M6 21V4" />
          <path d="M6 4.5h11l-2 4 2 4H6" />
        </>
      ) : (
        <path d="M6 6l12 12M18 6 6 18" />
      )}
    </svg>
  );
}
