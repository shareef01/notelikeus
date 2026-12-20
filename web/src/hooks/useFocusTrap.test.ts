import { describe, expect, it, vi } from 'vitest';
import { act, createElement, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useFocusTrap } from '@/hooks/useFocusTrap';

function mountTrap(
  open: boolean,
  onClose: () => void,
  closeOnEscape = true,
): () => void {
  const container = document.createElement('div');
  document.body.appendChild(container);

  function TrapHost() {
    const panelRef = useFocusTrap<HTMLDivElement>(open, onClose, { closeOnEscape });
    useEffect(() => {
      panelRef.current?.querySelector('button')?.focus();
    }, [panelRef]);
    return createElement(
      'div',
      { ref: panelRef },
      createElement('button', { type: 'button' }, 'Inside'),
    );
  }

  const root = createRoot(container);
  act(() => {
    root.render(createElement(TrapHost));
  });

  return () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };
}

describe('useFocusTrap', () => {
  it('calls onClose when Escape is pressed and closeOnEscape is true', () => {
    const onClose = vi.fn();
    const unmount = mountTrap(true, onClose, true);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  // UX27-37: Escape while an IME is composing cancels the candidate, not the dialog.
  it('ignores Escape while an input method is composing', () => {
    const onClose = vi.fn();
    const unmount = mountTrap(true, onClose, true);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, keyCode: 229 }));
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('does not call onClose when closeOnEscape is false', () => {
    const onClose = vi.fn();
    const unmount = mountTrap(true, onClose, false);

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(onClose).not.toHaveBeenCalled();
    unmount();
  });

  /**
   * EditorScreen rebuilds `onFloatClose` on every render (`useNoteEditor` returns a fresh object),
   * so a trap keyed on the handler identity re-ran on every keystroke: the cleanup restored focus
   * to the opener and the re-run focused the panel's first element, moving the caret out of the
   * note body and onto the back button after a single character.
   */
  it('keeps focus in place when the handler identity changes on re-render', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    let setText: ((value: string) => void) | undefined;

    function Panel() {
      const [text, setTextState] = useState('');
      setText = setTextState;
      const panelRef = useFocusTrap<HTMLDivElement>(true, () => {});
      return createElement(
        'div',
        { ref: panelRef },
        createElement('button', { type: 'button', id: 'toolbar' }, 'Bold'),
        createElement('textarea', { id: 'body', value: text, onChange: () => {} }),
      );
    }

    const root = createRoot(container);
    act(() => {
      root.render(createElement(Panel));
    });

    const body = container.querySelector('#body') as HTMLTextAreaElement;
    act(() => {
      body.focus();
    });
    act(() => {
      setText?.('h');
    });

    expect(document.activeElement).toBe(body);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  /**
   * Each trap listens on `document`, where `stopPropagation()` does not stop sibling listeners.
   * Without an owner rule, dismissing the link dialog also closed the editor behind it.
   */
  it('gives Escape to the innermost trap only', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const closeOuter = vi.fn();
    const closeInner = vi.fn();

    function Nested() {
      const outerRef = useFocusTrap<HTMLDivElement>(true, closeOuter);
      const innerRef = useFocusTrap<HTMLDivElement>(true, closeInner);
      return createElement(
        'div',
        { ref: outerRef },
        createElement('button', { type: 'button' }, 'Back'),
        createElement(
          'div',
          { ref: innerRef },
          createElement('button', { type: 'button' }, 'Cancel'),
        ),
      );
    }

    const root = createRoot(container);
    act(() => {
      root.render(createElement(Nested));
    });

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  /** Once the inner dialog is gone, Escape must reach the trap that is now innermost. */
  it('hands Escape back to the outer trap after the inner one closes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const closeOuter = vi.fn();
    let setInnerOpen: ((open: boolean) => void) | undefined;

    function Nested() {
      const [innerOpen, setOpen] = useState(true);
      setInnerOpen = setOpen;
      const outerRef = useFocusTrap<HTMLDivElement>(true, closeOuter);
      const innerRef = useFocusTrap<HTMLDivElement>(innerOpen, () => {});
      return createElement(
        'div',
        { ref: outerRef },
        createElement('button', { type: 'button' }, 'Back'),
        innerOpen
          ? createElement(
              'div',
              { ref: innerRef },
              createElement('button', { type: 'button' }, 'Cancel'),
            )
          : null,
      );
    }

    const root = createRoot(container);
    act(() => {
      root.render(createElement(Nested));
    });
    act(() => {
      setInnerOpen?.(false);
    });
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(closeOuter).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  // Safari does not focus a button that is clicked, so the trigger is not document.activeElement.
  it('gives focus back to a pressed trigger that the browser did not focus', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'More options';
    document.body.appendChild(trigger);
    (document.activeElement as HTMLElement | null)?.blur();
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(document.activeElement).toBe(document.body);

    const unmount = mountTrap(true, vi.fn());
    unmount();

    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  // Safari instead focuses the nearest focusable ancestor, such as a toolbar with tabIndex=-1.
  it('gives focus back to the pressed trigger, not the container the browser focused instead', () => {
    const toolbar = document.createElement('div');
    toolbar.tabIndex = -1;
    const trigger = document.createElement('button');
    toolbar.appendChild(trigger);
    document.body.appendChild(toolbar);
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    toolbar.focus();

    const unmount = mountTrap(true, vi.fn());
    unmount();

    expect(document.activeElement).toBe(trigger);
    toolbar.remove();
  });

  it('uses real focus for a surface opened from the keyboard after an earlier press', () => {
    const toolbar = document.createElement('div');
    toolbar.tabIndex = -1;
    const pressed = document.createElement('button');
    toolbar.appendChild(pressed);
    document.body.appendChild(toolbar);
    pressed.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    toolbar.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));

    const unmount = mountTrap(true, vi.fn());
    unmount();

    expect(document.activeElement).toBe(toolbar);
    toolbar.remove();
  });

  /**
   * Note options toggles closeOnEscape while its Delete confirmation is up. Re-running the setup
   * effect for that change restored focus to the opener, then remembered a control that unmounts
   * with the sheet, so the Escape that closed the sheet dropped focus on <body>.
   */
  it('keeps its opener and focus when closeOnEscape changes while open', () => {
    const trigger = document.createElement('button');
    trigger.textContent = 'More options';
    document.body.appendChild(trigger);
    trigger.focus();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const onClose = vi.fn();
    let setCloseOnEscape: ((value: boolean) => void) | undefined;

    function Host() {
      const [closeOnEscape, set] = useState(true);
      setCloseOnEscape = set;
      const panelRef = useFocusTrap<HTMLDivElement>(true, onClose, { closeOnEscape });
      return createElement(
        'div',
        { ref: panelRef },
        createElement('button', { type: 'button', id: 'done' }, 'Done'),
        createElement('button', { type: 'button', id: 'delete' }, 'Delete note'),
      );
    }

    const root = createRoot(container);
    act(() => {
      root.render(createElement(Host));
    });
    const del = container.querySelector('#delete') as HTMLButtonElement;
    act(() => {
      del.focus();
    });

    // The confirmation opens: the sheet is not torn down and focus stays where it was.
    act(() => {
      setCloseOnEscape?.(false);
    });
    expect(document.activeElement).toBe(del);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // The confirmation closes: Escape belongs to the sheet again, and the sheet still remembers
    // the trigger that opened it.
    act(() => {
      setCloseOnEscape?.(true);
    });
    expect(document.activeElement).toBe(del);
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
    container.remove();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});
