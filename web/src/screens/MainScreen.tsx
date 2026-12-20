import { navigateEditor, useEditorHistory } from '@/hooks/useEditorHistory';
import { version as appVersion } from '../../package.json';
import { AddIcon } from '@/components/icons/Icons';

import { ToastHost } from '@/components/feedback/ToastHost';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import { InstallPrompt } from '@/components/layout/InstallPrompt';
import { SyncStatusBanner } from '@/components/layout/SyncStatusBanner';
import { SideDrawer } from '@/components/layout/SideDrawer';
import { FiltersSheet } from '@/components/layout/FiltersSheet';
import { TopBar } from '@/components/layout/TopBar';
import { CloudWipeNotice } from '@/components/notes/CloudWipeNotice';
import { NoteStaggeredGrid } from '@/components/notes/NoteStaggeredGrid';
import { NotesEmptyState } from '@/components/notes/NotesEmptyState';
import { NotesLoadingGrid } from '@/components/notes/NotesLoadingGrid';
import { IgnoredOperatorsNotice, SearchNotice } from '@/components/notes/SearchNotice';
import { SMART_VIEWS, activeSmartView, smartViewCounts, type SmartViewId } from '@/lib/query/smartViews';
import {
  clearedFilters,
  hasActiveFilters as filtersNarrow,
  narrowingEqual,
  sheetFilterCount,
  toggleColor,
  toggleValue,
} from '@/lib/query/noteQuery';
import type { SavedFilter } from '@/lib/query/savedFilters';
import { useNotesStore } from '@/store/notesStore';
import { reloadPage } from '@/lib/notes/reloadPage';
import { useToastStore } from '@/store/toastStore';
import {
  REORDER_BLOCKED_MESSAGE,
  allowsManualReorder,
  hasActiveNoteFilters,
  switchingSortWouldAllowReorder,
} from '@/lib/notes/noteOrder';
import { TrashBanner } from '@/components/notes/TrashBanner';

import { useAuthListener } from '@/hooks/useAuth';

import { useCloudSync } from '@/hooks/useCloudSync';

import { useNotes } from '@/hooks/useNotes';

import { useSettingsStore } from '@/store/settingsStore';

import { useUiStore } from '@/store/uiStore';

import type { Note, NoteFilter } from '@/types/note';
import { labelNameKey } from '@/types/label';
import { MainDialogs, NO_DIALOGS_OPEN, type MainDialogState } from '@/screens/main/MainDialogs';
import { useSettingsRoute } from '@/screens/main/useSettingsRoute';
import { getEmptyState } from '@/screens/main/mainEmptyState';
import { ConfirmDialog } from '@/components/ui/ModalDialog';
import { Button } from '@/components/ui/Button';
import { formatPendingImportDescription } from '@/screens/main/importDescription';
import { useAccountActions } from '@/screens/main/useAccountActions';
import { useNoteActions } from '@/screens/main/useNoteActions';
import { formatUnknownError } from '@/lib/errors/formatUnknownError';
import { retryNotesLoad } from '@/lib/notes/retryNotesLoad';
import { resolveNotesViewState } from '@/screens/main/notesViewState';

import { useIsTabletUp } from '@/hooks/useMediaQuery';
import { useShortcuts } from '@/hooks/useShortcuts';
import { GuestAdoptionDialog } from '@/components/auth/GuestAdoptionDialog';
import { useGuestAdoptionStore } from '@/store/guestAdoptionStore';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SearchResultsAnnouncer } from '@/components/notes/SearchResultsAnnouncer';

const EditorScreen = lazy(() =>
  import('@/screens/EditorScreen').then((module) => ({ default: module.EditorScreen })),
);

const ConflictReviewDialog = lazy(() =>
  import('@/components/notes/ConflictReviewDialog').then((module) => ({
    default: module.ConflictReviewDialog,
  })),
);

const DiagnosticsDialog = lazy(() =>
  import('@/components/settings/DiagnosticsDialog').then((module) => ({
    default: module.DiagnosticsDialog,
  })),
);

export function MainScreen() {
  const guestAdoptionOwner = useGuestAdoptionStore((state) => state.pending?.userId);
  useEditorHistory();
  const { settingsOpen, openSettings, closeSettings } = useSettingsRoute();
  const [settingsSlot, setSettingsSlot] = useState<HTMLDivElement | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const backupInputRef = useRef<HTMLInputElement>(null);

  const { user } = useAuthListener();

  const [dialogs, setDialogs] = useState<MainDialogState>(NO_DIALOGS_OPEN);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const openDialogs = useCallback(
    (patch: Partial<MainDialogState>) => setDialogs((current) => ({ ...current, ...patch })),
    [],
  );

  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);

  const viewColumns = useUiStore((s) => s.viewColumns);

  const listScrolled = useUiStore((s) => s.listScrolled);

  const setDrawerOpen = useUiStore((s) => s.setDrawerOpen);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);

  const setViewColumns = useUiStore((s) => s.setViewColumns);

  const setListScrolled = useUiStore((s) => s.setListScrolled);

  const openNote = useUiStore((s) => s.openNote);
  const openAuthScreen = useUiStore((s) => s.openAuthScreen);
  const setLabelsOpen = useUiStore((s) => s.setLabelsOpen);
  const recentSearches = useUiStore((s) => s.recentSearches);
  const addRecentSearch = useUiStore((s) => s.addRecentSearch);
  const clearRecentSearches = useUiStore((s) => s.clearRecentSearches);
  const savedFilters = useUiStore((s) => s.savedFilters);
  const saveFilter = useUiStore((s) => s.saveFilter);
  const deleteSavedFilter = useUiStore((s) => s.deleteSavedFilter);
  const [filtersSheetOpen, setFiltersSheetOpen] = useState(false);

  const selectedNoteIds = useUiStore((s) => s.selectedNoteIds);
  const toggleNoteSelection = useUiStore((s) => s.toggleNoteSelection);
  const clearSelection = useUiStore((s) => s.clearSelection);
  const toggleSelectAll = useUiStore((s) => s.toggleSelectAll);

  const selectionMode = selectedNoteIds.length > 0;

  const theme = useSettingsStore((s) => s.theme);
  const setThemeBase = useSettingsStore((s) => s.setThemeBase);
  const setAccentColor = useSettingsStore((s) => s.setAccentColor);
  const setAmoled = useSettingsStore((s) => s.setAmoled);

  const cloud = useCloudSync();

  const {
    notes,
    filteredNotes,
    listFilters,
    isFuzzyResult,
    searchText,
    unknownOperators,
    labels,
    filters,
    setSearchQuery,
    updateFilters,
    showLabel,
    setNoteFilter,
    setSortOrder,
    clearFilters,
    isLoading,
    error,
    syncError,
    unreadableNoteIds,
  } = useNotes();
  const errorNeedsReload = useNotesStore((state) => state.error != null && state.errorNeedsReload);

  // The chips offer what the notes in this pile use. Offering the whole library's put Blue and
  // Travel above an Archive with nothing blue or labelled, and each led to an empty list.
  const pileNotes = useMemo(
    () =>
      notes.filter((note) =>
        filters.filter === 'trashed'
          ? note.isTrashed
          : !note.isTrashed && note.isArchived === (filters.filter === 'archived'),
      ),
    [notes, filters.filter],
  );
  const usedColors = useMemo(
    () => [...new Set(pileNotes.filter((note) => note.color !== 0).map((note) => note.color))],
    [pileNotes],
  );
  // Selected labels stay offered, so a filter carried over from another pile can be cleared, and
  // Notes also offers labels no note has yet: one just created is filterable straight away (F15).
  const chipLabels = useMemo(() => {
    const keysOf = (list: Note[]) =>
      new Set(list.flatMap((note) => note.labels.map((label) => labelNameKey(label.name))));
    const inPile = keysOf(pileNotes);
    const onAnyNote = keysOf(notes);
    const selected = new Set((filters.labelNames ?? []).map(labelNameKey));
    return labels.filter((label) => {
      const key = labelNameKey(label.name);
      return inPile.has(key) || selected.has(key) || (filters.filter === 'active' && !onAnyNote.has(key));
    });
  }, [pileNotes, notes, labels, filters.labelNames, filters.filter]);

  const navCounts = useMemo(
    () => ({
      active: notes.filter((note) => !note.isArchived && !note.isTrashed).length,
      archived: notes.filter((note) => note.isArchived && !note.isTrashed).length,
      trashed: notes.filter((note) => note.isTrashed).length,
    }),
    [notes],
  );

  // Kotlin `NoteQuery.hasActiveFilters`: scope, sort, date field and label match do not count.
  const hasActiveFilters = filtersNarrow(filters);

  // A blocking local read error has no notes to place a new one beside; the view only offers Retry/Reload.
  const blockingLoadError = !isLoading && error != null && notes.length === 0;

  /**
   * A new note does not match the current narrowing (search, smart view, colours, labels, flags or
   * dates). Clear it when composing so the note is visible on return instead of silently vanishing,
   * and decline while a blocking load error says nothing can be saved.
   */
  const openNewNote = () => {
    if (blockingLoadError) return;
    if (hasActiveFilters) useNotesStore.getState().setFilters(clearedFilters());
    void navigateEditor(useUiStore.getState().openNewNote);
  };

  // Sort, colour and label filters have nothing to act on in a view without notes; on first run
  // they were nine coloured circles above "Notes you add appear here" (U-08). Kept while loading,
  // so nothing shifts when the notes arrive, and whenever a filter is set, so it can be cleared.
  const showFilterRow = isLoading || navCounts[filters.filter] > 0 || hasActiveFilters;

  const filteredNoteIds = useMemo(() => filteredNotes.map((note) => note.id), [filteredNotes]);

  const allFilteredSelected =
    filteredNotes.length > 0 &&
    filteredNotes.every((note) => selectedNoteIds.includes(note.id));

  const selectedNoteModels = useMemo(
    () =>
      selectedNoteIds
        .map((id) => notes.find((note) => note.id === id))
        .filter((note): note is Note => note != null),
    [notes, selectedNoteIds],
  );

  const selectionAllPinned =
    selectedNoteModels.length > 0 && selectedNoteModels.every((note) => note.isPinned);

  // Kotlin `NoteQuery.allowsManualReorder`: manual sort and nothing narrowing the list. The grid
  // adds the layout half (the drag handle is list-only and hidden while selecting).
  const allowReorder = allowsManualReorder(filters);
  const offerManualSort = switchingSortWouldAllowReorder(filters);

  const handleNavigateFilter = (filter: NoteFilter) => {
    closeSettings({ keepFocus: true });
    clearSelection();
    // Leaving a smart view for a Library pile leaves its query behind too, as native's
    // destinations do; anything else typed in the box stays.
    if (activeSmartView(filters) != null) {
      useNotesStore.getState().setFilters({ filter, searchQuery: '' });
      return;
    }
    setNoteFilter(filter);
  };

  /** A smart view is a destination, not a refinement: it replaces the other filters (Kotlin `SmartView.applyTo`). */
  const handleSmartView = (id: SmartViewId) => {
    const view = SMART_VIEWS.find((candidate) => candidate.id === id);
    if (!view) return;
    closeSettings({ keepFocus: true });
    clearSelection();
    useNotesStore.getState().setFilters({
      ...clearedFilters(),
      filter: 'active',
      searchQuery: view.query,
    });
  };

  /**
   * Restores a saved filter, search box included (Kotlin `applySavedFilter`). Sort is how the user
   * likes to look at lists, not which list this is, so it stays as it is.
   */
  const handleApplySavedFilter = (saved: SavedFilter) => {
    closeSettings({ keepFocus: true });
    clearSelection();
    useNotesStore.getState().setFilters({ ...saved.query });
  };

  const currentSavedFilter =
    savedFilters.find((saved) => narrowingEqual(saved.query, filters))?.name ?? null;

  const currentSmartView = activeSmartView(filters);
  const viewCounts = useMemo(() => smartViewCounts(notes), [notes]);

  const getSelectedSnapshots = () =>
    selectedNoteIds
      .map((id) => notes.find((note) => note.id === id))
      .filter((note): note is Note => note != null)
      .map((note) => ({ ...note }));

  const handleNoteClick = (note: Note) => {
    if (selectionMode) {
      toggleNoteSelection(note.id);
      return;
    }
    void navigateEditor(() => openNote(note.id));
  };

  const handleNoteLongPress = (note: Note) => {
    if (!selectedNoteIds.includes(note.id)) {
      toggleNoteSelection(note.id);
    }
  };

  useEffect(() => {
    // The document owns list scrolling. An unconstrained overflow container here
    // cannot scroll, and overscroll containment traps native touch gestures in it.
    let lastY = window.scrollY;
    const handleScroll = () => {
      const y = window.scrollY;
      setListScrolled(y > 0);
      // The floating Add button sits over the bottom-right of whatever card is passing under it. It
      // steps aside while the list is read downwards and returns on any upward scroll, near the top and
      // at the end of the list.
      const atEnd = window.innerHeight + y >= document.documentElement.scrollHeight - 8;
      // lastY only moves once a threshold is crossed, so a slow drag adds up instead of never counting.
      if (y <= 160 || atEnd || y < lastY - 4) setAddButtonAside(false);
      else if (y > lastY + 6) setAddButtonAside(true);
      else return;
      lastY = y;
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [setListScrolled]);

  const [addButtonAside, setAddButtonAside] = useState(false);
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  const openSortSheet = (anchor: HTMLElement) => {
    setSortAnchor(anchor);
    openDialogs({ sortSheet: true });
  };

  const {
    archiveNote,
    trashNote,
    restoreNote,
    permanentlyDeleteNote,
    emptyTheTrash,
    togglePinNote,
    bulkPinToggle,
    bulkArchive,
    bulkTrash,
    bulkRestore,
    bulkPermanentDelete,
    moveNote,
    reorderComplete,
    moveNoteBy,
  } = useNoteActions({
    notes,
    filteredNotes,
    getSelectedSnapshots,
    selectionAllPinned,
    clearSelection,
    closeEmptyTrashConfirm: () => openDialogs({ emptyTrashConfirm: false }),
    closeBulkDeleteConfirm: () => openDialogs({ bulkDeleteConfirm: false }),
  });

  // The selection bar is the phone's route to Move up / Move down. Under an automatic sort the
  // actions stay and explain themselves, with the one tap that fixes it (native's blocked handle);
  // under a filter there is no such tap, so they are not offered.
  const singleSelectedId = selectedNoteIds.length === 1 ? selectedNoteIds[0] : null;
  const selectionMove = (delta: -1 | 1) => {
    if (singleSelectedId == null) return;
    if (allowReorder) {
      moveNoteBy(singleSelectedId, delta);
      return;
    }
    useToastStore
      .getState()
      .show(REORDER_BLOCKED_MESSAGE, 'default', 'Use manual order', () => setSortOrder('manual'));
  };
  const selectionMoveOffered = singleSelectedId != null && (allowReorder || offerManualSort);

  const {
    signOut,
    exportBackup,
    exportCompleteBackup,
    exportDeviceBackup,
    deleteAccount,
    identityCheck,
    confirmIdentity,
    cancelIdentityCheck,
    prepareImport,
    pendingImport,
    confirmImport,
    cancelImport,
  } = useAccountActions({
    notes,
    userId: user?.uid,
    closeSignOutConfirm: () => openDialogs({ signOutConfirm: false }),
    closeDeleteAccountConfirm: () => openDialogs({ deleteAccountConfirm: false }),
    closeProfile: closeSettings,
  });

  const emptyState = getEmptyState(
    filters.filter,
    hasActiveFilters,
    Boolean(filters.searchQuery),
    Boolean(user),
  );

  const isTabletUp = useIsTabletUp();
  const editorRoute = useUiStore((s) => s.editorRoute);
  const editorLayout = useUiStore((s) => s.editorLayout);
  const activeEditor = editorRoute.mode === 'closed' ? null : editorRoute;
  const dockedEditor = activeEditor != null && isTabletUp && editorLayout === 'dock';

  // Main-screen keys stand aside while a dialog holds the keyboard, and decline (rather than
  // swallow) a key while the editor is open, so Ctrl+F there still opens the browser's find bar.
  const focusSearch = () => {
    if (editorRoute.mode !== 'closed') return false;
    searchInputRef.current?.focus();
  };
  useShortcuts(
    settingsOpen ? [{ key: 'Escape', action: closeSettings }] : [
      { key: '/', action: focusSearch },
      { key: 'k', ctrlOrMeta: true, action: focusSearch },
      { key: 'f', ctrlOrMeta: true, action: focusSearch },
      {
        key: 'n',
        action: () => {
          if (editorRoute.mode !== 'closed' || filters.filter !== 'active' || blockingLoadError) return false;
          openNewNote();
        },
      },
      {
        key: 'Escape',
        action: () => {
          if (editorRoute.mode !== 'closed') return false;
          if (selectionMode) clearSelection();
          else setDrawerOpen(false);
        },
      },
    ],
    { ignoreWhileModalOpen: true },
  );

  return (
    <>
      <div className="flex min-h-screen w-full bg-true-surface">

      <SideDrawer
        open={drawerOpen}
        collapsed={sidebarCollapsed}
        currentFilter={filters.filter}
        onClose={() => setDrawerOpen(false)}
        onToggleCollapse={toggleSidebarCollapsed}
        onNavigate={handleNavigateFilter}
        userEmail={user?.email ?? null}
        onSignIn={() => openAuthScreen('signin')}
        onSignOut={() => openDialogs({ signOutConfirm: true })}
        onEditLabels={() => setLabelsOpen(true)}
        navCounts={navCounts}
        currentSmartView={currentSmartView}
        onSmartView={handleSmartView}
        smartViewCounts={viewCounts}
        savedFilters={savedFilters}
        currentSavedFilter={currentSavedFilter}
        onApplySavedFilter={handleApplySavedFilter}
        onDeleteSavedFilter={deleteSavedFilter}
        onOpenSettings={() => { setDrawerOpen(false); openSettings(); }}
        settingsActive={settingsOpen}

      />

      {/* Settings takes the notes' place, so the sidebar it was opened from stays beside it. The
          notes stay laid out underneath, only hidden, so closing Settings returns to the same
          scroll position. On a phone the drawer is closed and Settings covers the screen. */}
      <div className="relative flex min-h-screen min-w-0 flex-1">
        <div
          style={settingsOpen ? { visibility: 'hidden' } : undefined}
          inert={settingsOpen}
          className={`flex min-w-0 flex-1 flex-col transition-[max-width] duration-300 ease-out ${
            dockedEditor
              ? 'max-w-[min(26rem,38%)] border-r border-brand-outline/60 xl:max-w-[min(30rem,36%)]'
              : ''
          }`}
        >
          <TopBar
            searchQuery={filters.searchQuery ?? ''}
            rankedByRelevance={searchText.length > 0}
            showFilterRow={showFilterRow && !blockingLoadError}
            narrow={Boolean(dockedEditor)}
          onSearchQueryChange={setSearchQuery}
          currentFilter={filters.filter}
          listScrolled={listScrolled}
          sortOrder={filters.sortOrder ?? 'manual'}
          onSortOrderClick={openSortSheet}
          selectedColors={filters.colors ?? []}
          onColorToggle={(argb) => updateFilters({ colors: toggleColor(filters.colors ?? [], argb) })}
          onColorsClear={() => updateFilters({ colors: [] })}
          usedColors={usedColors}
          labels={chipLabels}
          selectedLabelNames={filters.labelNames ?? []}
          onLabelToggle={(name) => updateFilters({ labelNames: toggleValue(filters.labelNames ?? [], name) })}
          onLabelsClear={() => updateFilters({ labelNames: [] })}
          onOpenFilters={() => setFiltersSheetOpen(true)}
          filterCount={sheetFilterCount(filters)}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={clearFilters}
          onMenuClick={() => setDrawerOpen(true)}
          onProfileClick={openSettings}
          userEmail={user?.email ?? null}
          viewColumns={viewColumns}
          onViewColumnsChange={setViewColumns}
          onNewNote={openNewNote}
          showNewNote={filters.filter === 'active' && !blockingLoadError}
          selectionMode={selectionMode}
          selectedCount={selectedNoteIds.length}
          allFilteredSelected={allFilteredSelected}
          onClearSelection={clearSelection}
          onToggleSelectAll={() => toggleSelectAll(filteredNoteIds)}
          selectionAllPinned={selectionAllPinned}
          onBulkPinToggle={() => void bulkPinToggle()}
          onBulkArchive={() => void bulkArchive()}
          onBulkRestore={() => void bulkRestore()}
          onBulkTrash={() => void bulkTrash()}
          onBulkPermanentDelete={() => openDialogs({ bulkDeleteConfirm: true })}
          onSelectionMoveUp={selectionMoveOffered ? () => selectionMove(-1) : undefined}
          onSelectionMoveDown={selectionMoveOffered ? () => selectionMove(1) : undefined}
          recentSearches={recentSearches}
          onRecentSearchClick={(query) => {
            setSearchQuery(query);
            addRecentSearch(query);
          }}
          onClearRecentSearches={clearRecentSearches}
          searchInputRef={searchInputRef}
        />

        <SyncStatusBanner />

        <InstallPrompt />

        {user?.uid ? <CloudWipeNotice userId={user.uid} /> : null}

        {filters.filter === 'trashed' && filteredNotes.length > 0 ? (
          <TrashBanner onEmptyTrash={() => openDialogs({ emptyTrashConfirm: true })} />
        ) : null}

        <main

          className="flex-1"

        >
          <h1 className="sr-only">
            {filters.filter === 'archived' ? 'Archive' : filters.filter === 'trashed' ? 'Trash' : 'Notes'}
          </h1>

          <div
            className={`mx-auto w-full ${
              viewColumns === 1 ? 'max-w-3xl' : 'max-w-board'
            }`}
          >
            <SearchResultsAnnouncer query={searchText} count={filteredNotes.length} loading={isLoading} />
            {(() => {
              // Both channels go through the formatter, not just the blocking one: either can
              // carry a value that came out of a thrown object, and `[object Object]` is not a
              // sentence to put in front of a user.
              const displayError = error
                ? formatUnknownError(error, 'Could not load notes. Please try again.')
                : null;
              const displaySyncError = syncError
                ? formatUnknownError(syncError, 'Could not sync notes. Please try again.')
                : null;
              const view = resolveNotesViewState({
                isLoading,
                error: displayError,
                syncError: displaySyncError,
                notesCount: notes.length,
                filteredCount: filteredNotes.length,
              });

              if (view.kind === 'loading') {
                return <NotesLoadingGrid viewPreference={viewColumns} />;
              }

              if (view.kind === 'blocking-error') {
                return (
                  <div className="flex flex-col items-center justify-center px-shell py-16 text-center">
                    <p role="alert" className="mb-4 max-w-md text-sm text-red-700 dark:text-red-400">
                      {view.message}
                    </p>
                    <button
                      type="button"
                      onClick={errorNeedsReload ? () => reloadPage() : () => void retryNotesLoad()}
                      className="rounded-full border border-brand-outline/50 bg-brand-primary/10 px-4 py-2 text-sm font-semibold text-brand-primary transition-colors hover:bg-brand-primary/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary"
                    >
                      {errorNeedsReload ? 'Reload' : 'Retry'}
                    </button>
                  </div>
                );
              }

              return (
                <>
                  {unreadableNoteIds.length > 0 ? (
                    <div className="px-shell mb-3">
                      {/* Not a sync warning and not a load error: retrying re-reads the same
                          rows with the same key. The one thing worth saying is that the notes
                          have not been deleted, so nobody wipes the profile trying to fix it. */}
                      <p
                        role="status"
                        className="rounded-note border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-sm text-amber-700 sm:px-4 dark:text-amber-400"
                      >
                        {unreadableNoteIds.length === 1
                          ? '1 note could not be unlocked on this device and is not shown.'
                          : `${unreadableNoteIds.length} notes could not be unlocked on this device and are not shown.`}{' '}
                        They are still saved here, and still in the cloud if you sync. Signing in
                        on this browser, or opening the app where it already works, restores them.
                      </p>
                    </div>
                  ) : null}

                  {view.syncWarning ? (
                    <div className="px-shell mb-3">
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-note border border-red-500/25 bg-red-500/5 px-3 py-2.5 sm:px-4">
                      <p role="status" className="min-w-0 flex-1 text-sm text-red-700 dark:text-red-400">
                        {view.syncWarning}
                      </p>
                      <button
                        type="button"
                        onClick={errorNeedsReload ? () => reloadPage() : () => void retryNotesLoad()}
                        className="shrink-0 rounded-full border border-brand-outline/50 bg-brand-primary/10 px-3 py-1.5 text-xs font-semibold text-brand-primary transition-colors hover:bg-brand-primary/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary"
                      >
                        {errorNeedsReload ? 'Reload' : 'Retry'}
                      </button>
                      </div>
                    </div>
                  ) : null}

                  <IgnoredOperatorsNotice operators={unknownOperators} />

                  {view.kind === 'empty' ? (
                    <NotesEmptyState
                      message={emptyState.message}
                      subtitle={emptyState.subtitle}
                      icon={emptyState.icon}
                      recentSearches={emptyState.showRecentSearches ? recentSearches : []}
                      onRecentSearchClick={(query) => {
                        setSearchQuery(query);
                        addRecentSearch(query);
                      }}
                      action={
                        emptyState.showClearFilters ? (
                          <Button
                            variant="secondary"
                            onClick={clearFilters}
                          >
                            Clear filters
                          </Button>
                        ) : emptyState.showCreate ? (
                          <Button
                            variant="primary"
                            onClick={openNewNote}
                          >
                            New note
                          </Button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <>
                      {isFuzzyResult ? (
                        <SearchNotice query={searchText} />
                      ) : null}
                      <NoteStaggeredGrid
                        // Everything that describes the list comes from the filters it was computed
                        // from, which trail the search box while the user types.
                        notes={filteredNotes}
                        viewPreference={viewColumns}
                        docked={Boolean(dockedEditor)}
                        filter={listFilters.filter}
                        sortOrder={listFilters.sortOrder ?? 'manual'}
                        onNoteClick={handleNoteClick}
                        onNoteLongPress={handleNoteLongPress}
                        onNoteToggleSelect={(note) => toggleNoteSelection(note.id)}
                        selectedNoteIds={selectedNoteIds}
                        selectionMode={selectionMode}
                        onLabelClick={showLabel}
                        listActions={{
                          onArchive: (note) => void archiveNote(note),
                          onTrash: (note) => void trashNote(note),
                          onRestore: (note) => void restoreNote(note),
                          onPermanentDelete: (note) => void permanentlyDeleteNote(note),
                          onPinToggle: (note) => void togglePinNote(note),
                        }}
                        searchQuery={searchText}
                        allowReorder={allowReorder}
                        onMoveNote={moveNote}
                        onReorderComplete={reorderComplete}
                        onMoveNoteBy={moveNoteBy}
                      />
                    </>
                  )}
                </>
              );
            })()}
          </div>

        </main>

        {filters.filter === 'active' && !selectionMode && !blockingLoadError ? (
          <button
            type="button"
            onClick={openNewNote}
            onFocus={() => setAddButtonAside(false)}
            data-aside={addButtonAside || undefined}
            className={`fixed z-20 flex size-14 items-center justify-center rounded-2xl bg-brand-primary text-true-surface shadow-elevated transition-all duration-150 motion-reduce:transition-none hover:opacity-95 active:scale-95 data-[aside]:not-focus-visible:pointer-events-none data-[aside]:not-focus-visible:translate-y-20 data-[aside]:not-focus-visible:opacity-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] right-[calc(1.5rem+env(safe-area-inset-right,0px))] md:hidden ${CHROME_FOCUS}`}
            aria-label="Add note"
          >
            <AddIcon size={28} />
          </button>
        ) : null}
        </div>

        {activeEditor ? (
          // Keep the same editor mounted when its presentation changes. The dock stays one
          // viewport tall so its controls remain in reach while the library scrolls.
          <div
            style={settingsOpen ? { visibility: 'hidden' } : undefined}
            inert={settingsOpen}
            className={dockedEditor
            ? 'sticky top-0 h-dvh min-w-0 flex-1 self-start bg-true-surface'
            : 'contents'}>
            <ErrorBoundary
              variant="overlay"
              allowClearData={false}
              onDismiss={() => useUiStore.getState().closeEditor()}
            >
              <Suspense fallback={null}>
                <EditorScreen
                  key={activeEditor.mode === 'new' ? 'new' : activeEditor.noteId}
                  route={activeEditor}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : null}

        {settingsOpen ? <div ref={setSettingsSlot} className="absolute inset-0" /> : null}
      </div>
      </div>

      {/* Mounted per opening, so the sheet starts fresh: no half-typed name, no label search. */}
      {filtersSheetOpen ? <FiltersSheet
        open
        onClose={() => setFiltersSheetOpen(false)}
        filters={filters}
        onChange={updateFilters}
        onClearAll={clearFilters}
        labels={labels}
        matchCount={filteredNotes.length}
        savedFilters={savedFilters}
        onApplySaved={handleApplySavedFilter}
        onDeleteSaved={deleteSavedFilter}
        onSave={(name) => saveFilter(name, filters)}
      /> : null}

      <GuestAdoptionDialog />

      <MainDialogs
        open={dialogs}
        onOpenChange={openDialogs}
        sortAnchor={sortAnchor}
        settingsOpen={settingsOpen}
        onCloseSettings={closeSettings}
        settingsContainer={settingsSlot}
        noteCount={notes.length}
        trashedCount={navCounts.trashed}
        selectedCount={selectedNoteIds.length}
        viewColumns={viewColumns}
        onViewColumnsSelect={setViewColumns}
        sortOrder={filters.sortOrder ?? 'manual'}
        onSortSelect={setSortOrder}
        reorderBlockedByFilters={hasActiveNoteFilters(filters)}
        theme={theme}
        onThemeBaseChange={setThemeBase}
        onAccentChange={setAccentColor}
        onAmoledChange={setAmoled}
        isSignedIn={cloud.isSignedIn}
        isGuest={cloud.isGuest}
        userEmail={cloud.userEmail}
        syncStatus={cloud.status}
        onExportBackup={exportBackup}
        onExportCompleteBackup={exportCompleteBackup}
        onExportDeviceBackup={() => void exportDeviceBackup()}
        onShowDiagnostics={() => setShowDiagnostics(true)}
        onImportBackup={() => backupInputRef.current?.click()}
        onSignIn={() => openAuthScreen('signin')}
        onSignOut={(deleteCloudData) => void signOut(deleteCloudData)}
        onDeleteAccount={deleteAccount}
        identityCheck={identityCheck}
        onConfirmIdentity={confirmIdentity}
        onCancelIdentityCheck={cancelIdentityCheck}
        onEmptyTrash={() => void emptyTheTrash()}
        onBulkPermanentDelete={() => void bulkPermanentDelete()}
      />

      <Suspense fallback={null}>
        <ConflictReviewDialog />
        {showDiagnostics ? (
          <DiagnosticsDialog
            open={showDiagnostics}
            appVersion={appVersion}
            onClose={() => setShowDiagnostics(false)}
          />
        ) : null}
      </Suspense>

      <ToastHost deferred={guestAdoptionOwner != null && guestAdoptionOwner === user?.uid} />

      <input

        ref={backupInputRef}
        type="file"
        accept="application/json,.json,.nlkbak,application/zip"
        className="hidden"
        onChange={(event) => {

          const file = event.target.files?.[0];

          event.target.value = '';

          if (file) void prepareImport(file);

        }}

      />

      <ConfirmDialog
        open={pendingImport != null}
        title={
          pendingImport == null
            ? 'Import backup'
            : `Import ${pendingImport.result.notesImported} note${
                pendingImport.result.notesImported === 1 ? '' : 's'
              } as new notes?`
        }
        description={formatPendingImportDescription(pendingImport)}
        confirmLabel="Import"
        tone="primary"
        onCancel={cancelImport}
        onConfirm={() => void confirmImport()}
      />

    </>

  );

}
