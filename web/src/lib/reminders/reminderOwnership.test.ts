import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  commitAuthoritativeOwnerTransition,
  readAuthoritativeOwnerState,
  readAuthoritativeOwnerStateStrict,
  saveAuthoritativeOwnerState,
  type AuthoritativeOwnerState,
} from '@/lib/reminders/reminderCoordDb';
import { forgetSignedIn, rememberSignedIn } from '@/lib/auth/sessionHint';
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
    const stateA = await setAuthoritativeReminderOwner('user-a', {
      verifyLiveOwner: async (owner) => owner === 'user-a',
    });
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
    const stateOut = await setAuthoritativeReminderOwner(null, {
      verifyLiveOwner: async () => true,
    });
    expect(stateOut).toEqual({ ownerKey: null, generation: 2 });

    // Stale Tab A (still locally thinking user-a is signed in) calls rescheduleAllReminders -> fails closed, posts nothing.
    postMessage.mockClear();
    rescheduleAllReminders([note]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(postMessage).not.toHaveBeenCalled();

    // Entering guest mode authoritatively transitions to guest (generation 3).
    forgetSignedIn();
    useAuthStore.setState({ user: null, guestMode: false });
    useAuthStore.getState().enterGuestMode();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SET_REMINDER_OWNER',
      ownerKey: 'guest',
      generation: 3,
    });
  });
});

describe('reminders of notes that load before their owner is stored', () => {
  const postMessage = vi.fn();
  const future = Date.now() + 3_600_000;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const noteWithReminder = (id: string) =>
    createEmptyNote({ id, localId: Number(id), reminderTimestamp: future });
  const signIn = (uid: string) =>
    useAuthStore.setState({
      user: { uid, email: `${uid}@example.com`, displayName: null },
      guestMode: false,
    });
  const storeOwner = (uid: string | null) =>
    setAuthoritativeReminderOwner(uid, { verifyLiveOwner: async () => true });
  const syncs = () =>
    postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === 'SYNC_REMINDERS')
      .map(({ ownerKey, generation, reminders }) => ({
        ownerKey,
        generation,
        noteIds: reminders.map((reminder: SwReminder) => reminder.noteId),
      }));

  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    postMessage.mockClear();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });
    useAuthStore.setState({ user: null, guestMode: false, isReady: true });
    rescheduleAllReminders([]);
  });

  it('are scheduled once the owner is stored, after the worker knows the owner', async () => {
    signIn('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    await settle();
    expect(postMessage).not.toHaveBeenCalled();

    await storeOwner('user-a');
    await settle();
    expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual([
      'SET_REMINDER_OWNER',
      'SYNC_REMINDERS',
    ]);
    expect(syncs()).toEqual([{ ownerKey: 'user-a', generation: 1, noteIds: ['7'] }]);
  });

  it('are scheduled when the owner is stored while the first attempt is still reading', async () => {
    signIn('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    await storeOwner('user-a');
    await settle();
    expect(syncs().at(-1)).toEqual({ ownerKey: 'user-a', generation: 1, noteIds: ['7'] });
  });

  it('use the newest notes when they changed again before the owner was stored', async () => {
    signIn('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    rescheduleAllReminders([noteWithReminder('8')]);
    await settle();
    await storeOwner('user-a');
    await settle();
    expect(syncs()).toEqual([{ ownerKey: 'user-a', generation: 1, noteIds: ['8'] }]);
  });

  it('are never handed over for the next account', async () => {
    signIn('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    await settle();
    signIn('user-b');
    await storeOwner('user-b');
    await settle();
    expect(syncs()).toEqual([]);
  });

  it('are forgotten when the account signs out before its owner was stored', async () => {
    signIn('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    await settle();
    useAuthStore.setState({ user: null });
    await storeOwner(null);
    signIn('user-a');
    await storeOwner('user-a');
    await settle();
    expect(syncs()).toEqual([]);
  });

  it('are not sent again after they were delivered', async () => {
    signIn('user-a');
    await storeOwner('user-a');
    rescheduleAllReminders([noteWithReminder('7')]);
    await settle();
    await storeOwner('user-a');
    await settle();
    expect(syncs()).toHaveLength(1);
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

  it('8) prevents a stale tab from initiating a new authoritative transition after another tab signs out or switches accounts', async () => {
    const sharedIdb = new IDBFactory();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    // Simulate shared browser session owned by user-a, then switched to user-b by Tab B.
    let liveSessionOwner: string | null = 'user-a';
    const verifyAgainstSharedSession = async (candidate: string | null) => candidate === liveSessionOwner;

    const s1 = await setAuthoritativeReminderOwner('user-a', {
      indexedDB: sharedIdb,
      verifyLiveOwner: verifyAgainstSharedSession,
    });
    expect(s1).toEqual({ ownerKey: 'user-a', generation: 1 });

    // Tab B switches to user-b (live shared session is now user-b).
    liveSessionOwner = 'user-b';
    const s2 = await setAuthoritativeReminderOwner('user-b', {
      indexedDB: sharedIdb,
      verifyLiveOwner: verifyAgainstSharedSession,
    });
    expect(s2).toEqual({ ownerKey: 'user-b', generation: 2 });

    // Stale Tab A wakes up with an old user-a callback and tries to reclaim authoritative ownership.
    postMessage.mockClear();
    const staleAttempt = await setAuthoritativeReminderOwner('user-a', {
      indexedDB: sharedIdb,
      verifyLiveOwner: verifyAgainstSharedSession,
    });
    expect(staleAttempt).toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
    expect(await readAuthoritativeOwnerState({ indexedDB: sharedIdb })).toEqual({
      ownerKey: 'user-b',
      generation: 2,
    });

    // Stale guest tab cannot clobber a signed-in session (rememberSignedIn set by another tab).
    rememberSignedIn();
    useAuthStore.setState({ user: null, guestMode: true });
    const staleGuestAttempt = await setAuthoritativeReminderOwner('guest', {
      indexedDB: sharedIdb,
    });
    expect(staleGuestAttempt).toBeNull();
    expect(await readAuthoritativeOwnerState({ indexedDB: sharedIdb })).toEqual({
      ownerKey: 'user-b',
      generation: 2,
    });
    forgetSignedIn();
  });

  it('9) keeps same-owner commits idempotent while strictly bumping generation across A -> B -> A', async () => {
    const idb = new IDBFactory();
    const a1 = await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    const a1Repeat = await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    const b2 = await commitAuthoritativeOwnerTransition('user-b', { indexedDB: idb });
    const a3 = await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });

    expect(a1).toEqual({ ownerKey: 'user-a', generation: 1 });
    expect(a1Repeat).toEqual({ ownerKey: 'user-a', generation: 1 });
    expect(b2).toEqual({ ownerKey: 'user-b', generation: 2 });
    expect(a3).toEqual({ ownerKey: 'user-a', generation: 3 });
  });

  it('10) TOCTOU mitigation: aborts handleTimerFired when another tab signs out during persistCurrentState', async () => {
    const idb = new IDBFactory();
    let nowMs = 3_000_000;
    const fired: SwReminder[] = [];
    const dismissed: Array<string | null> = [];
    let signOutOnSave = false;

    const storage: SwReminderStorage = {
      load: async () => [],
      save: async () => {
        if (signOutOnSave) {
          signOutOnSave = false;
          // Simulate Tab B committing sign-out to shared IndexedDB while SW is awaiting CacheStorage save.
          await commitAuthoritativeOwnerTransition(null, { indexedDB: idb });
        }
      },
      loadOwnerState: () => readAuthoritativeOwnerStateStrict({ indexedDB: idb }),
      saveOwnerState: async (state) => {
        await saveAuthoritativeOwnerState(state, { indexedDB: idb });
      },
    };

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      setTimeoutFn: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: () => {},
      fireNotification: async (r) => {
        fired.push(r);
      },
      onDismissOtherOwners: async (owner) => {
        dismissed.push(owner);
      },
    });

    await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    await manager.setAuthoritativeOwner('user-a', 1);
    await manager.syncReminders(
      [{ noteId: '50', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 10_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );

    nowMs += 15_000;
    signOutOnSave = true;
    const token = manager.getActiveTimerToken('50');
    await manager.handleTimerFired('50', token, nowMs - 5_000);

    // Must NOT deliver notification after sign-out committed during persistCurrentState.
    expect(fired).toEqual([]);
    expect(dismissed).toContain(null);
    manager.destroy();
  });

  it('11) TOCTOU mitigation: aborts remaining overdue reminders in fireDue if owner switches mid-loop', async () => {
    const idb = new IDBFactory();
    const storage = new IndexedDbBackedReminderStorage(idb);
    const nowMs = 4_000_000;
    const fired: SwReminder[] = [];
    const dismissed: Array<string | null> = [];

    await commitAuthoritativeOwnerTransition('user-a', { indexedDB: idb });
    storage.reminders = [
      { noteId: '60', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 2_000, ownerKey: 'user-a' },
      { noteId: '61', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-a' },
    ];

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        fired.push(r);
        // Simulate Tab B switching to user-b while the first notification is being delivered.
        if (r.noteId === '60') {
          await commitAuthoritativeOwnerTransition('user-b', { indexedDB: idb });
        }
      },
      onDismissOtherOwners: async (owner) => {
        dismissed.push(owner);
      },
    });

    await manager.catchUpReminders();
    // Second overdue reminder for user-a must NOT be delivered after user-b became authoritative.
    expect(fired.map((r) => r.noteId)).toEqual(['60']);
    expect(dismissed).toContain('user-b');
    manager.destroy();
  });

  it('12) fails closed when IndexedDB authoritative owner read fails in SwReminderManager', async () => {
    let nowMs = 4_500_000;
    let shouldFailOwnerRead = false;
    const fired: SwReminder[] = [];
    let storedOwner: { ownerKey: string | null; generation: number } | null = {
      ownerKey: 'user-a',
      generation: 1,
    };

    const storage: SwReminderStorage = {
      load: async () => [],
      save: async () => {},
      loadOwnerState: async () => {
        if (shouldFailOwnerRead) {
          throw new Error('Simulated IndexedDB transaction abort');
        }
        return storedOwner;
      },
      saveOwnerState: async (state) => {
        storedOwner = state;
      },
    };

    const manager = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      setTimeoutFn: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: () => {},
      fireNotification: async (r) => {
        fired.push(r);
      },
    });

    await manager.setAuthoritativeOwner('user-a', 1);
    const syncedOk = await manager.syncReminders(
      [{ noteId: '70', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 10_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(syncedOk).toBe(true);

    // IndexedDB becomes unavailable -> sync, timer fire, and catch-up MUST all fail closed.
    shouldFailOwnerRead = true;
    const syncWhileBroken = await manager.syncReminders(
      [{ noteId: '71', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 20_000, ownerKey: 'user-a' }],
      'user-a',
      1,
    );
    expect(syncWhileBroken).toBe(false);

    nowMs += 15_000;
    await manager.handleTimerFired('70', manager.getActiveTimerToken('70'), nowMs - 5_000);
    await manager.catchUpReminders();
    expect(fired).toEqual([]);
    manager.destroy();
  });

  it('13) Barrier CAS: Tab A verified before Tab B switches to B cannot overwrite IndexedDB with stale owner A', async () => {
    const sharedIdb = new IDBFactory();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    // Establish initial gen 1 for guest/initial state so Tab A starts from gen 1.
    await commitAuthoritativeOwnerTransition('guest', { indexedDB: sharedIdb });

    let liveOwner: string | null = 'user-a';
    let releaseTabACommit!: () => void;
    let tabAReachedPreCommit!: () => void;
    const tabAPreCommitReached = new Promise<void>((resolve) => {
      tabAReachedPreCommit = resolve;
    });
    const tabACommitGate = new Promise<void>((resolve) => {
      releaseTabACommit = resolve;
    });

    // Tab A verifies user-a (passes) and pauses right before committing (lock disabled to test CAS directly).
    const tabAPromise = setAuthoritativeReminderOwner('user-a', {
      indexedDB: sharedIdb,
      useWebLocks: false,
      verifyLiveOwner: async (c) => c === liveOwner,
      onBeforeCommit: async () => {
        tabAReachedPreCommit();
        await tabACommitGate;
      },
    });

    await tabAPreCommitReached;

    // Tab B switches to user-b and commits gen 2 while Tab A is paused after pre-verification.
    liveOwner = 'user-b';
    const tabBResult = await setAuthoritativeReminderOwner('user-b', {
      indexedDB: sharedIdb,
      useWebLocks: false,
      verifyLiveOwner: async (c) => c === liveOwner,
    });
    expect(tabBResult).toEqual({ ownerKey: 'user-b', generation: 2 });

    // Release Tab A: CAS sees generation 2 !== expectedGeneration 1 and aborts without writing.
    releaseTabACommit();
    const tabAResult = await tabAPromise;
    expect(tabAResult).toBeNull();

    // Authoritative IndexedDB record MUST still be user-b at gen 2.
    expect(await readAuthoritativeOwnerStateStrict({ indexedDB: sharedIdb })).toEqual({
      ownerKey: 'user-b',
      generation: 2,
    });
  });

  it('14) Barrier post-commit neutralize: failed post-commit verification neutralizes IndexedDB so SW never reads invalid owner A', async () => {
    const sharedIdb = new IDBFactory();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    let liveOwner: string | null = 'user-a';
    let releasePostVerify!: () => void;
    let reachedPostVerify!: () => void;
    const postVerifyReached = new Promise<void>((resolve) => {
      reachedPostVerify = resolve;
    });
    const postVerifyGate = new Promise<void>((resolve) => {
      releasePostVerify = resolve;
    });

    const tabAPromise = setAuthoritativeReminderOwner('user-a', {
      indexedDB: sharedIdb,
      useWebLocks: false,
      verifyLiveOwner: async (c) => c === liveOwner,
      onBeforePostVerify: async () => {
        reachedPostVerify();
        await postVerifyGate;
      },
    });

    await postVerifyReached;
    // Tab A just committed { user-a, gen 1 }, and Tab B signed out in shared session before committing to IDB.
    expect(await readAuthoritativeOwnerStateStrict({ indexedDB: sharedIdb })).toEqual({
      ownerKey: 'user-a',
      generation: 1,
    });
    liveOwner = null;
    releasePostVerify();

    expect(await tabAPromise).toBeNull();
    // Neutralization atomically advanced IndexedDB to { null, gen 2 } and notified SW.
    expect(await readAuthoritativeOwnerStateStrict({ indexedDB: sharedIdb })).toEqual({
      ownerKey: null,
      generation: 2,
    });
    expect(postMessage).toHaveBeenLastCalledWith({
      type: 'SET_REMINDER_OWNER',
      ownerKey: null,
      generation: 2,
    });

    // Independent SW reading IndexedDB sees { null, gen 2 } and refuses to deliver user-a's overdue reminder.
    const nowMs = 8_000_000;
    const fired: SwReminder[] = [];
    const storage = new IndexedDbBackedReminderStorage(sharedIdb);
    storage.reminders = [
      { noteId: '91', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs - 1_000, ownerKey: 'user-a' },
    ];
    const sw = new SwReminderManager({
      storage,
      requireOwnerKey: true,
      now: () => nowMs,
      fireNotification: async (r) => {
        fired.push(r);
      },
    });
    await sw.catchUpReminders();
    expect(fired).toEqual([]);
    sw.destroy();
  });

  it('15) Barrier safe rollback: failed post-commit neutralization NEVER overwrites a newer legitimate Tab B transition', async () => {
    const sharedIdb = new IDBFactory();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    let liveOwner: string | null = 'user-a';
    let releasePostVerify!: () => void;
    let reachedPostVerify!: () => void;
    const postVerifyReached = new Promise<void>((resolve) => {
      reachedPostVerify = resolve;
    });
    const postVerifyGate = new Promise<void>((resolve) => {
      releasePostVerify = resolve;
    });

    const tabAPromise = setAuthoritativeReminderOwner('user-a', {
      indexedDB: sharedIdb,
      useWebLocks: false,
      verifyLiveOwner: async (c) => c === liveOwner,
      onBeforePostVerify: async () => {
        reachedPostVerify();
        await postVerifyGate;
      },
    });

    await postVerifyReached;

    // Tab B legitimately switches to user-b and commits gen 2 BEFORE Tab A runs post-commit neutralization.
    liveOwner = 'user-b';
    const tabBResult = await setAuthoritativeReminderOwner('user-b', {
      indexedDB: sharedIdb,
      useWebLocks: false,
      verifyLiveOwner: async (c) => c === liveOwner,
    });
    expect(tabBResult).toEqual({ ownerKey: 'user-b', generation: 2 });

    // Release Tab A: post-verify fails, conditional CAS neutralize sees gen 2 !== 1 -> strict no-op!
    releasePostVerify();
    expect(await tabAPromise).toBeNull();

    // Tab B's legitimate { user-b, gen 2 } MUST remain intact.
    expect(await readAuthoritativeOwnerStateStrict({ indexedDB: sharedIdb })).toEqual({
      ownerKey: 'user-b',
      generation: 2,
    });
  });

  it('16) handles sign-out -> immediate sign-in, concurrent same-owner init, and missing IDB record fail-closed', async () => {
    const sharedIdb = new IDBFactory();
    const postMessage = vi.fn();
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { ready: Promise.resolve({ active: { postMessage } }) },
    });

    // Concurrent same-owner init converges cleanly on { user-a, gen 1 }.
    const [init1, init2] = await Promise.all([
      setAuthoritativeReminderOwner('user-a', {
        indexedDB: sharedIdb,
        verifyLiveOwner: async (c) => c === 'user-a',
      }),
      setAuthoritativeReminderOwner('user-a', {
        indexedDB: sharedIdb,
        verifyLiveOwner: async (c) => c === 'user-a',
      }),
    ]);
    expect(init1).toEqual({ ownerKey: 'user-a', generation: 1 });
    expect(init2).toEqual({ ownerKey: 'user-a', generation: 1 });

    // Sign-out followed immediately by sign-in as user-b advances gen 1 -> 2 -> 3.
    const signedOut = await setAuthoritativeReminderOwner(null, {
      indexedDB: sharedIdb,
      verifyLiveOwner: async (c) => c === null,
    });
    expect(signedOut).toEqual({ ownerKey: null, generation: 2 });

    const signedInB = await setAuthoritativeReminderOwner('user-b', {
      indexedDB: sharedIdb,
      verifyLiveOwner: async (c) => c === 'user-b',
    });
    expect(signedInB).toEqual({ ownerKey: 'user-b', generation: 3 });

    // Missing IDB record after previously established ownership -> SW fails closed.
    let stored: AuthoritativeOwnerState | null = { ownerKey: 'user-b', generation: 3 };
    const fired: SwReminder[] = [];
    const nowMs = 9_000_000;
    const sw = new SwReminderManager({
      storage: {
        load: async () => [],
        save: async () => {},
        loadOwnerState: async () => stored,
      },
      requireOwnerKey: true,
      now: () => nowMs,
      setTimeoutFn: () => 1 as unknown as ReturnType<typeof setTimeout>,
      clearTimeoutFn: () => {},
      fireNotification: async (r) => {
        fired.push(r);
      },
    });
    await sw.setAuthoritativeOwner('user-b', 3);
    expect(
      await sw.syncReminders(
        [{ noteId: '95', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 10_000, ownerKey: 'user-b' }],
        'user-b',
        3,
      ),
    ).toBe(true);

    // Authoritative record vanishes -> SW must fail closed on sync and delivery.
    stored = null;
    expect(
      await sw.syncReminders(
        [{ noteId: '96', title: 'Reminder', body: 'You have a note reminder', fireAt: nowMs + 20_000, ownerKey: 'user-b' }],
        'user-b',
        3,
      ),
    ).toBe(false);
    await sw.handleTimerFired('95', sw.getActiveTimerToken('95'), nowMs + 10_000);
    expect(fired).toEqual([]);
    sw.destroy();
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

  it('rejects dot segments, which would turn an attachment delete into DELETE /v1/account', () => {
    expect(new URL('/v1/attachments/../account', 'https://worker.example').pathname).toBe('/v1/account');
    for (const path of [attachmentWorkerPath, attachmentDeferredWorkerPath]) {
      for (const dots of ['.', '..', ' .. ']) {
        expect(() => path(dots, 'account')).toThrow('invalid attachment path segment');
        expect(() => path('42', dots)).toThrow('invalid attachment path segment');
      }
    }
    // Dots inside an id are fine.
    expect(attachmentWorkerPath('42', 'a..b.png')).toBe('/v1/attachments/42/a..b.png');
  });
});
