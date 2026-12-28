import { createRoot } from 'react-dom/client';
import { BootGate } from '@/components/boot/BootGate';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import './styles/globals.css';
import { startReminderOpenListener } from '@/lib/reminders/reminderOpenRequest';
import { whenEditorSavesSettled } from '@/lib/notes/pendingEditorSaves';
import { useNotesStore } from '@/store/notesStore';
import {
  getCachedThumbnailCount,
  getTotalActiveThumbnailRefCount,
} from '@/lib/attachments/attachmentThumbnailCache';
import { storePendingAttachment } from '@/lib/attachments/pendingAttachmentStore';
import {
  delayNextOwnerClearForTests,
  failNextOwnerClearForTests,
  putNotes,
} from '@/lib/local/notesLocalRepository';
import { failNextPendingAttachmentsClearForTests } from '@/lib/local/pendingAttachmentRepository';

if (import.meta.env.MODE === 'e2e' || import.meta.env.DEV) {
  (window as unknown as { __NOTELIKEUS_NOTES_STORE__?: typeof useNotesStore }).__NOTELIKEUS_NOTES_STORE__ = useNotesStore;
  (window as unknown as {
    __NOTELIKEUS_THUMBNAIL_METRICS__?: {
      getCachedThumbnailCount: typeof getCachedThumbnailCount;
      getTotalActiveThumbnailRefCount: typeof getTotalActiveThumbnailRefCount;
      storePendingAttachment: typeof storePendingAttachment;
    };
  }).__NOTELIKEUS_THUMBNAIL_METRICS__ = {
    getCachedThumbnailCount,
    getTotalActiveThumbnailRefCount,
    storePendingAttachment,
  };
  // e2e/performance.spec.ts seeds a large library on disk to time a cold start from it.
  (window as unknown as { __NOTELIKEUS_LOCAL_NOTES__?: { putNotes: typeof putNotes } }).__NOTELIKEUS_LOCAL_NOTES__ = {
    putNotes,
  };
}

if (import.meta.env.MODE === 'e2e') {
  // Strictly the e2e build: lets the Playwright deleted-account lanes fail or hold the owner
  // clear so the real product path (fail-closed hide, blocking Retry, retry idempotency and an
  // A→B switch during cleanup) is exercised instead of a test-only shortcut.
  (
    window as unknown as {
      __NOTELIKEUS_TEST_FAULTS__?: {
        failNextOwnerClear: () => void;
        delayNextOwnerClear: (ms: number) => void;
        failNextPendingAttachmentsClear: () => void;
      };
    }
  ).__NOTELIKEUS_TEST_FAULTS__ = {
    failNextOwnerClear: () => failNextOwnerClearForTests(),
    delayNextOwnerClear: (ms: number) => delayNextOwnerClearForTests(ms),
    failNextPendingAttachmentsClear: () => failNextPendingAttachmentsClearForTests(),
  };
}

// Before the app mounts: a reminder clicked while this page starts arrives as a single message.
startReminderOpenListener();

const root = document.getElementById('root')!;

createRoot(root).render(
  <ErrorBoundary>
    <BootGate />
  </ErrorBoundary>,
);

void (async () => {
  try {
    const { registerSW } = await import('virtual:pwa-register');
    // Auto-reload when a new SW is waiting. The "Reload" toast only mounts inside
    // the signed-in shell — on the login gate users would otherwise stay stuck on
    // a precached AuthScreen forever and never see new UI (e.g. test login).
    // The reload waits until no open editor holds an edit that has not reached IndexedDB: the
    // editor's own flush on pagehide is async, and a reload does not wait for it.
    //
    // A first visit starts uncontrolled: the first worker claims the page later, so Workbox's
    // `controlling` event for a later update carries `isUpdate: false` and the plugin never reloads
    // it. For those pages, reload once on the controller change that follows our skipWaiting
    // request. A worker can only be waiting once another one is active, so the initial claim is
    // already behind us; a reload loop is impossible because the reloaded page is controlled
    // (`firstVisit` is false) and `reloadRequested` allows one reload per page load.
    const firstVisit = navigator.serviceWorker?.controller == null;
    let reloadRequested = false;
    const reloadOnce = () => {
      if (reloadRequested) return;
      reloadRequested = true;
      void whenEditorSavesSettled().then(() => window.location.reload());
    };
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        if (firstVisit) {
          navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, { once: true });
        }
        void whenEditorSavesSettled().then(() => updateSW(true));
      },
      // Every open tab reloads when the new worker takes over, including tabs that did not ask for
      // it, so each waits for its own editor too.
      onNeedReload() {
        reloadOnce();
      },
      onOfflineReady() {
        console.info('[PWA] App ready to work offline.');
      },
    });
  } catch (error) {
    console.warn('[PWA] Service worker registration failed:', error);
  }
})();
