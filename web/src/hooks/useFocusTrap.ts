import { useEffect, useRef } from 'react';
import { isImeComposing } from '@/lib/ui/keyboard';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Safari does not focus a button that is clicked: it focuses the nearest focusable ancestor, or
 * <body>, so a dialog opened by a click would hand focus back there on close. The control just
 * pressed stands in for it. A key press forgets it, so a surface opened from the keyboard uses
 * real focus.
 */
let lastPressed: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (event) => {
      lastPressed = event.target instanceof Element ? event.target.closest<HTMLElement>(FOCUSABLE) : null;
    },
    true,
  );
  document.addEventListener('keydown', () => { lastPressed = null; }, true);
}

/** What focus should return to when a surface opened now closes. */
export function focusOrigin(): HTMLElement | null {
  const active = document.activeElement;
  const pressed = lastPressed?.isConnected ? lastPressed : null;
  if (pressed && (!active || active.contains(pressed))) return pressed;
  return active instanceof HTMLElement && active !== document.body ? active : pressed;
}

interface TrapEntry {
  getPanel: () => HTMLElement | null;
  dismiss: () => void;
}

/**
 * Every currently open trap, in the order they opened.
 *
 * Each trap listens on `document`, and `stopPropagation()` does not stop the other listeners
 * already bound to that same node — so without an owner rule, one Escape ran every open trap's
 * `onClose`: dismissing the link dialog also closed the editor underneath it.
 */
const openTraps: TrapEntry[] = [];

/**
 * The trap that owns the keyboard: the most recently opened one that has no other open trap
 * nested inside it. Containment rather than push order, because React commits child effects
 * before parent ones — a dialog and its host opening in the same commit would otherwise hand the
 * keyboard to the host.
 *
 * This governs Tab as well as Escape. A dialog opened from inside the editor is a DOM descendant
 * of the editor's own panel, so the editor's Tab handler also saw the inner dialog's last control
 * as *its* last control, wrapped focus to its own first one, and threw the user out of the dialog
 * they were in — the opposite of what aria-modal promises.
 */
function innermostTrap(): TrapEntry | null {
  for (let index = openTraps.length - 1; index >= 0; index--) {
    const entry = openTraps[index]!;
    const panel = entry.getPanel();
    if (!panel) continue;
    const wrapsAnotherTrap = openTraps.some((other) => {
      if (other === entry) return false;
      const otherPanel = other.getPanel();
      return otherPanel != null && panel.contains(otherPanel);
    });
    if (!wrapsAnotherTrap) return entry;
  }
  return null;
}

/** Whether a dialog, sheet or overlay is holding the keyboard right now. */
export function isFocusTrapOpen(): boolean {
  return openTraps.some((entry) => entry.getPanel() != null);
}

/** Browser Back dismisses the same innermost dialog as Escape. */
export function dismissFocusTrapExcept(...panels: (HTMLElement | null)[]): boolean {
  const entry = innermostTrap();
  if (!entry || panels.includes(entry.getPanel())) return false;
  entry.dismiss();
  return true;
}

/**
 * Traps focus inside a dialog while `open`: focuses the first focusable element,
 * wraps Tab/Shift+Tab at the panel's edges, closes on Escape, and restores focus
 * to whatever triggered the dialog on close. Mirrors ResponsiveSheet's trap for
 * dialogs that don't use that component's sheet/modal layout.
 */
export function useFocusTrap<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
  options?: { closeOnEscape?: boolean },
) {
  const panelRef = useRef<T>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const closeOnEscape = options?.closeOnEscape ?? true;

  /**
   * Callers pass freshly-built closures — EditorScreen rebuilds `onFloatClose` on every
   * keystroke, because `useNoteEditor` returns a new object each render. Reading the handler
   * through a ref keeps this effect keyed on `open` alone. With `onClose` in the dependency
   * array the effect tore down and re-ran on every render, and its cleanup restores focus to
   * the opener before the re-run refocuses the panel's first element — so a single keystroke
   * moved the caret out of the note body and onto the back button.
   */
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  // Same treatment for closeOnEscape: a caller may toggle it while the trap is open (Note options
  // does while its Delete confirmation is up). Keeping it out of the setup effect's dependencies
  // means the trap is not torn down and rebuilt — which restored focus to the opener, then
  // overwrote the remembered opener with a control that later unmounts.
  const closeOnEscapeRef = useRef(closeOnEscape);
  useEffect(() => {
    closeOnEscapeRef.current = closeOnEscape;
  }, [closeOnEscape]);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current = focusOrigin();
    const panel = panelRef.current;
    const focusables = panel?.querySelectorAll<HTMLElement>(FOCUSABLE);
    focusables?.[0]?.focus();

    const entry: TrapEntry = { getPanel: () => panelRef.current,
      dismiss: () => { if (closeOnEscapeRef.current) onCloseRef.current(); } };
    openTraps.push(entry);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isImeComposing(event)) return;
        if (innermostTrap() !== entry) return;
        if (!closeOnEscapeRef.current) {
          // Owning Escape and refusing it is the point of a non-dismissable trap: swallow the
          // key so a trap further out does not close instead.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      // Only the innermost open trap wraps Tab, for the same reason it owns Escape.
      if (innermostTrap() !== entry) return;

      const items = panel.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (items.length === 0) return;

      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      const index = openTraps.indexOf(entry);
      if (index !== -1) openTraps.splice(index, 1);
      document.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [open]);

  return panelRef;
}
