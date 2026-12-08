import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Attachment } from '@/types/attachment';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/lib/attachments/attachmentPreviewCache', () => ({
  peekAttachmentPreviewUrl: () => null,
  resolveAttachmentPreviewUrl: (noteId: string) => Promise.resolve(`blob:${noteId}`),
  retainAttachmentPreview: () => {},
  releaseAttachmentPreview: () => {},
}));
vi.mock('@/lib/attachments/attachmentThumbnailCache', () => ({
  peekAttachmentThumbnailUrl: () => null,
  retainAttachmentThumbnail: () => {},
  releaseAttachmentThumbnail: () => {},
}));

import { AttachmentImageStrip } from '@/components/editor/AttachmentImageStrip';

const attachment: Attachment = { id: 'a1', noteId: 0, storagePath: 'pending:a1', type: 'image' };

let container: HTMLDivElement;
let root: Root;

function render(noteId: string, attachments = [attachment]) {
  act(() => {
    root.render(createElement(AttachmentImageStrip, {
      noteId, attachments, contentColor: '#000', onRemove: () => {}, inlineSlots: new Map(),
    }));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function loadEnlargedImage() {
  const image = document.querySelector<HTMLImageElement>('img[alt="Enlarged note attachment"]')!;
  Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 320 });
  Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 600 });
  act(() => {
    image.dispatchEvent(new Event('load'));
  });
}

const viewerStatus = () =>
  document.querySelector('[role="dialog"][aria-label="Image viewer"] [role="group"] [role="status"]')?.textContent;

describe('AttachmentImageStrip', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
  });

  it('keeps an open viewer zoomed when the draft is first saved and gets its note id', async () => {
    render('draft');
    await flush();
    act(() => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Open image"]')!.click();
    });
    loadEnlargedImage();
    act(() => {
      document.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click();
    });
    expect(viewerStatus()).toBe('150% of fit');

    // The autosave assigns the draft its id, and its attachments the note's local id.
    render('7', [{ ...attachment, noteId: 7 }]);
    await flush();

    expect(viewerStatus()).toBe('150% of fit');
    expect(document.querySelector('button[aria-label="Fit image to viewer"]')!.getAttribute('aria-disabled'))
      .toBe('false');
  });
});
