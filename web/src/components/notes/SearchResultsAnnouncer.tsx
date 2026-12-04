import { useEffect, useState } from 'react';

/** How long the query must rest before the count is read out: one announcement per search, not per key. */
export const SEARCH_ANNOUNCE_DELAY_MS = 600;

export function searchResultsMessage(query: string, count: number): string {
  if (!query.trim()) return '';
  if (count === 0) return 'No matching notes';
  return count === 1 ? '1 note found' : `${count} notes found`;
}

/**
 * Says how many notes a search found, or that it found none (UX27-38). The region is always mounted
 * — a live region that appears with its text is often not read — and stays empty without a search.
 */
export function SearchResultsAnnouncer({ query, count, loading }: { query: string; count: number; loading: boolean }) {
  const [message, setMessage] = useState('');
  const next = loading ? '' : searchResultsMessage(query, count);
  useEffect(() => {
    if (!next) {
      setMessage('');
      return;
    }
    const timer = setTimeout(() => setMessage(next), SEARCH_ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [next]);
  return (
    <p className="sr-only" role="status" aria-live="polite" data-testid="search-results-status">
      {message}
    </p>
  );
}
