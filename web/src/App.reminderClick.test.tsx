import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useAuth', () => ({
  useAuthSync: () => {},
  ensureSupabaseAuthStarted: vi.fn(async () => {}),
  useAuthListener: () => {
    const user = useAuthStore((state) => state.user);
    const isReady = useAuthStore((state) => state.isReady);
    const isGuest = useAuthStore((state) => state.guestMode);
    return { user, userId: user?.uid ?? null, isReady, isGuest };
  },
}));
vi.mock('@/hooks/useNotesSync', () => ({ useNotesSync: () => {} }));
vi.mock('@/hooks/useGuestLocalNotesBootstrap', () => ({ useGuestLocalNotesBootstrap: () => {} }));
vi.mock('@/lib/local/crossTabNotes', () => ({ startCrossTabNotesSync: () => () => {} }));
vi.mock('@/screens/MainScreen', () => ({ MainScreen: () => null }));
vi.mock('@/screens/AuthScreen', () => ({ AuthScreen: () => null }));

import App from '@/App';
import { REMINDER_HANDOFF_TTL_MS } from '@/lib/reminders/reminderHandoff';
import {
  startReminderOpenListener,
  takeReminderOpenRequest,
} from '@/lib/reminders/reminderOpenRequest';
import { useAuthStore } from '@/store/authStore';
import { useUiStore } from '@/store/uiStore';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const worker = new EventTarget();
let root: Root | null = null;

/** What sw.ts posts to an open tab when a reminder is clicked. */
function clickReminder(noteId: unknown, ownerKey: unknown, origin = window.location.origin): void {
  worker.dispatchEvent(
    new MessageEvent('message', { data: { type: 'OPEN_NOTE', noteId, ownerKey }, origin }),
  );
}
async function renderApp(): Promise<void> {
  await act(async () => {
    root = createRoot(document.createElement('div'));
    root.render(React.createElement(App));
  });
}
async function signIn(uid: string | null): Promise<void> {
  await act(async () => {
    useAuthStore.setState({
      user: uid ? { uid, email: null, displayName: null } : null,
      isReady: true,
    });
  });
}
const route = () => useUiStore.getState().editorRoute;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  // main.tsx does this before it renders anything.
  startReminderOpenListener();
});
beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().reset();
  useUiStore.getState().closeEditor();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root?.unmount());
  root = null;
  takeReminderOpenRequest(null);
});

it('opens a reminder clicked before the app has mounted', async () => {
  useAuthStore.setState({ guestMode: true });
  clickReminder('7', 'guest');
  await renderApp();
  expect(route()).toEqual({ mode: 'edit', noteId: '7' });
});

it('opens a reminder clicked while the session is being restored, once the owner is known', async () => {
  await renderApp();
  await act(async () => clickReminder('7', A));
  expect(route()).toEqual({ mode: 'closed' });
  await signIn(A);
  expect(route()).toEqual({ mode: 'edit', noteId: '7' });
});

it('opens a reminder clicked in a running app, and only once', async () => {
  await signIn(A);
  await renderApp();
  await act(async () => clickReminder('7', A));
  expect(route()).toEqual({ mode: 'edit', noteId: '7' });
  await act(async () => useUiStore.getState().closeEditor());
  await signIn(B);
  await signIn(A);
  expect(route()).toEqual({ mode: 'closed' });
});

it('opens the last of several reminders clicked during startup', async () => {
  await renderApp();
  await act(async () => {
    clickReminder('7', A);
    clickReminder('8', A);
  });
  await signIn(A);
  expect(route()).toEqual({ mode: 'edit', noteId: '8' });
});

it('never opens a reminder that belongs to another account, then or later', async () => {
  await renderApp();
  await act(async () => clickReminder('7', B));
  await signIn(A);
  expect(route()).toEqual({ mode: 'closed' });
  await signIn(B);
  expect(route()).toEqual({ mode: 'closed' });
});

it('drops the reminder when startup ends signed out', async () => {
  await renderApp();
  await act(async () => clickReminder('7', A));
  await signIn(null);
  await signIn(A);
  expect(route()).toEqual({ mode: 'closed' });
});

it('does not open a reminder that waited longer than a cold-start handoff may', async () => {
  await renderApp();
  await act(async () => clickReminder('7', A));
  const late = Date.now() + REMINDER_HANDOFF_TTL_MS;
  vi.spyOn(Date, 'now').mockReturnValue(late);
  await signIn(A);
  expect(route()).toEqual({ mode: 'closed' });
});

it('ignores malformed messages and other origins', async () => {
  await signIn(A);
  await renderApp();
  await act(async () => {
    clickReminder('../7', A);
    clickReminder(7, A);
    clickReminder('7', 'not-an-owner');
    clickReminder('7', A, 'https://example.test');
  });
  expect(route()).toEqual({ mode: 'closed' });
});
