import type { ChecklistItem } from '@/types/checklist';
import { CloseIcon } from '@/components/icons/Icons';
import { sortChecklistItems } from '@/types/checklist';

interface ChecklistEditorProps {
  items: ChecklistItem[];
  contentColor: string;
  onUpdate: (id: string, text: string, isChecked: boolean) => void;
  onAdd: (afterId?: string) => string | void;
  onRemove: (id: string) => void;
  onConvertToText?: () => void;
  /** Backspace removed the last item, so the note is text again: the body should take the focus. */
  onEmptied?: () => void;
}

import { useRef, useEffect, useLayoutEffect } from 'react';

export function ChecklistEditor({
  items,
  contentColor,
  onUpdate,
  onAdd,
  onRemove,
  onConvertToText,
  onEmptied,
}: ChecklistEditorProps) {
  const sorted = sortChecklistItems(items);
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const pendingFocusId = useRef<string | 'new' | null>(null);

  // An item is a one-row textarea that grows with its text: an <input> cannot wrap, so a long item was
  // cut off at the edge of a phone and could not be read in full.
  // Two passes, all writes then all reads, so a long list costs one layout rather than one per item.
  const fitItems = () => {
    const fields = [...inputRefs.current.values()];
    for (const field of fields) field.style.height = 'auto';
    const heights = fields.map((field) => field.scrollHeight);
    fields.forEach((field, i) => {
      field.style.height = `${heights[i]}px`;
    });
  };
  const textSignature = sorted.map((item) => item.text).join('\u0000');
  useLayoutEffect(fitItems, [textSignature, sorted.length]);
  useEffect(() => {
    window.addEventListener('resize', fitItems);
    return () => window.removeEventListener('resize', fitItems);
  }, []);

  useEffect(() => {
    if (pendingFocusId.current) {
      inputRefs.current.get(pendingFocusId.current)?.focus();
      pendingFocusId.current = null;
    }
  }, [sorted]);

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLTextAreaElement>,
    item: ChecklistItem,
    index: number,
  ) => {
    if (e.key === 'Enter') {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (item.text.trim() === '') {
        return;
      }
      pendingFocusId.current = onAdd(item.id) ?? null;
    } else if (e.key === 'Backspace' && item.text === '') {
      e.preventDefault();
      // The focus goes to the item above, or below for the first one; removing the only item makes the
      // note text again, where the body takes it (UX27-40).
      const neighbour = sorted[index - 1] ?? sorted[index + 1];
      if (neighbour) pendingFocusId.current = neighbour.id;
      onRemove(item.id);
      if (!neighbour) onEmptied?.();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
    }
  };

  return (
    <div className="mt-5 space-y-1">
      {sorted.map((item, index) => (
        <div key={item.id} className="flex min-h-12 items-center gap-2">
          <input
            type="checkbox"
            checked={item.isChecked}
            onChange={(event) => onUpdate(item.id, item.text, event.target.checked)}
            className="check-round tap-target tap-target-y size-6 shrink-0"
            style={{ color: contentColor }}
            aria-label={item.text || 'Checklist item'}
          />
          <textarea
            ref={(el) => {
              if (el) inputRefs.current.set(item.id, el);
              else inputRefs.current.delete(item.id);
            }}
            data-checklist-item=""
            rows={1}
            value={item.text}
            onChange={(event) => onUpdate(item.id, event.target.value.replace(/\r?\n/g, ' '), item.isChecked)}
            onKeyDown={(event) => handleKeyDown(event, item, index)}
            placeholder="List item"
            dir="auto"
            className={`min-w-0 flex-1 resize-none overflow-hidden bg-transparent py-1 text-base leading-relaxed outline-none placeholder:text-current placeholder:opacity-80 ${
              item.isChecked ? 'line-through' : ''
            }`}
            style={{ color: contentColor }}
          />
          {/* 36px visual box with a 44px touch hit area: it is the last control in the row, so the
              expanded square reaches into the row's gap and padding, not into the text field. */}
          <button
            type="button"
            onClick={() => onRemove(item.id)}
            className="tap-target flex size-9 shrink-0 items-center justify-center rounded-full opacity-60 transition-[opacity,background-color] hover:bg-[color-mix(in_srgb,currentColor_10%,transparent)] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            style={{ color: contentColor }}
            aria-label={item.text.trim() ? `Remove ${item.text.trim()}` : 'Remove empty item'}
          >
            <CloseIcon size={18} />
          </button>
        </div>
      ))}

      <button
        type="button"
        onClick={() => { pendingFocusId.current = onAdd() ?? null; }}
        className="mt-2 flex items-center gap-2 rounded-note px-2 py-2 text-base font-medium opacity-90 transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
        style={{ color: contentColor }}
      >
        <span className="text-xl leading-none">+</span>
        List item
      </button>

      {onConvertToText && items.length > 0 ? (
        <button
          type="button"
          onClick={onConvertToText}
          className="mt-1 rounded-note px-2 py-2 text-sm font-medium opacity-75 transition-opacity hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          style={{ color: contentColor }}
        >
          Convert to text
        </button>
      ) : null}
    </div>
  );
}
