/// <reference lib="webworker" />
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { NAVIGATION_DENYLIST } from '@/lib/hosting/navigationDenylist';
import { createReminderHandoff } from '@/lib/reminders/reminderHandoff';
import {
  isValidReminderOwnerKey,
  sanitizeReminders,
  type SwReminder,
} from '@/lib/reminders/swReminderPayload';
import { SwReminderManager, type SwReminderStorage } from '@/lib/reminders/swReminderManager';
import { createHandlerBoundToURL } from 'workbox-precaching';

declare let self: ServiceWorkerGlobalScope;

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

const FONT_CACHE = 'notelikeus-fonts';

async function cacheFirstFont(request: Request): Promise<Response> {
  const cache = await caches.open(FONT_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

const handler = createHandlerBoundToURL('/index.html');
const navigationRoute = new NavigationRoute(handler, { denylist: NAVIGATION_DENYLIST });
registerRoute(navigationRoute);

/**
 * Timers do not survive the worker. The browser terminates an idle service worker within
 * seconds, taking every pending setTimeout with it, so an in-memory schedule alone means any
 * reminder further out than that is simply lost — there is no wake-up for a plain timer.
 *
 * Reminders are therefore persisted, and every event that happens to start the worker
 * (activate, a message, a navigation fetch) triggers a catch-up that fires anything already
 * due. Delivery is best-effort and can be late; without the Push API there is no way to
 * guarantee a service worker runs at an arbitrary future moment.
 */
const REMINDER_CACHE = 'notelikeus-reminders';
const REMINDER_KEY = '/__reminders';
const REMINDER_OWNER_KEY = '/__reminders_owner';

const reminderStorage: SwReminderStorage = {
  async load(): Promise<SwReminder[]> {
    try {
      const cache = await caches.open(REMINDER_CACHE);
      const stored = await cache.match(REMINDER_KEY);
      if (!stored) return [];
      const parsed: unknown = await stored.json();
      return sanitizeReminders(parsed);
    } catch (error) {
      console.warn('[Notelikeus SW] Stored reminders unreadable; starting with none:', error);
      return [];
    }
  },

  async save(reminders: SwReminder[]): Promise<void> {
    try {
      const cache = await caches.open(REMINDER_CACHE);
      await cache.put(
        REMINDER_KEY,
        new Response(JSON.stringify(reminders), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    } catch (error) {
      // Storage unavailable — in-memory timers still cover this worker's lifetime, but reminders
      // will not survive it being terminated.
      console.warn('[Notelikeus SW] Could not persist reminders:', error);
    }
  },

  async loadOwner(): Promise<string | null> {
    try {
      const cache = await caches.open(REMINDER_CACHE);
      const stored = await cache.match(REMINDER_OWNER_KEY);
      if (!stored) return null;
      const parsed = (await stored.json()) as { ownerKey?: unknown } | null;
      return isValidReminderOwnerKey(parsed?.ownerKey) ? parsed.ownerKey : null;
    } catch {
      return null;
    }
  },

  async saveOwner(ownerKey: string | null): Promise<void> {
    try {
      const cache = await caches.open(REMINDER_CACHE);
      await cache.put(
        REMINDER_OWNER_KEY,
        new Response(JSON.stringify({ ownerKey }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    } catch (error) {
      console.warn('[Notelikeus SW] Could not persist active reminder owner:', error);
    }
  },
};

const REMINDER_TAG_PREFIX = 'notelikeus-reminder-';

async function dismissOtherOwnerNotifications(activeOwnerKey: string | null): Promise<void> {
  if (typeof self.registration.getNotifications !== 'function') return;
  try {
    const notifications = await self.registration.getNotifications();
    for (const notification of notifications) {
      if (!notification.tag?.startsWith(REMINDER_TAG_PREFIX)) continue;
      const ownerKey = (notification.data as { ownerKey?: unknown } | null)?.ownerKey;
      if (!activeOwnerKey || ownerKey !== activeOwnerKey) {
        notification.close();
      }
    }
  } catch (error) {
    console.warn('[Notelikeus SW] Could not sweep departing reminder notifications:', error);
  }
}

function fireReminder(reminder: SwReminder): Promise<void> {
  return self.registration.showNotification(reminder.title || 'Reminder', {
    body: reminder.body || 'You have a note reminder',
    icon: '/icons/icon-192.png',
    // Same tag per note, so a catch-up that races an armed timer replaces rather than stacks.
    tag: `${REMINDER_TAG_PREFIX}${reminder.noteId}`,
    data: { noteId: reminder.noteId, ownerKey: reminder.ownerKey },
  });
}

const reminderManager = new SwReminderManager({
  storage: reminderStorage,
  fireNotification: fireReminder,
  onDismissOtherOwners: dismissOtherOwnerNotifications,
  requireOwnerKey: true,
});

self.addEventListener('message', (event) => {
  // Only accept control messages from same-origin window clients (not arbitrary workers).
  const source = event.source;
  if (!source || !('url' in source)) return;
  try {
    const clientUrl = new URL((source as Client).url);
    if (clientUrl.origin !== self.location.origin) return;
  } catch {
    return;
  }

  const data = event.data as { type?: string; reminders?: unknown[]; ownerKey?: unknown } | null;
  if (data?.type === 'SKIP_WAITING') {
    // Sent by the client's updateSW(true) (see main.tsx's onNeedRefresh). With
    // injectManifest, Workbox does not inject this call for us — without it, a
    // waiting worker never activates until every tab for the origin is closed,
    // so the "Reload" toast wouldn't actually serve the new bundle.
    void self.skipWaiting();
    return;
  }
  if (data?.type === 'SYNC_REMINDERS' && Array.isArray(data.reminders)) {
    const activeOwnerKey = isValidReminderOwnerKey(data.ownerKey) ? data.ownerKey : null;
    event.waitUntil(reminderManager.syncReminders(data.reminders, activeOwnerKey));
  }
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.endsWith('.woff2')) {
    event.respondWith(cacheFirstFont(event.request));
    return;
  }
  if (event.request.mode !== 'navigate') return;
  event.waitUntil(reminderManager.catchUpThrottled());
});

self.addEventListener('activate', (event) => {
  // Drop legacy caches from older SW versions (Firestore API + remote Google Fonts).
  event.waitUntil(
    (async () => {
      await caches.delete('firestore-api');
      await caches.delete('google-fonts-stylesheets');
      await caches.delete('google-fonts-webfonts');
      await self.clients.claim();
      // Deliver anything that came due while no worker was running.
      await reminderManager.catchUpReminders();
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const payload = event.notification.data as { noteId?: unknown; ownerKey?: unknown } | null;
  const noteId = typeof payload?.noteId === 'string' && /^\d+$/.test(payload.noteId)
    ? payload.noteId
    : null;
  // Fail closed when a notification predates owner binding or has no valid owner key: open the
  // app root instead of letting a stale notification open another account's same-id note (P4-SEC-001).
  const ownerKey = isValidReminderOwnerKey(payload?.ownerKey) ? payload.ownerKey : null;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clients) {
        if ('focus' in client) {
          await client.focus();
          if (noteId && ownerKey) {
            // Existing window: deliver via validated same-origin postMessage without putting any
            // user or note identifier in the URL or browser history (P4-SEC-001-B).
            // False positive: `Client.postMessage(message, transfer?)` has no targetOrigin arg and
            // `clients.matchAll` only returns same-origin clients controlled by this worker.
            // oxlint-disable-next-line unicorn/require-post-message-target-origin
            client.postMessage({ type: 'OPEN_NOTE', noteId, ownerKey });
          }
          return undefined;
        }
      }
      // Cold start (no open window): store an opaque single-use handoff in CacheStorage so neither
      // the raw Supabase user UUID nor the note ID appears in the URL or edge logs (P4-SEC-001-B).
      let targetUrl = '/';
      if (noteId && ownerKey) {
        const token = await createReminderHandoff(noteId, ownerKey);
        if (token) {
          targetUrl = `/?reminder=${token}`;
        }
      }
      return self.clients.openWindow(targetUrl);
    })(),
  );
});
