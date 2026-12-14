import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runNoteAction } from '@/lib/notes/runNoteAction';
import { useToastStore } from '@/store/toastStore';
import { permanentDeleteMessage, reportPermanentDelete } from '@/screens/main/useNoteActions';

describe('a delete refused because another tab changed the note', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('tells the user why, not to check the connection', async () => {
    const show = vi.spyOn(useToastStore.getState(), 'show');

    await runNoteAction('Delete', async () => {
      reportPermanentDelete(
        { removedIds: [], pendingInCloud: 0, failedIds: ['1'], changedIds: ['1'] }, [], () => '');
    });

    expect(show).toHaveBeenCalledWith(
      'Not deleted: this note was changed in another tab. It now shows the latest version.', 'error');
  });

  it('says so beside the notes that were deleted', () => {
    expect(permanentDeleteMessage('2 notes deleted permanently', 2, 0, 1, 1)).toBe(
      '2 notes deleted permanently. 1 note changed in another tab, so not deleted. The latest version is shown.');
  });
});
