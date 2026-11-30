import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FULLSCREEN_EDITOR_SHELL_CLASS,
  editorShellClasses,
  editorShellKind,
  editorWritingColumnClass,
} from '@/screens/main/editorShellLayout';

// Read from the vitest root (web/) rather than from import.meta.url, which the transform does not
// hand back as a file: URL.
const editorScreen = readFileSync(
  resolve(process.cwd(), 'src/screens/EditorScreen.tsx'),
  'utf8',
);

/** The single shell every layout renders through. */
function shellMarkup(): string {
  const start = editorScreen.indexOf('const editorShell = (children: ReactNode) => (');
  expect(start).toBeGreaterThan(-1);
  return editorScreen.slice(start, start + 1400);
}

describe('editorWritingColumnClass', () => {
  it('constrains the writing measure in every desktop layout', () => {
    expect(editorWritingColumnClass('fullscreen', true)).toBe('mx-auto max-w-editor');
    expect(editorWritingColumnClass('dock', true)).toBe('max-w-editor');
    expect(editorWritingColumnClass('float', true)).toBe('mx-auto max-w-editor');
  });

  it('adds nothing on phones, where the viewport is already the constraint', () => {
    expect(editorWritingColumnClass('fullscreen', false)).toBe('');
    expect(editorWritingColumnClass('dock', false)).toBe('');
  });
});

describe('fullscreen editor shell', () => {
  /**
   * The regression: the shell used to be `max-w-4xl` centred on a plain app-background backdrop,
   * so "full screen" rendered as a narrow coloured panel between two wide grey gutters — most
   * obviously around 1046x512, where the panel is barely wider than the dock layout it replaced.
   */
  it('fills the viewport instead of centring a fixed-width panel', () => {
    expect(FULLSCREEN_EDITOR_SHELL_CLASS).toContain('fixed inset-0');
    expect(FULLSCREEN_EDITOR_SHELL_CLASS).not.toMatch(/max-w-/);
    expect(FULLSCREEN_EDITOR_SHELL_CLASS).not.toMatch(/\bjustify-center\b/);
  });

  it('is the note surface itself, with no backdrop showing through beside it', () => {
    expect(editorShellClasses('fullscreen').outer).toBe(FULLSCREEN_EDITOR_SHELL_CLASS);
    expect(editorShellClasses('fullscreen').panel).not.toMatch(/max-w-|border-x|background-rgb/);
    expect(shellMarkup()).toContain('style={surface}');
  });

  /** The dialog semantics the focus trap and the overlay keyboard handling depend on. */
  it('keeps the dialog role, label, and panel refs on the shell', () => {
    const shell = shellMarkup();

    expect(shell).toContain('ref={setShellPanel}');
    expect(shell).toContain("role={isDialogShell ? 'dialog' : undefined}");
    expect(shell).toContain("aria-modal={isDialogShell ? 'true' : undefined}");
    expect(shell).toContain("aria-label={isDialogShell ? 'Note editor' : undefined}");
    expect(editorScreen).toContain("overlayPanelRef.current = shellKind === 'phone' || shellKind === 'fullscreen' ? node : null;");
    expect(editorScreen).toContain("floatPanelRef.current = shellKind === 'float' ? node : null;");
  });
});

describe('one editor frame for every layout', () => {
  /**
   * The regression: each layout returned its own element tree (and MainScreen mounted docked and
   * overlay editors from different branches), so switching layout remounted the note and lost the
   * caret, selection, scroll position and undo history.
   */
  it('renders a single shell rather than a tree per layout', () => {
    expect(editorScreen).not.toContain("if (editorLayout === 'fullscreen') {");
    expect(editorScreen).not.toContain("if (editorLayout === 'dock') {");
    expect(editorScreen.match(/data-editor-surface=""/g)?.length).toBe(1);
  });

  it('maps phones to the phone frame and desktop layouts to their own', () => {
    expect(editorShellKind('dock', false)).toBe('phone');
    expect(editorShellKind('dock', true)).toBe('dock');
    expect(editorShellKind('fullscreen', true)).toBe('fullscreen');
    expect(editorShellKind('float', true)).toBe('float');
  });
});
