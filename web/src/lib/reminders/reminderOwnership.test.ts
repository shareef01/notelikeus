import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  isValidReminderOwnerKey,
  sanitizeReminders,
  type SwReminder,
} from '@/lib/reminders/swReminderPayload';
import {
  SwReminderManager,
  type SwReminderStorage,
} from '@/lib/reminders/swReminderManager';
import {
  consumeReminderHandoff,
  createReminderHandoff,
  isValidReminderHandoffToken,
  REMINDER_HANDOFF_TTL_MS,
} from '@/lib/reminders/reminderHandoff';
import {
  attachmentDeferredWorkerPath,
  attachmentWorkerPath,
} from '@/lib/attachments/attachmentObjectKey';
import { useAuthStore } from '@/store/authStore';
import { rescheduleAllReminders } from '@/lib/reminders/reminderScheduler';
import { createEmptyNote, type Note } from '@/types/note';

class FakeOwnerReminderStorage implements SwReminderStorage {
  public reminders: SwReminder[] = [];
  public ownerKey: string | null = null;

  async load(): Promise<SwReminder[]> {
    return this.reminders.map((r) => ({ ...r }));
  }

  async save(reminders: SwReminder[]): Promise<void> {
    this.reminders = reminders.map((r) => ({ ...r }));
  }

  async loadOwner(): Promise<string | null> {
    return this.ownerKey;
  }

  async saveOwner(ownerKey: string | null): Promise<void> {
    this.ownerKey = ownerKey;
  }
}

function createFakeCacheStorage(): CacheStorage {
  const cachesMap = new Map<string, Map<string, Response>>();
  return {
    async open(name: string) {
      let store = cachesMap.get(name);
      if (!store) {
        store = new Map();
        cachesMap.set(name, store);
      }
      return {
        async match(key: RequestInfo | URL) {
          const hit = store.get(String(key));
          return hit ? hit.clone() : undefined;
        },
        async put(key: RequestInfo | URL, response: Response) {
          store.set(String(key), response.clone());
        },
        async delete(key: RequestInfo | URL) {
          return store.delete(String(key));
        },
      } as unknown as Cache;
    },
  } as unknown as CacheStorage;
}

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

  it('tags scheduled reminders with the active ownerKey and sweeps on sign-out and guest transition', async () => {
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

    // Account-to-guest transition sweeps departing account reminders immediately.
    useAuthStore.getState().enterGuestMode();
    await Promise.resolve();
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SYNC_REMINDERS',
      ownerKey: 'guest',
      reminders: [],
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

describe('P4-SEC-001-A: SwReminderManager owner concurrency and race invariants', () => {
  it('prunes overdue departing-owner reminders BEFORE fireDue and sweeps notifications strictly AFTER sync', async () => {
    const storage = new FakeOwnerReminderStorage();
    let nowMs = 1_000_000;
    const events: string[] = [];

    // Simulate a persisted overdue reminder for account A that came due while SW was idle.
    storage.ownerKey = 'user-a';
    storage.reminders = [
      { noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 5_000, ownerKey: 'user-a' },
    ];

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        events.push(`fire:${r.ownerKey}:${r.noteId}`);
      },
      onDismissOtherOwners: async (owner) => {
        events.push(`dismiss:${owner ?? 'null'}`);
      },
    });

    // Sign-out arrives: must prune A's overdue reminder without firing it, then sweep displayed notifications.
    await manager.syncReminders([], null);
    expect(events).toEqual(['dismiss:null']);
    expect(storage.reminders).toEqual([]);
    expect(storage.ownerKey).toBeNull();

    // Account switch A -> B with an overdue reminder for A and a future reminder for B:
    storage.ownerKey = 'user-a';
    storage.reminders = [
      { noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-a' },
    ];
    const restarted = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        events.push(`fire:${r.ownerKey}:${r.noteId}`);
      },
      onDismissOtherOwners: async (owner) => {
        events.push(`dismiss:${owner ?? 'null'}`);
      },
    });
    events.length = 0;

    await restarted.syncReminders(
      [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-b' }],
      'user-b',
    );
    expect(events).toEqual(['dismiss:user-b']);
    expect(storage.reminders).toHaveLength(1);
    expect(storage.reminders[0]?.ownerKey).toBe('user-b');

    manager.destroy();
    restarted.destroy();
  });

  it('discards delayed timer callbacks from a departed owner and rejects stale mismatched sync payloads', async () => {
    const storage = new FakeOwnerReminderStorage();
    let nowMs = 2_000_000;
    const fired: SwReminder[] = [];
    const scheduledCallbacks: Array<() => void> = [];

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      setTimeoutFn: (cb) => {
        scheduledCallbacks.push(cb);
        return scheduledCallbacks.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeoutFn: () => {},
      fireNotification: async (r) => {
        fired.push(r);
      },
    });

    await manager.syncReminders(
      [{ noteId: '9', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 5_000, ownerKey: 'user-a' }],
      'user-a',
    );
    expect(scheduledCallbacks).toHaveLength(1);

    // Switch to guest before A's timer fires.
    await manager.syncReminders([], 'guest');

    // A's delayed timer callback fires anyway after clock advances — must be discarded.
    nowMs += 10_000;
    scheduledCallbacks[0]!();
    await manager.whenIdle();
    expect(fired).toEqual([]);

    // Stale sync payload carrying A's reminders while active owner is guest must fail closed.
    await manager.syncReminders(
      [{ noteId: '9', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 5_000, ownerKey: 'user-a' }],
      'guest',
    );
    expect(storage.reminders).toEqual([]);
    expect(fired).toEqual([]);

    manager.destroy();
  });

  it('fails closed for legacy ownerless reminders on SW restart while preserving active-owner delivery', async () => {
    const storage = new FakeOwnerReminderStorage();
    let nowMs = 3_000_000;
    const fired: SwReminder[] = [];

    storage.ownerKey = 'user-a';
    storage.reminders = [
      // Legacy ownerless reminder must never fire.
      { noteId: '10', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000 },
      // Legitimate active-owner overdue reminder must still fire.
      { noteId: '11', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-a' },
    ];

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        fired.push(r);
      },
    });

    await manager.catchUpReminders();
    expect(fired.map((r) => `${r.ownerKey}:${r.noteId}`)).toEqual(['user-a:11']);
    expect(storage.reminders).toEqual([]);

    manager.destroy();
  });
});

describe('P4-SEC-001-B: Opaque single-use cold-start reminder handoff', () => {
  it('resolves valid matching-owner handoff once without exposing UUID or noteId in the token', async () => {
    const cacheStorage = createFakeCacheStorage();
    const uuid = '11111111-2222-3333-4444-555555555555';
    let nowMs = 5_000_000;

    const token = await createReminderHandoff('42', uuid, { cacheStorage, now: () => nowMs });
    expect(token).not.toBeNull();
    expect(isValidReminderHandoffToken(token)).toBe(true);
    expect(token!).not.toContain(uuid);
    expect(token!).not.toContain('42');

    // Matching owner consumes the handoff successfully.
    const resolved = await consumeReminderHandoff(token!, uuid, { cacheStorage, now: () => nowMs });
    expect(resolved).toBe('42');

    // Replay of the same token fails closed.
    const replayed = await consumeReminderHandoff(token!, uuid, { cacheStorage, now: () => nowMs });
    expect(replayed).toBeNull();
  });

  it('rejects owner mismatch, expired TTL, and malformed tokens', async () => {
    const cacheStorage = createFakeCacheStorage();
    let nowMs = 6_000_000;

    // Owner mismatch consumes and rejects.
    const mismatchToken = await createReminderHandoff('77', 'user-a', { cacheStorage, now: () => nowMs });
    expect(await consumeReminderHandoff(mismatchToken!, 'user-b', { cacheStorage, now: () => nowMs })).toBeNull();
    // Subsequent attempt by original owner also fails because mismatch consumed the single-use token.
    expect(await consumeReminderHandoff(mismatchToken!, 'user-a', { cacheStorage, now: () => nowMs })).toBeNull();

    // Expired TTL fails closed.
    const expiredToken = await createReminderHandoff('88', 'user-a', { cacheStorage, now: () => nowMs });
    nowMs += REMINDER_HANDOFF_TTL_MS + 1;
    expect(await consumeReminderHandoff(expiredToken!, 'user-a', { cacheStorage, now: () => nowMs })).toBeNull();

    // Malformed token / invalid ownerKey / invalid noteId fail closed.
    expect(await createReminderHandoff('../bad', 'user-a', { cacheStorage })).toBeNull();
    expect(await createReminderHandoff('88', '../bad', { cacheStorage })).toBeNull();
    expect(await consumeReminderHandoff('not-a-valid-hex-token', 'user-a', { cacheStorage })).toBeNull();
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
