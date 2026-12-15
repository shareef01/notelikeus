import { NotesDatabaseOutdatedError } from '@/lib/local/idb';
import { hasPendingEditorSaves } from '@/lib/notes/pendingEditorSaves';
import { useToastStore } from '@/store/toastStore';

/**
 * Runs a note mutation and reports a failure instead of losing it.
 *
 * Every note action resolves through the local store then the remote data source, and the UI
 * invokes them from `void`-ed event handlers, so a rejection had nowhere to go: the note stayed
 * where it was while the handler's success toast (often with an Undo for an action that never
 * happened) was the only feedback.
 * Resolves to whether the action succeeded, for callers whose follow-up work — an undo toast,
 * clearing a selection — is only correct if the write landed.
 */
/** A permanent delete refused because the note on screen was not the one stored. */
export class NoteChangedElsewhereError extends Error {
  constructor() {
    super('Not deleted: this note was changed in another tab. It now shows the latest version.');
    this.name = 'NoteChangedElsewhereError';
  }
}

export async function runNoteAction(label: string, action: () => Promise<void>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    console.warn(`[Notelikeus] ${label} failed:`, error);
    const toasts = useToastStore.getState();
    if (error instanceof NotesDatabaseOutdatedError) {
      // Reloading is offered only when no editor holds words that have not been saved.
      if (hasPendingEditorSaves()) toasts.show(error.message, 'error');
      else toasts.show(error.message, 'error', 'Reload', () => window.location.reload());
    } else {
      toasts.show(error instanceof NoteChangedElsewhereError
        ? error.message
        : `${label} failed. Check your connection and try again.`, 'error');
    }
    return false;
  }
}
