/** Project-owned playlist illustration (card in the program, page header). */
export function PlaylistMark({ className = "moments-mark" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 120" aria-hidden="true">
      <ellipse cx="59" cy="107" rx="42" ry="7" fill="currentColor" opacity=".1" />
      <path d="M17 24q0-6 7-6h58q7 0 7 7v70q0 8-8 8H24q-7 0-7-7z" fill="#fffaf2" />
      <path d="M17 93h64v8H24q-8-4-7-8" fill="#e7d6bd" />
      <path
        d="M26 33h30M26 45h22"
        stroke="#b58a50"
        strokeWidth="5"
        strokeLinecap="round"
        opacity=".9"
      />
      <path d="M26 82h14" stroke="#b58a50" strokeWidth="4" strokeLinecap="round" opacity=".5" />
      <circle cx="76" cy="66" r="34" style={{ fill: "var(--primary)" }} />
      <circle cx="76" cy="66" r="25" fill="none" stroke="#fffaf2" strokeWidth="1.6" opacity=".28" />
      <circle cx="76" cy="66" r="17" fill="none" stroke="#fffaf2" strokeWidth="1.6" opacity=".2" />
      <circle cx="76" cy="66" r="11" fill="#b58a50" />
      <circle cx="76" cy="66" r="3.2" fill="#fffaf2" />
      <path d="M96 20v18" stroke="#b58a50" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M104 14v30" stroke="#b58a50" strokeWidth="4.5" strokeLinecap="round" opacity=".7" />
      <path d="M112 24v10" stroke="#b58a50" strokeWidth="4.5" strokeLinecap="round" opacity=".45" />
    </svg>
  );
}
