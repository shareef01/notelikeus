import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  SEARCH_ANNOUNCE_DELAY_MS,
  SearchResultsAnnouncer,
} from '@/components/notes/SearchResultsAnnouncer';
import { NotesEmptyState } from '@/components/notes/NotesEmptyState';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** UX27-38: search results and "No matching notes" were shown but never announced. */
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const region = () => container.querySelector('[role="status"]')!;
const render = (query: string, count: number, loading = false) =>
  act(() => root.render(createElement(SearchResultsAnnouncer, { query, count, loading })));
const settle = () => act(() => { vi.advanceTimersByTime(SEARCH_ANNOUNCE_DELAY_MS); });

it('reads out the count once the query rests, and stays mounted and empty without a search', () => {
  render('', 12);
  expect(region()).not.toBeNull();
  expect(region().textContent).toBe('');

  render('g', 5);
  render('ga', 3);
  expect(region().textContent).toBe(''); // nothing while typing
  settle();
  expect(region().textContent).toBe('3 notes found');

  render('gar', 1);
  settle();
  expect(region().textContent).toBe('1 note found');

  render('garx', 0);
  settle();
  expect(region().textContent).toBe('No matching notes');

  render('', 12);
  expect(region().textContent).toBe('');
});

it('says nothing while the notes are still loading', () => {
  render('garden', 0, true);
  settle();
  expect(region().textContent).toBe('');
});

it('shows recent searches next to the empty state action (UX27-39)', () => {
  act(() =>
    root.render(
      createElement(NotesEmptyState, {
        message: 'No matching notes',
        action: createElement('button', null, 'Clear filters'),
        recentSearches: ['garden'],
      }),
    ),
  );
  expect(container.textContent).toContain('Recent searches');
  expect(container.textContent).toContain('garden');
});
