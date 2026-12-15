import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ChecklistEditor } from '@/components/editor/ChecklistEditor';
import type { ChecklistItem } from '@/types/checklist';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('UX-G — Checklist keyboard ergonomics', () => {
  const sampleItems: ChecklistItem[] = [
    { id: 'item-1', text: 'Buy groceries', isChecked: false, position: 0 },
    { id: 'item-2', text: 'Clean kitchen', isChecked: false, position: 1 },
  ];

  it('pressing Enter on a checklist item triggers creation of a new item', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onAdd = vi.fn();

    act(() => {
      root.render(
        createElement(ChecklistEditor, {
          items: sampleItems,
          contentColor: '#ffffff',
          onUpdate: vi.fn(),
          onAdd,
          onRemove: vi.fn(),
        }),
      );
    });

    const inputs = container.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="List item"]');
    expect(inputs.length).toBe(2);

    act(() => {
      inputs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onAdd).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('pressing Backspace on an empty checklist item removes it', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRemove = vi.fn();

    const itemsWithEmpty: ChecklistItem[] = [
      { id: 'item-1', text: 'Buy groceries', isChecked: false, position: 0 },
      { id: 'item-2', text: '', isChecked: false, position: 1 },
    ];

    act(() => {
      root.render(
        createElement(ChecklistEditor, {
          items: itemsWithEmpty,
          contentColor: '#ffffff',
          onUpdate: vi.fn(),
          onAdd: vi.fn(),
          onRemove,
        }),
      );
    });

    const inputs = container.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="List item"]');
    expect(inputs[1].value).toBe('');

    act(() => {
      inputs[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    });

    expect(onRemove).toHaveBeenCalledWith('item-2');

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('pressing Escape on an active item stops event propagation to prevent editor closure', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        createElement(ChecklistEditor, {
          items: sampleItems,
          contentColor: '#ffffff',
          onUpdate: vi.fn(),
          onAdd: vi.fn(),
          onRemove: vi.fn(),
        }),
      );
    });

    const inputs = container.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="List item"]');
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const stopPropagationSpy = vi.spyOn(escEvent, 'stopPropagation');

    act(() => {
      inputs[0].dispatchEvent(escEvent);
    });

    expect(stopPropagationSpy).toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('does not create endless items when Enter is pressed on an empty item', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onAdd = vi.fn();

    act(() => {
      root.render(
        createElement(ChecklistEditor, {
          items: [{ id: 'item-empty', text: '', isChecked: false, position: 0 }],
          contentColor: '#ffffff',
          onUpdate: vi.fn(),
          onAdd,
          onRemove: vi.fn(),
        }),
      );
    });

    const input = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="List item"]')!;
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onAdd).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('does not trigger item creation while IME composition is active', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onAdd = vi.fn();

    act(() => {
      root.render(
        createElement(ChecklistEditor, {
          items: sampleItems,
          contentColor: '#ffffff',
          onUpdate: vi.fn(),
          onAdd,
          onRemove: vi.fn(),
        }),
      );
    });

    const input = container.querySelector<HTMLTextAreaElement>('textarea[placeholder="List item"]')!;
    const imeEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(imeEvent, 'isComposing', { value: true });

    act(() => {
      input.dispatchEvent(imeEvent);
    });

    expect(onAdd).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});

// UX27-40: Backspace on the first or only item dropped the focus to <body>.
describe('ChecklistEditor focus after Backspace removes an item', () => {
  function mount(items: ChecklistItem[], onEmptied = vi.fn()) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let current = items;
    const render = () =>
      root.render(
        createElement(ChecklistEditor, {
          items: current,
          contentColor: '#000000',
          onUpdate: vi.fn(),
          onAdd: vi.fn(),
          onRemove: (id: string) => {
            current = current.filter((item) => item.id !== id);
            render();
          },
          onEmptied,
        }),
      );
    act(render);
    const backspaceOn = (index: number) => {
      const input = container.querySelectorAll<HTMLTextAreaElement>('textarea[placeholder="List item"]')[index];
      input.focus();
      act(() => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      });
    };
    const done = () => {
      act(() => root.unmount());
      container.remove();
    };
    return { container, backspaceOn, done, onEmptied };
  }

  it('the first item hands the focus to the one below', () => {
    const { container, backspaceOn, done } = mount([
      { id: 'a', text: '', isChecked: false, position: 0 },
      { id: 'b', text: 'Milk', isChecked: false, position: 1 },
    ]);
    backspaceOn(0);
    expect(document.activeElement).toBe(container.querySelector('textarea[placeholder="List item"]'));
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('Milk');
    done();
  });

  it('the only item asks for the body to take the focus', () => {
    const { backspaceOn, done, onEmptied } = mount([{ id: 'a', text: '', isChecked: false, position: 0 }]);
    backspaceOn(0);
    expect(onEmptied).toHaveBeenCalledTimes(1);
    done();
  });
});
