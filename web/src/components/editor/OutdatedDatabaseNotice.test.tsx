import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { OutdatedDatabaseNotice } from '@/components/editor/OutdatedDatabaseNotice';
import { draftAsText } from '@/lib/notes/outdatedDraft';
import { createChecklistItem } from '@/types/checklist';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setClipboard(clipboard: { writeText: unknown }) {
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
}

type Props = { draftText: string; hasPendingAttachments?: boolean };

function mount(props: Props) {
  const reload = vi.fn();
  const onDiscard = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const render = (next: Props) => act(() => root.render(createElement(OutdatedDatabaseNotice, {
    hasPendingAttachments: false, contentColor: 'inherit', onDiscard, reload, ...next,
  })));
  render(props);
  const button = (name: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
  return { host, reload, onDiscard, button, update: render, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

afterEach(() => vi.restoreAllMocks());

describe('OutdatedDatabaseNotice', () => {
  it('offers no Retry, copies and reloads nothing by itself, and holds Reload until the draft is safe', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const view = mount({ draftText: 'milk' });

    expect(view.button('Retry save')).toBeUndefined();
    expect(writeText).not.toHaveBeenCalled();
    expect(view.reload).not.toHaveBeenCalled();
    expect(view.button('Reload page')!.disabled).toBe(true);
    view.unmount();
  });

  it('copies on click, then allows the reload', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const view = mount({ draftText: 'milk' });

    await act(async () => view.button('Copy draft')!.click());
    expect(writeText).toHaveBeenCalledWith('milk');
    expect(view.host.textContent).toContain('Draft copied.');
    act(() => view.button('Reload page')!.click());
    expect(view.reload).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it('shows the text to copy by hand when the clipboard is blocked', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const view = mount({ draftText: 'milk, eggs' });

    await act(async () => view.button('Copy draft')!.click());
    const area = view.host.querySelector('textarea')!;
    expect(area.value).toBe('milk, eggs');
    expect(area.readOnly).toBe(true);
    expect(view.host.textContent).toContain('Copying was blocked');
    expect(view.button('Reload page')!.disabled).toBe(true);

    const box = view.host.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await act(async () => box.click());
    expect(view.button('Reload page')!.disabled).toBe(false);
    view.unmount();
  });

  it('typing after a confirmed manual copy withdraws the confirmation', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const view = mount({ draftText: 'milk' });
    await act(async () => view.button('Copy draft')!.click());
    await act(async () => (view.host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
    expect(view.button('Reload page')!.disabled).toBe(false);

    view.update({ draftText: 'milk, eggs' });
    expect(view.button('Reload page')!.disabled).toBe(true);
    expect((view.host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('milk, eggs');
    expect((view.host.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false);
    view.unmount();
  });

  it('typing after a copy makes the confirmation stale until it is copied again', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const view = mount({ draftText: 'milk' });
    await act(async () => view.button('Copy draft')!.click());
    expect(view.button('Reload page')!.disabled).toBe(false);

    view.update({ draftText: 'milk, eggs' });
    expect(view.button('Reload page')!.disabled).toBe(true);
    expect(view.host.textContent).toContain('changed after it was copied');
    await act(async () => view.button('Copy draft')!.click());
    expect(writeText).toHaveBeenLastCalledWith('milk, eggs');
    expect(view.button('Reload page')!.disabled).toBe(false);
    view.unmount();
  });

  it('typing while the clipboard is still working cannot authorise reloading the newer text', async () => {
    let finish!: () => void;
    setClipboard({ writeText: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })) });
    const view = mount({ draftText: 'milk' });
    act(() => view.button('Copy draft')!.click());

    view.update({ draftText: 'milk, eggs' });
    await act(async () => finish());
    expect(view.button('Reload page')!.disabled).toBe(true);
    view.unmount();
  });

  it('allows an immediate reload when there is nothing to lose, and discard stays available', () => {
    const view = mount({ draftText: '' });
    expect(view.button('Copy draft')).toBeUndefined();
    expect(view.button('Reload page')!.disabled).toBe(false);
    act(() => view.button('Discard changes')!.click());
    expect(view.onDiscard).toHaveBeenCalled();
    view.unmount();
  });

  it('warns that unstored images cannot be copied, and says what to do if it persists', () => {
    const view = mount({ draftText: 'x', hasPendingAttachments: true });
    expect(view.host.textContent).toContain('cannot be copied');
    expect(view.host.textContent).toContain('close every Notelikeus tab');
    view.unmount();
  });
});

describe('draftAsText', () => {
  it('keeps title, text and every checklist item with its state, in order', () => {
    const text = draftAsText({
      title: 'Shop',
      content: 'before noon',
      checklist: [
        createChecklistItem({ id: 'b', text: 'eggs', position: 1, isChecked: true }),
        createChecklistItem({ id: 'a', text: 'milk', position: 0 }),
      ],
    });
    expect(text).toBe('Shop\n\nbefore noon\n\n[ ] milk\n\n[x] eggs');
  });
});
