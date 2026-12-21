import type { AuthoritativeOwnerState } from './reminderCoordDb';
import {
  isValidReminderOwnerKey,
  sanitizeReminders,
  type SwReminder,
} from './swReminderPayload';

export interface SwReminderStorage {
  load(): Promise<SwReminder[]>;
  save(reminders: SwReminder[]): Promise<void>;
  loadOwnerState?(): Promise<AuthoritativeOwnerState | null>;
  saveOwnerState?(state: AuthoritativeOwnerState): Promise<void>;
}

export interface SwReminderManagerOptions {
  storage: SwReminderStorage;
  fireNotification: (reminder: SwReminder) => Promise<void>;
  /** Sweeps already-displayed notifications that do not belong to `activeOwnerKey`. */
  onDismissOtherOwners?: (activeOwnerKey: string | null) => Promise<void>;
  /**
   * When true (production service worker), reminders without a valid `ownerKey` matching the
   * authoritative owner fail closed and are never delivered (P4-SEC-001-A).
   */
  requireOwnerKey?: boolean;
  now?: () => number;
  setTimeoutFn?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timerId: ReturnType<typeof setTimeout>) => void;
  throttleIntervalMs?: number;
}

/** setTimeout delays above ~24.8 days clamp in 32-bit signed ints; re-arm until fireAt is due. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Service Worker Reminder Manager
 *
 * NOTIFICATION DELIVERY MODEL:
 *
 * 1. Semantics: At-Most-Once Delivery, Best-Effort Wakeup.
 *    - To prevent spamming users or resurrecting expired alarms, notifications operate with
 *      strict at-most-once delivery semantics: reminders are deleted from memory and committed
 *      to persistent storage BEFORE `showNotification` is called.
 *    - If the worker is terminated or the notification call is rejected (e.g. revoked permissions
 *      or closed browser), the reminder will NOT repeatedly re-fire on future wake-ups.
 *
 * 2. Platform Constraints (Browsers without Web Push):
 *    - Browser service workers are killed by the browser within seconds of becoming idle,
 *      destroying in-memory `setTimeout` handles.
 *    - Because plain Web PWA background execution without Web Push cannot guarantee exact-moment
 *      background wake-ups, reminders are persisted in CacheStorage and caught up on every worker
 *      lifecycle event (activate, navigation fetch, window message).
 *    - Exact scheduled alarm delivery is not claimed where browser platform limits prevent it;
 *      Android AlarmManager paths provide exact delivery, while Web PWA provides best-effort delivery.
 *
 * 3. Concurrency and Race Safety:
 *    - All state mutations (`syncReminders`, `catchUpReminders`, and `handleTimerFired`) are serialized
 *      through an asynchronous FIFO queue (`runExclusive`) to prevent lost-update races.
 *    - Every timer is tagged with a unique generational token (`timerTokens`). Queued timeout callbacks
 *      verify that their token matches the active token for that note ID before mutating state or
 *      firing notifications, completely eliminating stale-callback races from canceled or rescheduled reminders.
 */
export class SwReminderManager {
  private readonly storage: SwReminderStorage;
  private readonly fireNotification: (reminder: SwReminder) => Promise<void>;
  private readonly onDismissOtherOwners?: (activeOwnerKey: string | null) => Promise<void>;
  private readonly requireOwnerKey: boolean;
  private readonly now: () => number;
  private readonly setTimeoutFn: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimeoutFn: (timerId: ReturnType<typeof setTimeout>) => void;
  private readonly throttleIntervalMs: number;

  private reminders = new Map<string, SwReminder>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private timerTokens = new Map<string, number>();
  private nextTimerToken = 1;

  private initialized = false;
  private isDestroyed = false;
  private lifecycleEpoch = 1;
  private ownerEpoch = 1;
  private ownerGeneration = 0;
  private activeOwnerKey: string | null | undefined = undefined;
  private lastCatchUp = 0;
  private queue: Promise<void> = Promise.resolve();
  public lastPersistenceError: Error | null = null;

  constructor(options: SwReminderManagerOptions) {
    this.storage = options.storage;
    this.fireNotification = options.fireNotification;
    this.onDismissOtherOwners = options.onDismissOtherOwners;
    this.requireOwnerKey = options.requireOwnerKey ?? false;
    this.now = options.now ?? (() => Date.now());
    this.setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
    this.clearTimeoutFn = options.clearTimeoutFn ?? ((id) => clearTimeout(id));
    this.throttleIntervalMs = options.throttleIntervalMs ?? 30_000;
  }

  /**
   * Serializes all state mutations and reads to eliminate race conditions
   * and lost updates between concurrent timers, sync messages, and catch-up passes.
   */
  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue = this.queue
        .then(async () => {
          try {
            const result = await task();
            resolve(result);
          } catch (error) {
            reject(error);
          }
        })
        .catch(() => {});
    });
  }

  private isAuthorizedForDelivery(reminder: SwReminder): boolean {
    if (!this.requireOwnerKey && this.activeOwnerKey === undefined) return true;
    if (!isValidReminderOwnerKey(this.activeOwnerKey)) return false;
    return isValidReminderOwnerKey(reminder.ownerKey) && reminder.ownerKey === this.activeOwnerKey;
  }

  private async refreshAuthoritativeOwnerFromStorage(): Promise<{ ok: boolean; advanced: boolean }> {
    if (!this.storage.loadOwnerState) return { ok: true, advanced: false };
    try {
      const persisted = await this.storage.loadOwnerState();
      if (!persisted) {
        if (this.requireOwnerKey && this.ownerGeneration > 0) {
          // Authoritative record disappeared/cleared while an owner was cached -> fail closed.
          this.ownerEpoch++;
          this.activeOwnerKey = null;
          return { ok: false, advanced: true };
        }
        return { ok: !this.requireOwnerKey, advanced: false };
      }
      if (persisted.generation > this.ownerGeneration) {
        const nextOwner = isValidReminderOwnerKey(persisted.ownerKey) ? persisted.ownerKey : null;
        this.ownerGeneration = persisted.generation;
        if (nextOwner !== this.activeOwnerKey) {
          this.ownerEpoch++;
          this.activeOwnerKey = nextOwner;
        }
        return { ok: true, advanced: true };
      }
      if (persisted.generation === this.ownerGeneration) {
        const persistedOwner = isValidReminderOwnerKey(persisted.ownerKey)
          ? persisted.ownerKey
          : null;
        if (persistedOwner !== this.activeOwnerKey) {
          return { ok: false, advanced: false };
        }
      }
      return { ok: true, advanced: false };
    } catch (error) {
      console.warn('[SwReminderManager] Failed to read authoritative reminder owner:', error);
      // Fail closed when owner enforcement is enabled and IndexedDB cannot verify ownership.
      return { ok: !this.requireOwnerKey, advanced: false };
    }
  }

  private async pruneUnauthorizedReminders(): Promise<boolean> {
    let pruned = false;
    for (const [noteId, reminder] of Array.from(this.reminders.entries())) {
      if (!this.isAuthorizedForDelivery(reminder)) {
        this.cancelTimer(noteId);
        this.reminders.delete(noteId);
        pruned = true;
      }
    }
    if (pruned) {
      await this.persistCurrentState();
    }
    return pruned;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    try {
      if (this.storage.loadOwnerState) {
        const persisted = await this.storage.loadOwnerState();
        if (persisted) {
          this.ownerGeneration = persisted.generation;
          this.activeOwnerKey = isValidReminderOwnerKey(persisted.ownerKey) ? persisted.ownerKey : null;
        } else if (this.requireOwnerKey) {
          this.ownerGeneration = 0;
          this.activeOwnerKey = null;
        }
      } else if (this.requireOwnerKey && this.activeOwnerKey === undefined) {
        this.activeOwnerKey = null;
      }
      const stored = await this.storage.load();
      this.reminders.clear();
      let droppedUnauthorized = false;
      for (const reminder of stored) {
        if (this.requireOwnerKey && !this.isAuthorizedForDelivery(reminder)) {
          droppedUnauthorized = true;
          continue;
        }
        this.reminders.set(reminder.noteId, reminder);
      }
      if (droppedUnauthorized) {
        await this.persistCurrentState();
      }
    } catch (error) {
      console.warn('[SwReminderManager] Failed to load initial reminders:', error);
      this.reminders.clear();
    } finally {
      this.initialized = true;
    }
  }

  private cancelTimer(noteId: string): void {
    const timerId = this.timers.get(noteId);
    if (timerId != null) {
      this.clearTimeoutFn(timerId);
      this.timers.delete(noteId);
    }
    this.timerTokens.delete(noteId);
  }

  private armTimer(reminder: SwReminder): void {
    if (this.isDestroyed) return;
    this.cancelTimer(reminder.noteId);
    const delay = reminder.fireAt - this.now();
    if (delay <= 0) return;

    const token = this.nextTimerToken++;
    this.timerTokens.set(reminder.noteId, token);
    const epoch = this.lifecycleEpoch;
    const ownerEpoch = this.ownerEpoch;

    const timerId = this.setTimeoutFn(() => {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch || this.ownerEpoch !== ownerEpoch) return;
      void this.handleTimerFired(reminder.noteId, token, reminder.fireAt, ownerEpoch);
    }, Math.min(delay, MAX_TIMER_DELAY_MS));

    this.timers.set(reminder.noteId, timerId);
  }

  private async persistCurrentState(): Promise<void> {
    const list = Array.from(this.reminders.values());
    try {
      this.lastPersistenceError = null;
      await this.storage.save(list);
    } catch (error) {
      this.lastPersistenceError = error instanceof Error ? error : new Error(String(error));
      console.warn('[SwReminderManager] Failed to persist reminders to storage:', error);
    }
  }

  /**
   * Invoked when a timer fires. Validates that the callback's generational token and scheduled
   * timestamp match active state before taking action, discarding stale or canceled callbacks.
   */
  public async handleTimerFired(
    noteId: string,
    token?: number,
    expectedFireAt?: number,
    expectedOwnerEpoch?: number,
  ): Promise<void> {
    const epoch = this.lifecycleEpoch;
    if (this.isDestroyed) return;
    return this.runExclusive(async () => {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return;
      if (expectedOwnerEpoch !== undefined && this.ownerEpoch !== expectedOwnerEpoch) return;
      await this.ensureInitialized();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return;
      if (expectedOwnerEpoch !== undefined && this.ownerEpoch !== expectedOwnerEpoch) return;

      const activeToken = this.timerTokens.get(noteId);
      // Guard 1: Verify this callback matches the current timer token for this note
      if (token !== undefined) {
        if (activeToken !== token) {
          return; // Stale or canceled callback; discard
        }
      } else if (activeToken === undefined) {
        return; // No active timer for this note
      }

      // Guard 2: Verify the reminder in memory matches the expected timestamp
      const reminder = this.reminders.get(noteId);
      if (!reminder || (expectedFireAt !== undefined && reminder.fireAt !== expectedFireAt)) {
        return; // Rescheduled or deleted; discard
      }

      this.cancelTimer(noteId);

      // Guard 3 (P4-SEC-001-A): Never deliver unless owner matches current authoritative owner.
      const prePersistOwnerCheck = await this.refreshAuthoritativeOwnerFromStorage();
      if (prePersistOwnerCheck.advanced) {
        await this.pruneUnauthorizedReminders();
        if (this.onDismissOtherOwners) {
          await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
        }
      }
      if (!prePersistOwnerCheck.ok) return;
      if (expectedOwnerEpoch !== undefined && this.ownerEpoch !== expectedOwnerEpoch) return;
      if (!this.isAuthorizedForDelivery(reminder)) {
        this.reminders.delete(noteId);
        await this.persistCurrentState();
        return;
      }

      const currentTime = this.now();
      if (reminder.fireAt > currentTime) {
        // Delay was clamped (> 24.8 days); re-arm until it is actually due
        this.armTimer(reminder);
        return;
      }

      // At-most-once delivery: remove and commit to storage BEFORE dispatching notification
      this.reminders.delete(noteId);
      await this.persistCurrentState();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return;

      // Guard 4 (TOCTOU mitigation): Re-verify authoritative owner from shared IndexedDB
      // immediately after persisting and right before invoking showNotification, shrinking the
      // cross-context window to the unavoidable browser notification IPC itself.
      const preDeliveryOwnerCheck = await this.refreshAuthoritativeOwnerFromStorage();
      if (preDeliveryOwnerCheck.advanced) {
        await this.pruneUnauthorizedReminders();
        if (this.onDismissOtherOwners) {
          await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
        }
      }
      if (!preDeliveryOwnerCheck.ok) return;
      if (expectedOwnerEpoch !== undefined && this.ownerEpoch !== expectedOwnerEpoch) return;
      if (!this.isAuthorizedForDelivery(reminder)) return;

      try {
        await this.fireNotification(reminder);
      } catch (error) {
        console.warn(`[SwReminderManager] Notification delivery failed for note ${noteId}:`, error);
      }
    });
  }

  /**
   * Authoritative cross-tab owner transition (P4-SEC-001-A).
   *
   * Separated from ordinary `syncReminders`: only `setAuthoritativeOwner` may establish or advance
   * the active owner and generation. Stale generations and equal-generation conflicting owners are
   * rejected. Departing-owner reminders are pruned immediately and displayed notifications are
   * swept strictly after state settles inside `runExclusive`.
   */
  public async setAuthoritativeOwner(
    ownerKey: string | null,
    generation: number,
  ): Promise<boolean> {
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0) {
      return false;
    }
    const nextOwner = isValidReminderOwnerKey(ownerKey) ? ownerKey : null;
    if (this.isDestroyed) {
      this.isDestroyed = false;
      this.lifecycleEpoch++;
    }
    const epoch = this.lifecycleEpoch;
    return this.runExclusive(async () => {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;
      await this.ensureInitialized();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;

      // Adopt any newer transaction already committed in shared IndexedDB storage.
      const ownerCheck = await this.refreshAuthoritativeOwnerFromStorage();
      if (ownerCheck.advanced) {
        await this.pruneUnauthorizedReminders();
      }

      // Reject stale generations and equal-generation conflicting owners.
      if (generation < this.ownerGeneration) {
        return false;
      }
      if (generation === this.ownerGeneration) {
        if (nextOwner !== this.activeOwnerKey) {
          return false;
        }
        await this.pruneUnauthorizedReminders();
        if (this.onDismissOtherOwners) {
          await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
        }
        return true;
      }

      // Strictly newer generation: advance authoritative owner and invalidate all prior timers.
      this.ownerGeneration = generation;
      this.ownerEpoch++;
      this.activeOwnerKey = nextOwner;

      if (this.storage.saveOwnerState) {
        try {
          await this.storage.saveOwnerState({ ownerKey: nextOwner, generation });
        } catch (error) {
          console.warn('[SwReminderManager] Failed to persist authoritative reminder owner:', error);
        }
      }

      await this.pruneUnauthorizedReminders();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;

      if (this.onDismissOtherOwners) {
        await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
      }
      return true;
    });
  }

  /**
   * Syncs the reminder set from the window client.
   *
   * Ordinary synchronization NEVER establishes or changes the authoritative owner (P4-SEC-001-A).
   * When owner enforcement is active (`requireOwnerKey: true`), the message must match the current
   * authoritative `ownerKey` and `generation`; stale, future, or conflicting-owner messages are
   * rejected without modifying ownership or reminders.
   */
  public async syncReminders(
    incoming: unknown[],
    ownerKey?: string | null,
    generation?: number,
  ): Promise<boolean> {
    const clean = sanitizeReminders(incoming);
    if (this.isDestroyed) {
      this.isDestroyed = false;
      this.lifecycleEpoch++;
    }
    const epoch = this.lifecycleEpoch;
    return this.runExclusive(async () => {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;
      await this.ensureInitialized();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;

      if (this.requireOwnerKey) {
        const ownerCheck = await this.refreshAuthoritativeOwnerFromStorage();
        if (ownerCheck.advanced) {
          await this.pruneUnauthorizedReminders();
          if (this.onDismissOtherOwners) {
            await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
          }
        }
        if (!ownerCheck.ok) {
          return false;
        }
        // Fail closed unless an authoritative owner is established and the sync matches it exactly.
        const candidateOwner = isValidReminderOwnerKey(ownerKey) ? ownerKey : null;
        if (
          !isValidReminderOwnerKey(this.activeOwnerKey) ||
          this.ownerGeneration <= 0 ||
          candidateOwner !== this.activeOwnerKey ||
          generation !== this.ownerGeneration
        ) {
          return false;
        }
      }

      // Prune unauthorized / departing-owner / legacy ownerless reminders BEFORE firing overdue ones.
      await this.pruneUnauthorizedReminders();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;

      const capturedOwnerEpoch = this.ownerEpoch;
      await this.fireDue(epoch, capturedOwnerEpoch);
      if (this.isDestroyed || this.lifecycleEpoch !== epoch || this.ownerEpoch !== capturedOwnerEpoch) {
        return false;
      }

      const activeIds = new Set<string>();
      const currentTime = this.now();

      for (const reminder of clean) {
        // Drop past reminders so stale sync messages cannot resurrect fired reminders
        if (reminder.fireAt <= currentTime) continue;
        // Fail closed for ownerless or non-matching reminders when owner enforcement is active
        if (!this.isAuthorizedForDelivery(reminder)) continue;

        activeIds.add(reminder.noteId);
        const existing = this.reminders.get(reminder.noteId);
        // A reminder just loaded from storage is unchanged but has no timer yet.
        if (
          !existing ||
          existing.fireAt !== reminder.fireAt ||
          existing.ownerKey !== reminder.ownerKey ||
          !this.timers.has(reminder.noteId)
        ) {
          this.reminders.set(reminder.noteId, reminder);
          this.armTimer(reminder);
        }
      }

      for (const [noteId] of Array.from(this.reminders.entries())) {
        if (!activeIds.has(noteId)) {
          this.cancelTimer(noteId);
          this.reminders.delete(noteId);
        }
      }

      await this.persistCurrentState();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return false;

      // Sweep displayed notifications strictly AFTER sync/pruning completes (serialized).
      if (this.onDismissOtherOwners && this.requireOwnerKey) {
        await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
      }
      return true;
    });
  }

  /** Fires what is due, removing it from storage first (at most once). Call inside runExclusive. */
  private async fireDue(epoch: number, capturedOwnerEpoch: number): Promise<void> {
    const currentTime = this.now();
    const due = Array.from(this.reminders.values()).filter((reminder) => reminder.fireAt <= currentTime);
    if (due.length === 0) return;
    const authorizedDue: SwReminder[] = [];
    for (const reminder of due) {
      this.cancelTimer(reminder.noteId);
      this.reminders.delete(reminder.noteId);
      if (this.isAuthorizedForDelivery(reminder)) {
        authorizedDue.push(reminder);
      }
    }
    await this.persistCurrentState();

    for (const reminder of authorizedDue) {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch || this.ownerEpoch !== capturedOwnerEpoch) {
        break;
      }
      if (this.requireOwnerKey) {
        // Re-verify authoritative owner from shared IndexedDB before EVERY notification delivery
        // so a cross-tab sign-out/switch during persistCurrentState or a prior notification aborts
        // immediately rather than relying on in-memory SW state.
        const preDeliveryOwnerCheck = await this.refreshAuthoritativeOwnerFromStorage();
        if (preDeliveryOwnerCheck.advanced) {
          await this.pruneUnauthorizedReminders();
          if (this.onDismissOtherOwners) {
            await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
          }
        }
        if (
          !preDeliveryOwnerCheck.ok ||
          this.isDestroyed ||
          this.lifecycleEpoch !== epoch ||
          this.ownerEpoch !== capturedOwnerEpoch
        ) {
          break;
        }
      }
      if (!this.isAuthorizedForDelivery(reminder)) continue;
      try {
        await this.fireNotification(reminder);
      } catch (error) {
        console.warn(`[SwReminderManager] Catch-up notification failed for note ${reminder.noteId}:`, error);
      }
    }
  }

  /**
   * Fires anything already due and re-arms the rest.
   * Atomic across all due reminders; commits deletion of due reminders before notification firing.
   */
  public async catchUpReminders(): Promise<void> {
    const epoch = this.lifecycleEpoch;
    if (this.isDestroyed) return;
    return this.runExclusive(async () => {
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return;
      await this.ensureInitialized();
      if (this.isDestroyed || this.lifecycleEpoch !== epoch) return;
      if (this.requireOwnerKey) {
        const ownerCheck = await this.refreshAuthoritativeOwnerFromStorage();
        if (ownerCheck.advanced) {
          await this.pruneUnauthorizedReminders();
          if (this.onDismissOtherOwners) {
            await this.onDismissOtherOwners(this.activeOwnerKey ?? null);
          }
        }
        if (!ownerCheck.ok) {
          return;
        }
      }
      if (this.reminders.size === 0) return;

      const capturedOwnerEpoch = this.ownerEpoch;
      await this.fireDue(epoch, capturedOwnerEpoch);

      if (this.isDestroyed || this.lifecycleEpoch !== epoch || this.ownerEpoch !== capturedOwnerEpoch) {
        return;
      }

      for (const reminder of this.reminders.values()) {
        if (!this.isAuthorizedForDelivery(reminder)) continue;
        if (!this.timers.has(reminder.noteId)) {
          this.armTimer(reminder);
        }
      }
    });
  }

  /**
   * Throttled catch-up pass suitable for fetch event listeners.
   */
  public async catchUpThrottled(): Promise<void> {
    const currentTime = this.now();
    if (currentTime - this.lastCatchUp < this.throttleIntervalMs) return;
    this.lastCatchUp = currentTime;
    return this.catchUpReminders();
  }

  /** Returns snapshot of currently tracked reminders for inspection / testing. */
  public getRemindersSnapshot(): SwReminder[] {
    return Array.from(this.reminders.values()).map((r) => ({ ...r }));
  }

  /** Returns currently active timer noteIds for inspection / testing. */
  public getActiveTimerNoteIds(): string[] {
    return Array.from(this.timers.keys());
  }

  /** Returns the active token for a note's timer (for testing). */
  public getActiveTimerToken(noteId: string): number | undefined {
    return this.timerTokens.get(noteId);
  }

  public getLastPersistenceError(): Error | null {
    return this.lastPersistenceError;
  }

  /**
   * Resolves when all currently queued exclusive operations have completed.
   * Useful in tests and coordinated teardown to avoid race conditions.
   */
  public async whenIdle(): Promise<void> {
    return this.queue;
  }

  /** Tears down all active timers and clears state. */
  public destroy(): void {
    this.isDestroyed = true;
    this.lifecycleEpoch++;
    for (const noteId of Array.from(this.timers.keys())) {
      this.cancelTimer(noteId);
    }
    this.reminders.clear();
  }
}
