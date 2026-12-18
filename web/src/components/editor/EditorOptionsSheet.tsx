import { ColorSwatchRow } from '@/components/layout/ColorSwatch';
import { ResponsiveSheet } from '@/components/layout/ResponsiveSheet';
import { TrashIcon, AddIcon, ShareIcon, DownloadIcon } from '@/components/icons/Icons';
import { ConfirmDialog } from '@/components/ui/ModalDialog';
import { CHROME_FOCUS, FIELD_BORDER, INPUT_FOCUS } from '@/lib/ui/focusStyles';
import { reminderPresets } from '@/lib/reminders/reminderTime';
import {
  notificationPermissionState,
  type NotificationPermissionState,
} from '@/lib/reminders/reminderScheduler';
import {
  REMINDER_PERMISSION_PROMPT_HINT,
  reminderBlockedMessage,
} from '@/lib/reminders/reminderPermissionCopy';
import { WARNING_ALERT } from '@/lib/ui/alertStyles';
import type { Label } from '@/types/label';
import { useId, useState } from 'react';

function formatReminderInputValue(timestamp: number | null): string {
  if (timestamp == null) return '';
  const date = new Date(timestamp);
  const offset = date.getTimezoneOffset();
  const local = new Date(date.getTime() - offset * 60_000);
  return local.toISOString().slice(0, 16);
}

function formatReminderLabel(timestamp: number | null): string {
  if (timestamp == null) return 'No reminder set';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

interface EditorOptionsSheetProps {
  open: boolean;
  onClose: () => void;
  selectedColor: number;
  onColorSelect: (color: number) => void;
  allLabels: Label[];
  selectedLabels: Label[];
  onLabelToggle: (label: Label) => void;
  onCreateLabel: (name: string) => void;
  reminderTimestamp: number | null;
  onReminderChange: (timestamp: number | null) => void;
  onDeleteNote: () => void;
  onShareNote?: () => void;
  onExportMarkdown?: () => void;
  /** Read from the browser when omitted; injectable for tests. */
  notificationState?: NotificationPermissionState;
  /** Share and Markdown carry the note's words only; with none they have nothing to send (UX27-41). */
  hasShareableText?: boolean;
}

export function EditorOptionsSheet({
  open,
  onClose,
  selectedColor,
  onColorSelect,
  allLabels,
  selectedLabels,
  onLabelToggle,
  onCreateLabel,
  reminderTimestamp,
  onReminderChange,
  onDeleteNote,
  onShareNote,
  onExportMarkdown,
  notificationState,
  hasShareableText = true,
}: EditorOptionsSheetProps) {
  const [newLabel, setNewLabel] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const reminderBlockedId = useId();

  if (!open) return null;

  // Read on every render so a permission changed in another tab is picked up.
  const permission = notificationState ?? notificationPermissionState();
  const reminderBlocked = reminderBlockedMessage(permission) != null;

  // Permission + future-date checks live in useNoteEditor's setReminderTimestamp, shared with
  // the quick-pick chips below and the bell-icon dialog — not duplicated here.
  const handleReminderInput = (value: string) => {
    if (!value) {
      onReminderChange(null);
      return;
    }
    const nextTimestamp = new Date(value).getTime();
    if (Number.isNaN(nextTimestamp)) return;
    onReminderChange(nextTimestamp);
  };

  return (
    <>
      <ResponsiveSheet open={open} onClose={onClose} ariaLabel="Note options" maxWidthClass="md:max-w-xl" closeOnEscape={!confirmDelete} panelClassName="scroll-pt-24">
        <header data-sheet-sticky="" className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-brand-outline/35 bg-true-surface px-5 py-3">
          <h2 className="text-lg font-semibold text-brand-primary">Note options</h2>
          <button type="button" onClick={onClose} className={`min-h-11 rounded-full bg-brand-primary/8 px-4 text-sm font-semibold text-brand-primary ${CHROME_FOCUS}`}>Done</button>
        </header>
        <section className="px-5 py-4">
          <h3 className="text-chrome-label">Color</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            <ColorSwatchRow
              selectedColor={selectedColor}
              onSelect={(color) => color != null && onColorSelect(color)}
              wrap
            />
          </div>
        </section>

        <section className="border-t border-brand-outline/35 px-5 py-4">
          <h3 className="text-chrome-label">Labels</h3>
          <ul className="mt-2">
            {allLabels.map((label) => {
              const checked = selectedLabels.some((entry) => entry.id === label.id);
              return (
                <li key={label.id}>
                  <label className="flex min-h-12 cursor-pointer items-center gap-3 py-2">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onLabelToggle(label)}
                      className="size-5 rounded accent-brand-primary"
                    />
                    <span className="text-base text-brand-primary">{label.name}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {/* A form, so Enter in the field adds the label as the button does. */}
          <form
            className="mt-2 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!newLabel.trim()) return;
              onCreateLabel(newLabel);
              setNewLabel('');
            }}
          >
            <input
              type="text"
              value={newLabel}
              onChange={(event) => setNewLabel(event.target.value)}
              placeholder="New label"
              aria-label="New label name"
              className={`min-w-0 flex-1 rounded-note ${FIELD_BORDER} bg-true-surface-variant px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${INPUT_FOCUS}`}
            />
            <button
              type="submit"
              disabled={!newLabel.trim()}
              className={`flex items-center gap-1 rounded-note bg-brand-primary px-4 py-2 text-sm font-bold text-true-surface disabled:opacity-40 ${CHROME_FOCUS}`}
            >
              <AddIcon size={18} />
              Add
            </button>
          </form>
        </section>

        <section className="border-t border-brand-outline/35 px-5 py-4">
          <h3 className="text-chrome-label">Reminder</h3>
          <p className="mt-2 text-sm text-brand-muted">{formatReminderLabel(reminderTimestamp)}</p>
          <p className="mt-2 text-xs leading-5 text-brand-muted">
            Web reminders are best-effort. They can be delayed or missed if the browser is fully
            closed or inactive.
          </p>
          {reminderBlockedMessage(permission) ? (
            <p id={reminderBlockedId} role="alert" className={`${WARNING_ALERT} mt-3 px-3 py-2 text-sm`}>
              {reminderBlockedMessage(permission)}
            </p>
          ) : permission === 'default' && reminderTimestamp == null ? (
            <p className="mt-2 text-xs leading-5 text-brand-muted">{REMINDER_PERMISSION_PROMPT_HINT}</p>
          ) : null}

          <div className="mt-4 flex flex-wrap gap-2">
            {reminderPresets().map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onReminderChange(preset.at)}
                disabled={reminderBlocked}
                aria-describedby={reminderBlocked ? reminderBlockedId : undefined}
                // tap-target-y: these sit at 26px because the row is dense, but they are the fastest
                  // thing in the reminder flow to reach for, so the target is 44px tall while the
                  // chip keeps its size.
                  className={`tap-target tap-target-y rounded-full border border-brand-outline px-3 py-1 text-xs font-medium text-brand-secondary hover:bg-brand-primary/5 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${CHROME_FOCUS}`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <input
            type="datetime-local"
            value={formatReminderInputValue(reminderTimestamp)}
            onChange={(event) => handleReminderInput(event.target.value)}
            aria-label="Reminder date and time"
            disabled={reminderBlocked}
            aria-describedby={reminderBlocked ? reminderBlockedId : undefined}
            // An <input> draws no ::after, so the tap-target helpers cannot enlarge it: the box itself is 44px.
            className={`mt-4 min-h-11 w-full rounded-note ${FIELD_BORDER} bg-true-surface-variant px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${INPUT_FOCUS}`}
          />
          {reminderTimestamp != null ? (
            <button
              type="button"
              onClick={() => onReminderChange(null)}
              className={`mt-3 rounded text-sm font-medium text-brand-muted hover:text-brand-primary transition-colors ${CHROME_FOCUS}`}
            >
              Clear reminder
            </button>
          ) : null}
        </section>

        <section className="border-t border-brand-outline/35 px-3 py-2">
          <button
            type="button"
            onClick={() => {
              onShareNote?.();
              onClose();
            }}
            disabled={!hasShareableText}
            aria-describedby={hasShareableText ? undefined : 'share-needs-text'}
            className="flex w-full items-center min-h-12 gap-3 rounded-xl px-3 py-2 text-left text-sm text-brand-primary transition-colors hover:bg-brand-primary/5 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <ShareIcon size={24} className="text-brand-muted" />
            Share note
          </button>
          <button
            type="button"
            onClick={() => {
              onExportMarkdown?.();
              onClose();
            }}
            disabled={!hasShareableText}
            aria-describedby={hasShareableText ? undefined : 'share-needs-text'}
            className="flex w-full items-center min-h-12 gap-3 rounded-xl px-3 py-2 text-left text-sm text-brand-primary transition-colors hover:bg-brand-primary/5 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            <DownloadIcon size={24} className="text-brand-muted" />
            Download as Markdown (.md)
          </button>
          {hasShareableText ? null : (
            <p id="share-needs-text" className="px-3 pb-1 text-xs text-brand-muted">
              Add a title or some text to share or download this note. Pictures aren’t included.
            </p>
          )}
        </section>

        <section className="border-t border-brand-outline/35 px-3 pb-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="flex w-full items-center min-h-12 gap-3 rounded-xl px-3 py-2 text-left text-sm text-red-700 transition-colors dark:text-red-400 hover:bg-brand-primary/5"
          >
            <TrashIcon size={24} className="text-red-700/80 dark:text-red-400/70" />
            Delete note
          </button>
        </section>

      </ResponsiveSheet>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete note?"
        description="This note will be moved to trash on your synced devices."
        confirmLabel="Delete"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          onDeleteNote();
          onClose();
        }}
      />
    </>
  );
}
