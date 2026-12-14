import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorOptionsSheet } from '@/components/editor/EditorOptionsSheet';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** UX27-41: Share and Download as Markdown did nothing, silently, for a note with no words. */
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

function sheet(hasShareableText: boolean) {
  const onShareNote = vi.fn();
  const onExportMarkdown = vi.fn();
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(EditorOptionsSheet, {
        open: true,
        onClose: vi.fn(),
        selectedColor: 0,
        onColorSelect: vi.fn(),
        allLabels: [],
        selectedLabels: [],
        onLabelToggle: vi.fn(),
        onCreateLabel: vi.fn(),
        reminderTimestamp: null,
        onReminderChange: vi.fn(),
        onDeleteNote: vi.fn(),
        onShareNote,
        onExportMarkdown,
        hasShareableText,
      }),
    ),
  );
  const button = (name: RegExp) =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((b) => name.test(b.textContent ?? ''))!;
  return { share: button(/Share note/), download: button(/Download as Markdown/), onShareNote, onExportMarkdown };
}

it('without words, both are disabled and say why', () => {
  const { share, download, onShareNote, onExportMarkdown } = sheet(false);
  expect(share.disabled).toBe(true);
  expect(download.disabled).toBe(true);
  const reason = document.getElementById(share.getAttribute('aria-describedby')!);
  expect(reason?.textContent).toMatch(/Add a title or some text/);
  act(() => { share.click(); download.click(); });
  expect(onShareNote).not.toHaveBeenCalled();
  expect(onExportMarkdown).not.toHaveBeenCalled();
});

it('with words, both work and no reason is shown', () => {
  const { share, download, onShareNote, onExportMarkdown } = sheet(true);
  expect(share.disabled).toBe(false);
  expect(share.hasAttribute('aria-describedby')).toBe(false);
  act(() => share.click());
  expect(onShareNote).toHaveBeenCalledTimes(1);
  expect(download.disabled).toBe(false);
  expect(onExportMarkdown).not.toHaveBeenCalled();
});
