/**
 * Review search honesty (PR46 retest).
 * Typing fired one heavy server search per letter; while the cold
 * server worked, the old count (13,779) and old groups stayed on
 * screen, so search looked broken. Now: wait 300ms after typing,
 * and while searching say so — never show the old count as the
 * matching count.
 */
export const SEARCH_DEBOUNCE_MS = 300;

export function searchCountLabel(input: {
  search: string;
  matching: number;
  overall: number;
  searching: boolean;
}): string {
  const q = input.search.trim();
  if (input.searching) {
    // Cleared search still loading: never show the old count as the
    // new total (round 3). Say searching, with no stale number.
    return q ? `Searching for “${q}”…` : 'Searching… loading the latest rows.';
  }
  if (q) {
    return `${input.matching.toLocaleString()} rows match “${q}” · ${input.overall.toLocaleString()} still need your OK`;
  }
  return `${input.overall.toLocaleString()} rows need your OK`;
}
