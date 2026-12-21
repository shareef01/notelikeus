import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  isValidReminderOwnerKey,
  sanitizeReminders,
} from '@/lib/reminders/swReminderPayload';
import {
  attachmentDeferredWorkerPath,
  attachmentWorkerPath,
} from '@/lib/attachments/attachmentObjectKey';
import { useAuthStore } from '@/store/authStore';
import { rescheduleAllReminders } from '@/lib/reminders/reminderScheduler';
import { createEmptyNote, type Note } from '@/types/note';

describe('Web reminder owner binding (P4-SEC-001)', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, guestMode: false, isReady: true });
  });

  it('validates owner keys and strips invalid ownerKey shapes during sanitization', () => {
    expect(isValidReminderOwnerKey('guest')).toBe(true);
    expect(isValidReminderOwnerKey('11111111-2222-3333-4444-555555555555')).toBe(true);
    expect(isValidReminderOwnerKey('')).toBe(false);
    expect(isValidReminderOwnerKey('../escape')).toBe(false);
    expect(isValidReminderOwnerKey('owner with spaces')).toBe(false);
    expect(isValidReminderOwnerKey(null)).toBe(false);

    const sanitized = sanitizeReminders([
      { noteId: '42', fireAt: 2_000_000, ownerKey: 'user-a' },
      { noteId: '43', fireAt: 2_000_000, ownerKey: '../bad' },
      { noteId: '44', fireAt: 2_000_000 },
    ]);
    expect(sanitized).toEqual([
      { noteId: '42', title: 'Reminder', body: 'You have a note reminder', fireAt: 2_000_000, ownerKey: 'user-a' },
      { noteId: '43', title: 'Reminder', body: 'You have a note reminder', fireAt: 2_000_000 },
      { noteId: '44', title: 'Reminder', body: 'You have a note reminder', fireAt: 2_000_000 },
    ]);
  });

  it('tags scheduled reminders with the active ownerKey and sends null ownerKey when signed out', async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    const future = Date.now() + 60_000;
    const note: Note = createEmptyNote({
      id: '7',
      localId: 7,
      title: 'Private',
      content: 'Secret',
      reminderTimestamp: future,
    });

    useAuthStore.setState({
      user: { uid: 'user-a', email: 'a@example.com', displayName: null },
      guestMode: false,
    });
    rescheduleAllReminders([note]);
    await Promise.resolve();
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SYNC_REMINDERS',
      ownerKey: 'user-a',
      reminders: [
        {
          noteId: '7',
          title: 'Reminder',
          body: 'You have a note reminder',
          fireAt: future,
          ownerKey: 'user-a',
        },
      ],
    });

    // Signed out with no guest mode -> sends null ownerKey and empty reminders to sweep notifications.
    useAuthStore.setState({ user: null, guestMode: false });
    rescheduleAllReminders([note]);
    await Promise.resolve();
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SYNC_REMINDERS',
      ownerKey: null,
      reminders: [],
    });
  });
});

describe('Attachment worker path segment validation', () => {
  it('rejects path traversal and malformed ids in v1 and v2 worker paths', () => {
    expect(attachmentWorkerPath('note-1', 'att_1.png')).toBe('/v1/attachments/note-1/att_1.png');
    expect(attachmentDeferredWorkerPath('note-1', 'att_1.png')).toBe('/v2/attachments/note-1/att_1.png');
    expect(() => attachmentWorkerPath('../other', 'att-1')).toThrow('invalid attachment path segment');
    expect(() => attachmentDeferredWorkerPath('note-1', 'a/b')).toThrow('invalid attachment path segment');
    expect(() => attachmentWorkerPath('', 'att-1')).toThrow('invalid attachment path segment');
  });
});
