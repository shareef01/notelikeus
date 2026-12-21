import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  commitAuthoritativeOwnerTransition,
  readAuthoritativeOwnerState,
  saveAuthoritativeOwnerState,
  type AuthoritativeOwnerState,
} from '@/lib/reminders/reminderCoordDb';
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
  pruneExpiredReminderHandoffs,
  REMINDER_HANDOFF_TTL_MS,
} from '@/lib/reminders/reminderHandoff';
import {
  attachmentDeferredWorkerPath,
  attachmentWorkerPath,
} from '@/lib/attachments/attachmentObjectKey';
import { useAuthStore } from '@/store/authStore';
import {
  rescheduleAllReminders,
  setAuthoritativeReminderOwner,
} from '@/lib/reminders/reminderScheduler';
import { createEmptyNote, type Note } from '@/types/note';

class IndexedDbBackedReminderStorage implements SwReminderStorage {
  public reminders: SwReminder[] = [];
  private readonly idb: IDBFactory;

  constructor(idb: IDBFactory) {
    this.idb = idb;
  }

  async load(): Promise<SwReminder[]> {
    return this.reminders.map((r) => ({ ...r }));
  }

  async save(reminders: SwReminder[]): Promise<void> {
    this.reminders = reminders.map((r) => ({ ...r }));
  }

  loadOwnerState(): Promise<AuthoritativeOwnerState | null> {
    return readAuthoritativeOwnerState({ indexedDB: this.idb });
  }

  async saveOwnerState(state: AuthoritativeOwnerState): Promise<void> {
    await saveAuthoritativeOwnerState(state, { indexedDB: this.idb });
  }
}

describe('Web reminder owner binding & scheduler coordination (P4-SEC-001)', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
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

  it('separates authoritative SET_REMINDER_OWNER from ordinary SYNC_REMINDERS and blocks stale tabs', async () => {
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

    // Authoritative sign-in establishes generation 1 for user-a.
    useAuthStore.setState({
      user: { uid: 'user-a', email: 'a@example.com', displayName: null },
      guestMode: false,
    });
    const stateA = await setAuthoritativeReminderOwner('user-a');
    expect(stateA).toEqual({ ownerKey: 'user-a', generation: 1 });
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SET_REMINDER_OWNER',
      ownerKey: 'user-a',
      generation: 1,
    });

    // Ordinary sync for matching active owner posts SYNC_REMINDERS with generation 1.
    rescheduleAllReminders([note]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SYNC_REMINDERS',
      ownerKey: 'user-a',
      generation: 1,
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

    // Another tab signs out (authoritative transition -> null, generation 2).
    const stateOut = await setAuthoritativeReminderOwner(null);
    expect(stateOut).toEqual({ ownerKey: null, generation: 2 });

    // Stale Tab A (still locally thinking user-a is signed in) calls rescheduleAllReminders -> fails closed, posts nothing.
    postMessage.mockClear();
    rescheduleAllReminders([note]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(postMessage).not.toHaveBeenCalled();

    // Entering guest mode authoritatively transitions to guest (generation 3).
    useAuthStore.getState().enterGuestMode();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SET_REMINDER_OWNER',
      ownerKey: 'guest',
      generation: 3,
    });
  });
});

describe('P4-SEC-001-A: Cross-tab authoritative ownership and concurrency invariants', () => {
  it('1) rejects stale Tab A sync after Tab B signs out and prunes overdue reminders before fireDue', async () => {
    const idb = new IDBFactory();
    const storage = new IndexedDbBackedReminderStorage(idb);
    let nowMs = 1_000_000;
    const events: string[] = [];

    const gen1 = await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    expect(gen1).toEqual({ ownerKey: 'user-a', generation: 1 });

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

    await manager.setAuthoritativeOwner('user-a', 1);
    await manager.syncReminders(
      [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 1_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    events.length = 0;

    // Reminder becomes overdue, then Tab B signs out (generation 2 -> null).
    nowMs += 5_000;
    const gen2 = await commitAuthoritativeOwnerTransition(null, { indexedDB: idb });
    expect(gen2).toEqual({ ownerKey: null, generation: 2 });
    const acceptedSignOut = await manager.setAuthoritativeOwner(null, 2);
    expect(acceptedSignOut).toBe(true);
    expect(events).toEqual(['dismiss:null']);
    expect(storage.reminders).toEqual([]);

    // Stale Tab A sends SYNC_REMINDERS with generation 1 -> rejected, cannot re-establish user-a.
    const acceptedStale = await manager.syncReminders(
      [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(acceptedStale).toBe(false);
    expect(storage.reminders).toEqual([]);
    expect(await readAuthoritativeOwnerState({ indexedDB: idb })).toEqual({ ownerKey: null, generation: 2 });

    manager.destroy();
  });

  it('2) rejects stale Tab A sync after Tab B switches accounts (even before Tab B postMessage arrives)', async () => {
    const idb = new IDBFactory();
    const storage = new IndexedDbBackedReminderStorage(idb);
    const nowMs = 2_000_000;
    const dismissed: Array<string | null> = [];

    await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async () => {},
      onDismissOtherOwners: async (owner) => {
        dismissed.push(owner);
      },
    });

    await manager.setAuthoritativeOwner('user-a', 1);
    await manager.syncReminders(
      [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );

    // Tab B commits account switch to user-b (generation 2) in IndexedDB, but its postMessage has NOT arrived yet.
    const gen2 = await commitAuthoritativeOwnerTransition('user-b', { indexedDB: idb });
    expect(gen2).toEqual({ ownerKey: 'user-b', generation: 2 });

    // Stale Tab A sends SYNC_REMINDERS(user-a, gen=1): SW reads IndexedDB, adopts gen 2, prunes A, and rejects A!
    const acceptedStale = await manager.syncReminders(
      [{ noteId: '2', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(acceptedStale).toBe(false);
    expect(storage.reminders).toEqual([]);
    expect(dismissed[dismissed.length - 1]).toBe('user-b');

    manager.destroy();
  });

  it('3) serializes concurrent cross-tab owner transitions with strictly unique monotonic generations', async () => {
    const idb = new IDBFactory();
    const [t1, t2, t3] = await Promise.all([
      commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb }),
      commitAuthoritativeOwnerTransition('user-b', { indexedDB: idb }),
      commitAuthoritativeOwnerTransition('guest', { indexedDB: idb }),
    ]);

    const committed = [t1, t2, t3].filter((s): s is AuthoritativeOwnerState => s !== null);
    expect(committed).toHaveLength(3);
    expect(committed.map((c) => c.generation).sort((a, b) => a - b)).toEqual([1, 2, 3]);

    const finalState = await readAuthoritativeOwnerState({ indexedDB: idb });
    const winning = committed.find((c) => c.generation === 3);
    expect(finalState).toEqual(winning);
  });

  it('4) rejects equal-generation conflicting owner messages and 5) ordinary sync changing owner', async () => {
    const idb = new IDBFactory();
    const storage = new IndexedDbBackedReminderStorage(idb);
    const nowMs = 3_000_000;

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async () => {},
    });

    // Ordinary sync before any authoritative owner is established must fail closed.
    const orphanSync = await manager.syncReminders(
      [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(orphanSync).toBe(false);
    expect(storage.reminders).toEqual([]);

    // Establish user-a at generation 1.
    await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    expect(await manager.setAuthoritativeOwner('user-a', 1)).toBe(true);

    // Equal-generation conflicting owner on SET_REMINDER_OWNER must be rejected.
    expect(await manager.setAuthoritativeOwner('user-b', 1)).toBe(false);

    // Equal-generation conflicting owner on SYNC_REMINDERS must be rejected.
    expect(
      await manager.syncReminders(
        [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-b' }],
        'user-b',
        1,
      ),
    ).toBe(false);

    // Higher-generation ordinary SYNC_REMINDERS cannot advance ownership state.
    expect(
      await manager.syncReminders(
        [{ noteId: '1', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 60_000, ownerKey: 'user-b' }],
        'user-b',
        2,
      ),
    ).toBe(false);
    expect(storage.reminders).toEqual([]);

    manager.destroy();
  });

  it('6) persists authoritative state across SW restart, fails closed on legacy ownerless, and 7) delivers legitimate active-owner reminders', async () => {
    const idb = new IDBFactory();
    const storage = new IndexedDbBackedReminderStorage(idb);
    let nowMs = 4_000_000;
    const fired: SwReminder[] = [];

    await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    storage.reminders = [
      // Legacy ownerless reminder must fail closed.
      { noteId: '10', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000 },
      // Departed owner reminder must fail closed.
      { noteId: '11', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-old' },
      // Legitimate active-owner overdue reminder must deliver.
      { noteId: '12', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-a' },
    ];

    // Simulate brand-new SwReminderManager instance after SW termination/restart.
    const restarted = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        fired.push(r);
      },
    });

    await restarted.catchUpReminders();
    expect(fired.map((r) => `${r.ownerKey}:${r.noteId}`)).toEqual(['user-a:12']);
    expect(storage.reminders).toEqual([]);

    // Legitimate active-owner sync with matching generation succeeds.
    const ok = await restarted.syncReminders(
      [{ noteId: '13', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 30_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(ok).toBe(true);
    expect(storage.reminders).toHaveLength(1);
    expect(storage.reminders[0]?.noteId).toBe('13');

    restarted.destroy();
  });
});

describe('P4-SEC-001-B: Atomic cross-context IndexedDB handoff consumption', () => {
  it('allows at most one successful consumer across independent concurrent IndexedDB connections', async () => {
    const sharedIdb = new IDBFactory();
    const uuid = '11111111-2222-3333-4444-555555555555';
    const nowMs = 5_000_000;

    const noteId = '987654321012345';
    const token = await createReminderHandoff(noteId, uuid, { indexedDB: sharedIdb, now: () => nowMs });
    expect(token).not.toBeNull();
    expect(isValidReminderHandoffToken(token)).toBe(true);
    expect(token!).not.toContain(uuid);
    expect(token!).not.toContain(noteId);

    // Simulate 4 independent contexts opening separate IndexedDB connections concurrently to consume the same token.
    const results = await Promise.all([
      consumeReminderHandoff(token!, uuid, { indexedDB: sharedIdb, now: () => nowMs }),
      consumeReminderHandoff(token!, uuid, { indexedDB: sharedIdb, now: () => nowMs }),
      consumeReminderHandoff(token!, uuid, { indexedDB: sharedIdb, now: () => nowMs }),
      consumeReminderHandoff(token!, uuid, { indexedDB: sharedIdb, now: () => nowMs }),
    ]);

    expect(results.filter((r) => r === noteId)).toHaveLength(1);
    expect(results.filter((r) => r === null)).toHaveLength(3);

    // Subsequent replay fails closed.
    expect(await consumeReminderHandoff(token!, uuid, { indexedDB: sharedIdb, now: () => nowMs })).toBeNull();
  });

  it('fails closed on owner mismatch, TTL expiry, malformed tokens, and storage/transaction failures', async () => {
    const sharedIdb = new IDBFactory();
    let nowMs = 6_000_000;

    // Owner mismatch consumes and rejects.
    const mismatchToken = await createReminderHandoff('77', 'user-a', { indexedDB: sharedIdb, now: () => nowMs });
    expect(await consumeReminderHandoff(mismatchToken!, 'user-b', { indexedDB: sharedIdb, now: () => nowMs })).toBeNull();
    expect(await consumeReminderHandoff(mismatchToken!, 'user-a', { indexedDB: sharedIdb, now: () => nowMs })).toBeNull();

    // Expired TTL fails closed.
    const expiredToken = await createReminderHandoff('88', 'user-a', { indexedDB: sharedIdb, now: () => nowMs });
    nowMs += REMINDER_HANDOFF_TTL_MS + 1;
    expect(await consumeReminderHandoff(expiredToken!, 'user-a', { indexedDB: sharedIdb, now: () => nowMs })).toBeNull();

    // Malformed inputs fail closed.
    expect(await createReminderHandoff('../bad', 'user-a', { indexedDB: sharedIdb })).toBeNull();
    expect(await createReminderHandoff('88', '../bad', { indexedDB: sharedIdb })).toBeNull();
    expect(await consumeReminderHandoff('not-a-valid-hex-token', 'user-a', { indexedDB: sharedIdb })).toBeNull();

    // Storage/transaction failure fails closed (never returns payload without durable commit).
    const brokenIdb = {
      open: () => {
        throw new Error('Simulated IndexedDB open failure');
      },
    } as unknown as IDBFactory;
    expect(await createReminderHandoff('88', 'user-a', { indexedDB: brokenIdb })).toBeNull();
    expect(
      await consumeReminderHandoff('0123456789abcdef0123456789abcdef', 'user-a', { indexedDB: brokenIdb }),
    ).toBeNull();
  });

  it('performs bounded cleanup of abandoned expired entries without removing valid entries', async () => {
    const sharedIdb = new IDBFactory();
    let nowMs = 7_000_000;

    await createReminderHandoff('1', 'user-a', { indexedDB: sharedIdb, now: () => nowMs, ttlMs: 1_000 });
    await createReminderHandoff('2', 'user-a', { indexedDB: sharedIdb, now: () => nowMs, ttlMs: 1_000 });
    const liveToken = await createReminderHandoff('3', 'user-a', {
      indexedDB: sharedIdb,
      now: () => nowMs,
      ttlMs: REMINDER_HANDOFF_TTL_MS,
    });

    nowMs += 5_000;
    const pruned = await pruneExpiredReminderHandoffs({ indexedDB: sharedIdb, now: () => nowMs });
    expect(pruned).toBe(2);

    // Valid unexpired handoff remains intact and consumable once.
    expect(await consumeReminderHandoff(liveToken!, 'user-a', { indexedDB: sharedIdb, now: () => nowMs })).toBe('3');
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
