import { useAuthListener, useAuthSync } from '@/hooks/useAuth';
import { navigateEditor } from '@/hooks/useEditorHistory';
import { useGuestLocalNotesBootstrap } from '@/hooks/useGuestLocalNotesBootstrap';
import { useNotesSync } from '@/hooks/useNotesSync';
import { usePendingDeletedAccountCleanup } from '@/hooks/usePendingDeletedAccountCleanup';
import { isSupabaseBackendEnabled } from '@/lib/supabase/env';
import { startCrossTabNotesSync } from '@/lib/local/crossTabNotes';
import { MainScreen } from '@/screens/MainScreen';
import { ThemeApplier } from '@/components/theme/ThemeApplier';
import { AppSplash } from '@/components/boot/AppSplash';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import { ToastHost } from '@/components/feedback/ToastHost';
import { useUiStore } from '@/store/uiStore';
import { hadSessionLastLoad } from '@/lib/auth/sessionHint';
import { lazy, Suspense, useEffect, useState } from 'react';
import {
  consumeReminderHandoff,
  isValidReminderHandoffToken,
} from '@/lib/reminders/reminderHandoff';
import { isValidReminderOwnerKey } from '@/lib/reminders/swReminderPayload';
import { WARNING_ALERT } from '@/lib/ui/alertStyles';

const AUTH_READY_TIMEOUT_MS = 8_000;

const AuthScreen = lazy(() =>
  import('@/screens/AuthScreen').then((module) => ({ default: module.AuthScreen })),
);
const LabelsScreen = lazy(() =>
  import('@/screens/LabelsScreen').then((module) => ({ default: module.LabelsScreen })),
);

const remoteReady = isSupabaseBackendEnabled();

export default function App() {
  const authScreen = useUiStore((s) => s.authScreen);
  const labelsOpen = useUiStore((s) => s.labelsOpen);
  const setLabelsOpen = useUiStore((s) => s.setLabelsOpen);
  const openNewNote = useUiStore((s) => s.openNewNote);
  const openNote = useUiStore((s) => s.openNote);
  const closeAuthScreen = useUiStore((s) => s.closeAuthScreen);
  const { user, userId, isReady: authReady, isGuest } = useAuthListener();
  const activeOwnerKey = userId ?? (isGuest ? 'guest' : null);
  const [authTimedOut, setAuthTimedOut] = useState(false);
  const [hadSession] = useState(hadSessionLastLoad);

  const assumeSignedIn = !authReady && hadSession;

  useAuthSync();
  useNotesSync(remoteReady);
  useGuestLocalNotesBootstrap(remoteReady);
  const deletedAccountCleanup = usePendingDeletedAccountCleanup();
  useEffect(() => startCrossTabNotesSync(), []);

  useEffect(() => {
    if (authReady) {
      setAuthTimedOut(false);
      return;
    }
    const timer = window.setTimeout(() => setAuthTimedOut(true), AUTH_READY_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [authReady]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('new') === '1') {
      openNewNote();
      window.history.replaceState({}, '', window.location.pathname);
      return;
    }
    // Cold-start reminder handoff: opaque single-use token stored in CacheStorage (P4-SEC-001-B).
    const reminderToken = params.get('reminder');
    if (reminderToken !== null) {
      if (!isGuest && !authReady) return;
      window.history.replaceState({}, '', window.location.pathname);
      if (!isValidReminderHandoffToken(reminderToken)) return;
      let cancelled = false;
      void consumeReminderHandoff(reminderToken, activeOwnerKey).then((resolvedNoteId) => {
        if (!cancelled && resolvedNoteId) {
          openNote(resolvedNoteId);
        }
      });
      return () => {
        cancelled = true;
      };
    }
    const noteId = params.get('note');
    if (!noteId || !/^\d+$/.test(noteId)) return;
    // Reject legacy ?owner= query links if owner does not match; never propagate ?owner=.
    const expectedOwner = params.get('owner');
    if (expectedOwner !== null) {
      if (!isGuest && !authReady) return;
      window.history.replaceState({}, '', window.location.pathname);
      if (isValidReminderOwnerKey(expectedOwner) && expectedOwner === activeOwnerKey) {
        openNote(noteId);
      }
      return;
    }
    openNote(noteId);
    window.history.replaceState({}, '', window.location.pathname);
  }, [activeOwnerKey, authReady, isGuest, openNewNote, openNote]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as { type?: string; noteId?: string; ownerKey?: unknown } | null;
      // Same id shape the ?note= deep link above requires, plus owner binding so a stale
      // notification from another account cannot open the active account's note (P4-SEC-001).
      if (
        data?.type === 'OPEN_NOTE' &&
        typeof data.noteId === 'string' &&
        /^\d+$/.test(data.noteId) &&
        isValidReminderOwnerKey(data.ownerKey) &&
        data.ownerKey === activeOwnerKey
      ) {
        const { noteId } = data;
        void navigateEditor(() => openNote(noteId));
      }
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [activeOwnerKey, openNote]);

  const themeApplier = <ThemeApplier />;

  if (!remoteReady) {
    return (
      <div className="flex min-h-full items-center justify-center bg-true-surface p-6">
        {themeApplier}
        <p className={`${WARNING_ALERT} max-w-md px-4 py-3 text-center text-sm`}>
          Copy web/.env.example to web/.env and set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.
        </p>
      </div>
    );
  }

  if (!isGuest && !authReady && !hadSession) {
    return (
      <>
        {themeApplier}
        <AppSplash />
        {authTimedOut ? (
          <div className="fixed inset-x-0 bottom-16 flex flex-col items-center gap-3 px-6 text-center">
            <p className="max-w-xs text-xs text-brand-muted">
              This is taking longer than expected. It's safe to reload — nothing has been changed
              yet.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-note border border-brand-outline/50 px-4 py-2 text-sm font-semibold text-brand-primary transition-colors hover:bg-brand-primary/5"
            >
              Reload
            </button>
          </div>
        ) : null}
      </>
    );
  }

  if (!user && !isGuest && !assumeSignedIn) {
    return (
      <>
        {themeApplier}
        <ErrorBoundary allowClearData={false}>
          <Suspense fallback={<AppSplash />}>
            <AuthScreen
              mode="signin"
              mandatory
              deletedAccountCleanup={{
                pending: deletedAccountCleanup.pending,
                busy: deletedAccountCleanup.busy,
                failed: deletedAccountCleanup.failed,
                onRetry: deletedAccountCleanup.retry,
              }}
            />
          </Suspense>
        </ErrorBoundary>
        {/* The gate is outside MainScreen, which is the only other place a ToastHost is mounted:
            without this, a resumed deleted-account cleanup on reload had no visible success
            notice (QA3-03 / G-P3-03). */}
        <ToastHost />
      </>
    );
  }

  return (
    <>
      {themeApplier}
      <MainScreen />
      {authScreen ? (
        <ErrorBoundary
          variant="overlay"
          allowClearData={false}
          onDismiss={closeAuthScreen}
        >
          <Suspense fallback={null}>
            <AuthScreen mode={authScreen} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {labelsOpen ? (
        <ErrorBoundary
          variant="overlay"
          allowClearData={false}
          onDismiss={() => setLabelsOpen(false)}
        >
          <Suspense fallback={null}>
            <LabelsScreen onClose={() => setLabelsOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </>
  );
}
