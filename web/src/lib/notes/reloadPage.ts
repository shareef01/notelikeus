import { hasPendingEditorSaves } from '@/lib/notes/pendingEditorSaves';
import { useToastStore } from '@/store/toastStore';

/**
 * Reloads to the newer build that holds the notes database. An open editor may hold words that are not
 * saved yet, and that database cannot take them, so reloading would drop them: say where to copy them
 * from instead (the editor's own notice has Copy draft).
 */
export function reloadPage(reload: () => void = () => window.location.reload()): void {
  if (hasPendingEditorSaves()) {
    useToastStore
      .getState()
      .show('A note is open with text that is not saved. Copy it from that note first, then reload.', 'error');
    return;
  }
  reload();
}
