import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { ProfileSheet } from '@/components/settings/ProfileSheet';

type Props = ComponentProps<typeof ProfileSheet>;

/**
 * Settings opens with the account, shows the view and sort options instead of cycling through
 * them. Sign out sits with the account; Delete account is last and alone, and Sign out is not styled as destructive.
 */
describe('ProfileSheet layout', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(overrides: Partial<Props> = {}) {
    const props: Props = {
      open: true,
      onClose: () => {},
      noteCount: 3,
      viewColumns: 2,
      sortOrder: 'newest',
      onViewColumnsSelect: vi.fn(),
      onSortOrderSelect: vi.fn(),
      theme: { base: 'system', accent: 'neutral', amoled: false } as Props['theme'],
      onThemeBaseChange: () => {},
      onAccentChange: () => {},
      onAmoledChange: () => {},
      isSignedIn: false,
      isGuest: true,
      userEmail: null,
      syncStatus: 'offline',
      onExportBackup: () => {},
      onExportCompleteBackup: () => {},
      onExportDeviceBackup: () => {},
      onShowDiagnostics: () => {},
      onImportBackup: () => {},
      onPrivacyPolicy: () => {},
      onSignIn: () => {},
      onSignOut: () => {},
      onDeleteAccount: () => {},
      ...overrides,
    };
    await act(async () => {
      root.render(createElement(ProfileSheet, props));
    });
    return props;
  }

  const headings = () => [...container.querySelectorAll('main h2')].map((h) => h.textContent);
  const chip = (group: string, label: string) =>
    [...document.querySelectorAll(`[role="group"][aria-label="${group}"] button`)].find((b) => b.textContent === label) as HTMLButtonElement;

  it('puts the status and note count on the account row, with no Insights section', async () => {
    await render();

    expect(document.body.textContent).toContain('Browsing as a guestNotes stay in this browser · 3 notes');
    expect(headings()).toEqual(['Account & Sync', 'Appearance', 'Layout', 'Data & Backup', 'About']);
  });

  it('offers one sign-in row for the one sign-in-or-create flow', async () => {
    const onSignIn = vi.fn();
    await render({ onSignIn });

    const rows = [...container.querySelectorAll('main button')].map((b) => b.textContent ?? '');
    expect(rows.filter((text) => text.includes('Sign in'))).toEqual([
      'Sign in or create an accountSync notes across devices',
    ]);
    expect(rows.some((text) => text.includes('Create account'))).toBe(false);

    const row = [...container.querySelectorAll('main button')].find((b) =>
      b.textContent?.includes('Sign in or create an account'),
    ) as HTMLButtonElement;
    await act(async () => row.click());
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it('keeps Sign out with the account and Delete account last and alone, only when signed in', async () => {
    await render({ isSignedIn: true, isGuest: false, userEmail: 'a@example.com', syncStatus: 'online' });

    expect(document.body.textContent).toContain('a@example.comConnected · 3 notes');
    expect(headings().at(-1)).toBe('Danger zone');
    const rowTitle = (text: string) =>
      [...document.querySelectorAll('p')].find((p) => p.textContent === text)!;
    // Only a permanent action wears the destructive colour; signing out is routine and reversible.
    expect(rowTitle('Delete account').className).toContain('text-red-700');
    expect(rowTitle('Sign out').className).not.toContain('text-red');
    expect(document.body.textContent).not.toContain('Create account');
  });

  it('chooses the view and sort directly', async () => {
    const props = await render();

    expect(chip('Default view', 'Grid').getAttribute('aria-pressed')).toBe('true');
    await act(async () => chip('Default view', 'List').click());
    await act(async () => chip('Sort order', 'Oldest first').click());

    expect(props.onViewColumnsSelect).toHaveBeenCalledWith(1);
    expect(props.onSortOrderSelect).toHaveBeenCalledWith('oldest');
  });
});
