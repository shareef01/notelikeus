import type { EditorLayout } from '@/store/uiStore';

/** Fullscreen fills the viewport with the neutral editor surface. */
export const FULLSCREEN_EDITOR_SHELL_CLASS = 'fixed inset-0 z-40 flex flex-col';

/** Keep a comfortable writing measure inside every desktop editor layout. */
export function editorWritingColumnClass(layout: EditorLayout, isTabletUp: boolean): string {
  if (!isTabletUp) return '';
  return layout === 'dock' ? 'max-w-editor' : 'mx-auto max-w-editor';
}

/** Which frame the editor sits in: phones always fill the screen; desktop follows the layout. */
export type EditorShellKind = 'phone' | 'dock' | 'fullscreen' | 'float';

export function editorShellKind(layout: EditorLayout, isTabletUp: boolean): EditorShellKind {
  if (!isTabletUp) return 'phone';
  return layout === 'dock' ? 'dock' : layout === 'fullscreen' ? 'fullscreen' : 'float';
}

/**
 * The editor frame's two boxes for each layout. Every layout uses the same two elements (outer, then
 * the panel that holds the note) and changes only their classes, so switching layout restyles the
 * editor instead of remounting it: the caret, selection, scroll position and undo history survive.
 */
export function editorShellClasses(kind: EditorShellKind): { outer: string; panel: string } {
  const fill = 'relative flex h-full w-full flex-col';
  switch (kind) {
    case 'phone':
      return { outer: 'fixed inset-0 z-40 flex flex-col bg-black/40', panel: fill };
    case 'dock':
      return { outer: fill, panel: fill };
    case 'fullscreen':
      return { outer: FULLSCREEN_EDITOR_SHELL_CLASS, panel: fill };
    case 'float':
      return {
        outer: 'fixed inset-0 z-40 flex items-center justify-center bg-black/45 p-4 sm:p-6',
        panel:
          'relative flex h-[min(52rem,90dvh)] w-full max-w-[60rem] flex-col overflow-hidden rounded-note border border-brand-outline/40 shadow-2xl animate-in fade-in zoom-in-95 duration-200',
      };
  }
}
