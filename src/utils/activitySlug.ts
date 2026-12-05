import { slugify } from "./slugify.ts";

// Short links for activities: gugditalia.it/activities/gran-gala opens the
// activity whose slug is "gran-gala" (2026-12-05, link to share in WhatsApp
// groups). Ids stay the canonical address: the page redirects to them.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const AUTO_ID = /^[A-Za-z0-9]{20}$/u;

/** Firestore auto-id or UUID: read the document directly, no slug lookup. */
export function looksLikeActivityId(value: string) {
  return UUID.test(value) || AUTO_ID.test(value);
}

export interface SlugCandidate {
  id: string;
  slug: string;
  stakeId: string;
  startDate: string;
  endDate: string;
}

/**
 * The activity a slug points to, among public activities. Same slug on
 * several activities (a galà every year, or in two stakes): the preferred
 * stake first, then the next one not yet ended, else the most recent.
 */
export function pickActivityBySlug<T extends SlugCandidate>(
  events: readonly T[],
  rawSlug: string,
  nowIso: string,
  preferredStakeId?: string,
): T | null {
  const slug = slugify(rawSlug);
  if (!slug) return null;
  const matches = events.filter((event) => event.slug === slug);
  if (matches.length === 0) return null;
  const preferred = preferredStakeId
    ? matches.filter((event) => event.stakeId === preferredStakeId)
    : [];
  const pool = preferred.length > 0 ? preferred : matches;
  const upcoming = pool
    .filter((event) => (event.endDate || event.startDate) >= nowIso)
    .sort((left, right) => left.startDate.localeCompare(right.startDate));
  if (upcoming.length > 0) return upcoming[0];
  return [...pool].sort((left, right) => right.startDate.localeCompare(left.startDate))[0];
}
