import { FilterRow } from '@/components/layout/FilterRow';
import { SelectionBar } from '@/components/layout/SelectionBar';
import { ViewModeToggle } from '@/components/layout/ViewModeToggle';
import {
  AccountIcon,
  AddIcon,
  ArchiveIcon,
  CloseIcon,
  MenuIcon,
  SearchIcon,
  TrashIcon,
} from '@/components/icons/Icons';
import { useIsTabletUp } from '@/hooks/useMediaQuery';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import type { ViewColumns } from '@/store/uiStore';
import type { Label } from '@/types/label';
import type { NoteFilter } from '@/types/note';
import { useState, useRef, type FocusEvent, type RefObject } from 'react';

const SEARCH_PLACEHOLDERS: Record<NoteFilter, string> = {
  active: 'Search notes',
  archived: 'Search archive',
  trashed: 'Search trash',
};

interface TopBarProps {
  searchQuery: string;
  /**
   * Whether the list is ranked by relevance. Only free text is ranked: a box holding just
   * operators (`is:pinned`) keeps the chosen sort. Defaults to "the box is not empty".
   */
  rankedByRelevance?: boolean;
  onSearchQueryChange: (query: string) => void;
  currentFilter: NoteFilter;
  listScrolled: boolean;
  sortOrder: 'manual' | 'newest' | 'oldest';
  onSortOrderClick: (anchor: HTMLElement) => void;
  selectedColors: readonly number[];
  onColorToggle: (argb: number) => void;
  onColorsClear: () => void;
  /** See FilterRow: the colours notes use. */
  usedColors?: readonly number[];
  labels: Label[];
  selectedLabelNames: readonly string[];
  onLabelToggle: (name: string) => void;
  onLabelsClear: () => void;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  onOpenFilters?: () => void;
  filterCount?: number;
  onMenuClick: () => void;
  onProfileClick: () => void;
  /** Shown as an avatar initial on the settings control when signed in. */
  userEmail?: string | null;
  viewColumns: ViewColumns;
  onViewColumnsChange: (columns: ViewColumns) => void;
  onNewNote?: () => void;
  showNewNote?: boolean;
  selectionMode?: boolean;
  selectedCount?: number;
  allFilteredSelected?: boolean;
  onClearSelection?: () => void;
  onToggleSelectAll?: () => void;
  onBulkArchive?: () => void;
  onBulkRestore?: () => void;
  onBulkTrash?: () => void;
  onBulkPermanentDelete?: () => void;
  selectionAllPinned?: boolean;
  onBulkPinToggle?: () => void;
  /** Move the one selected note a step; see SelectionBar. */
  onSelectionMoveUp?: () => void;
  onSelectionMoveDown?: () => void;
  recentSearches?: string[];
  onRecentSearchClick?: (query: string) => void;
  onClearRecentSearches?: () => void;
  /**
   * The note list shares the window with a docked editor. The view size switch and the shortcut
   * hint are left out so the search field keeps a usable width; with them, it was 43 px.
   */
  narrow?: boolean;
  /** Sort and filter chips; hidden when the view has no notes to sort or filter. */
  showFilterRow?: boolean;
  /** Optional external ref for the search input (e.g. for keyboard shortcuts). */
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

export function TopBar({
  searchQuery,
  rankedByRelevance,
  onSearchQueryChange,
  currentFilter,
  listScrolled,
  sortOrder,
  onSortOrderClick,
  selectedColors,
  onColorToggle,
  onColorsClear,
  usedColors,
  labels,
  selectedLabelNames,
  onLabelToggle,
  onLabelsClear,
  hasActiveFilters,
  onClearFilters,
  onOpenFilters,
  filterCount,
  onMenuClick,
  onProfileClick,
  userEmail = null,
  viewColumns,
  onViewColumnsChange,
  onNewNote,
  showNewNote = false,
  selectionMode = false,
  selectedCount = 0,
  allFilteredSelected = false,
  onClearSelection,
  onToggleSelectAll,
  onBulkArchive,
  onBulkRestore,
  onBulkTrash,
  onBulkPermanentDelete,
  selectionAllPinned = false,
  onBulkPinToggle,
  onSelectionMoveUp,
  onSelectionMoveDown,
  recentSearches = [],
  onRecentSearchClick,
  onClearRecentSearches,
  searchInputRef: searchInputRefProp,
  showFilterRow = true,
  narrow = false,
}: TopBarProps) {
  // True while focus is anywhere in the search form: the field or the recent-searches panel under
  // it. It used to follow the field alone, closed 200 ms after the field blurred, so Tab from the
  // field into the panel unmounted the button that had just taken focus and dropped focus on
  // <body>: the history was unreachable from the keyboard.
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const internalSearchRef = useRef<HTMLInputElement>(null);
  const searchInputRef = searchInputRefProp ?? internalSearchRef;

  const showRecent =
    !selectionMode && isSearchFocused && recentSearches.length > 0 && !searchQuery;

  const focusStaysInForm = (event: FocusEvent<HTMLFormElement>) =>
    event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (searchQuery.trim() && onRecentSearchClick) {
      onRecentSearchClick(searchQuery.trim());
      searchInputRef.current?.blur();
    }
  };

  const filterRow = !selectionMode && showFilterRow ? (
    <div className={`mx-auto w-full overflow-hidden ${viewColumns === 1 ? 'max-w-content' : 'max-w-board'}`}>
      <FilterRow
        sortOrder={sortOrder}
        onSortOrderClick={onSortOrderClick}
        sortDisabled={rankedByRelevance ?? searchQuery.trim().length > 0}
        selectedColors={selectedColors}
        onColorToggle={onColorToggle}
        onColorsClear={onColorsClear}
        usedColors={usedColors}
        labels={labels}
        selectedLabelNames={selectedLabelNames}
        onLabelToggle={onLabelToggle}
        onLabelsClear={onLabelsClear}
        hasActiveFilters={hasActiveFilters}
        onClearFilters={() => {
          onClearFilters();
          // The chip disappears with the filters; keep focus in the toolbar rather than on <body>.
          searchInputRef.current?.focus({ preventScroll: true });
        }}
        onOpenFilters={onOpenFilters}
        filterCount={filterCount}
      />
    </div>
  ) : null;
  // A phone pins only the search: the filter rows took about 20% of the screen and now scroll
  // away with the notes.
  const pinFilterRow = useIsTabletUp();

  // The rows below carry min-w-0 flex-1. Without it each is a flex item with min-width:auto, so it
  // refuses to shrink below its content: on a 320–390px viewport the search field, the view toggle
  // and the shortcut hint add up to more than the shell and the whole page scrolled sideways
  // (WCAG 1.4.10 reflow). The form and its input already carried min-w-0; these rows were the
  // missing links in that chain.
  return (
    <>
      <header
        className={`sticky top-0 z-30 bg-true-surface pt-safe transition-shadow ${
          listScrolled ? 'shadow-header-scroll' : ''
        }`}
      >
        <div className={`mx-auto flex w-full px-shell ${viewColumns === 1 ? 'max-w-content' : 'max-w-board'}`}>
          {selectionMode && onClearSelection && onToggleSelectAll ? (
            <SelectionBar
              selectedCount={selectedCount}
              allFilteredSelected={allFilteredSelected}
              currentFilter={currentFilter}
              onClearSelection={onClearSelection}
              onToggleSelectAll={onToggleSelectAll}
              onPinToggle={onBulkPinToggle}
              selectionAllPinned={selectionAllPinned}
              onArchive={onBulkArchive}
              onRestore={onBulkRestore}
              onTrash={onBulkTrash}
              onPermanentDelete={onBulkPermanentDelete}
              onMoveUp={onSelectionMoveUp}
              onMoveDown={onSelectionMoveDown}
            />
          ) : (
            <div className="flex h-14 min-w-0 flex-1 items-center gap-2 sm:h-16 sm:gap-3">
              <button
                type="button"
                onClick={onMenuClick}
                className={`tap-target flex size-11 shrink-0 items-center justify-center rounded-full text-brand-muted hover:bg-brand-primary/5 md:hidden ${CHROME_FOCUS}`}
                aria-label="Open menu"
              >
                <MenuIcon size={20} />
              </button>

              <form
                onSubmit={handleSearchSubmit}
                onFocus={(event) => {
                  // Moves inside the form keep whatever Escape decided; only entering it opens.
                  if (!focusStaysInForm(event)) setIsSearchFocused(true);
                }}
                onBlur={(event) => {
                  if (!focusStaysInForm(event)) setIsSearchFocused(false);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !showRecent) return;
                  // Close the history and stay in the field; a second Escape reaches the page.
                  event.stopPropagation();
                  setIsSearchFocused(false);
                  searchInputRef.current?.focus();
                }}
                className="relative flex h-11 min-w-0 flex-1 items-center rounded-full border lg:max-w-3xl border-brand-outline/30 bg-true-surface-variant/65 px-1 shadow-sm transition-all duration-150 focus-within:border-brand-primary/60 focus-within:bg-true-surface focus-within:ring-2 focus-within:ring-brand-primary/25 sm:h-12"
              >
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-brand-muted sm:left-4" aria-hidden>
                  <SearchIcon size={20} />
                </span>
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(event) => onSearchQueryChange(event.target.value)}
                  placeholder={SEARCH_PLACEHOLDERS[currentFilter]}
                  className="min-w-0 flex-1 text-ellipsis bg-transparent pl-9 pr-3 text-base text-brand-primary outline-none placeholder:text-brand-muted focus:outline-none focus:ring-0 sm:pl-10 sm:pr-4"
                  aria-label={SEARCH_PLACEHOLDERS[currentFilter]}
                />

                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => onSearchQueryChange('')}
                    className={`tap-target mr-0.5 flex size-10 sm:size-9 shrink-0 items-center justify-center rounded-full text-brand-muted hover:bg-brand-primary/5 hover:text-brand-primary transition-colors ${CHROME_FOCUS}`}
                    aria-label="Clear search"
                  >
                    <CloseIcon size={18} />
                  </button>
                ) : narrow ? null : (
                  <kbd
                    className="mr-2 hidden select-none rounded border border-brand-outline/25 bg-brand-primary/5 px-1.5 py-0.5 text-[11px] font-semibold text-brand-secondary md:inline-flex"
                    aria-hidden
                  >
                    Ctrl K
                  </kbd>
                )}

                {showRecent ? (
                  <div
                    className="absolute left-0 right-0 top-full z-50 mt-2 rounded-2xl border border-brand-outline/40 bg-true-surface p-3 shadow-elevated animate-in fade-in slide-in-from-top-1 duration-150"
                    role="region"
                    aria-label="Recent searches"
                  >
                    <div className="flex items-center justify-between border-b border-brand-outline/20 pb-2">
                      <span className="text-xs font-semibold text-brand-muted">Recent searches</span>
                      {onClearRecentSearches ? (
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            onClearRecentSearches();
                            // The panel unmounts with the list; keep focus in the field, not <body>.
                            searchInputRef.current?.focus();
                          }}
                          className={`-my-1 rounded-full px-2 py-1 text-xs font-semibold text-brand-primary/80 transition-colors hover:text-brand-primary ${CHROME_FOCUS}`}
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-2.5 max-h-48 overflow-y-auto">
                      {recentSearches.map((query) => (
                        <button
                          key={query}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            onRecentSearchClick?.(query);
                            searchInputRef.current?.blur();
                          }}
                          className={`min-h-8 rounded-full border border-brand-outline/50 bg-true-surface-variant/40 px-3 py-1 text-[13px] font-medium text-brand-secondary transition-colors hover:border-brand-primary/40 hover:bg-brand-primary/10 hover:text-brand-primary ${CHROME_FOCUS}`}
                        >
                          {query}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </form>

              {narrow ? null : (
                <div className="flex shrink-0 lg:ml-auto">
                  <ViewModeToggle value={viewColumns} onChange={onViewColumnsChange} />
                </div>
              )}

              <button
                type="button"
                onClick={onProfileClick}
                className={`tap-target flex size-11 shrink-0 items-center justify-center rounded-full border border-brand-outline/35 bg-true-surface text-brand-primary transition-colors hover:bg-brand-primary/8 ${CHROME_FOCUS}`}
                aria-label="Account and settings"
                title={userEmail ? userEmail : 'Account and settings'}
              >
                <span className="flex size-7.5 items-center justify-center rounded-full bg-brand-primary/14 text-brand-primary">
                  {userEmail ? (
                    <span className="text-[13px] font-bold uppercase leading-none" aria-hidden>
                      {userEmail.charAt(0)}
                    </span>
                  ) : (
                    <AccountIcon size={18} />
                  )}
                </span>
              </button>

              {showNewNote && onNewNote ? (
                <button
                  type="button"
                  onClick={onNewNote}
                  className={`tap-target hidden size-11 shrink-0 items-center justify-center rounded-full bg-brand-primary text-true-surface shadow-sm transition-all duration-150 hover:opacity-95 hover:shadow-card-hover active:scale-[0.97] md:inline-flex ${CHROME_FOCUS}`}
                  aria-label="New note"
                  title="New note"
                >
                  <AddIcon size={20} />
                </button>
              ) : null}
            </div>
          )}
        </div>

        {/* On phones the navigation sits behind the menu drawer, so Archive and Trash had no
            visible name in the chrome — only the search placeholder hinted at the scope. Name the
            current scope next to the pinned search whenever it is not the default Notes list
            (D-11). Above md the sidebar already marks it, so the row is phone-only. */}
        {currentFilter !== 'active' ? (
          <div
            className={`mx-auto flex w-full items-center px-shell pb-2 md:hidden ${
              viewColumns === 1 ? 'max-w-content' : 'max-w-board'
            }`}
            data-mobile-scope={currentFilter}
          >
            <span
              role="status"
              className="inline-flex min-h-7 items-center gap-1.5 rounded-full border border-brand-outline/45 bg-true-surface-variant/65 px-2.5 text-xs font-semibold text-brand-secondary"
            >
              {currentFilter === 'archived' ? (
                <ArchiveIcon size={14} aria-hidden />
              ) : (
                <TrashIcon size={14} aria-hidden />
              )}
              Viewing {currentFilter === 'archived' ? 'Archive' : 'Trash'}
            </span>
          </div>
        ) : null}

        {pinFilterRow ? filterRow : null}

        {listScrolled ? <div className="h-px bg-brand-outline/35" /> : null}
      </header>
      {pinFilterRow || !filterRow ? null : <section aria-label="Sort and filters">{filterRow}</section>}
    </>
  );
}
