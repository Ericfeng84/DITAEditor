import { useEffect, useState } from 'react';

/**
 * Viewport media-query hook used by the proof-desk responsive shells.
 *
 * Returns `false` when `matchMedia` is unavailable (older jsdom setups) so the desktop layout
 * stays the safe default; callers that need the narrow layout explicitly stub `matchMedia` in
 * their tests.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia?.(query).matches ?? false;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const list = window.matchMedia?.(query);
    if (!list) return;
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(list.matches);
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** At 900px and below the lineage rail becomes a target-language select bar and rows become cards. */
export const COMPACT_QUERY = '(max-width: 900px)';
