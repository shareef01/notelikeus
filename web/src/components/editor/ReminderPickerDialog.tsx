import { useEffect, useId, useState } from 'react';
import { ModalDialog } from '@/components/ui/ModalDialog';
import {
  fromLocalDateTimeInputValue,
  initialReminderInputValue,
  reminderPresets,
} from '@/lib/reminders/reminderTime';
import {
  notificationPermissionState,
  type NotificationPermissionState,
} from '@/lib/reminders/reminderScheduler';
import {
  REMINDER_PERMISSION_PROMPT_HINT,
  reminderBlockedMessage,
} from '@/lib/reminders/reminderPermissionCopy';
import { WARNING_ALERT } from '@/lib/ui/alertStyles';
import { CHROME_FOCUS, FIELD_BORDER } from '@/lib/ui/focusStyles';


interface ReminderPickerDialogProps {
  open: boolean;
  initialTimestamp: number | null;
  onCancel: () => void;
  onConfirm: (timestamp: number) => void;
  onRemove: () => void;
  /** Read from the browser when omitted; injectable for tests. */
  notificationState?: NotificationPermissionState;
}

export function ReminderPickerDialog({
  open,
  initialTimestamp,
  onCancel,
  onConfirm,
  onRemove,
  notificationState,
}: ReminderPickerDialogProps) {
  const [value, setValue] = useState(() => initialReminderInputValue(initialTimestamp));
  const titleId = useId();
  const presetsLabelId = useId();

  useEffect(() => {
    if (open) setValue(initialReminderInputValue(initialTimestamp));
  }, [open, initialTimestamp]);

  if (!open) return null;

  const parsed = fromLocalDateTimeInputValue(value, initialTimestamp);
  // A past time used to enable Set; the editor then refused it in a toast after this dialog had
  // closed, so the user lost what they typed. Say so here, where it can still be changed.
  const isPast = parsed != null && parsed <= Date.now();
  const pastHintId = `${titleId}-past`;
  // Read on every render (cheap) so a permission changed in another tab is picked up.
  const permission = notificationState ?? notificationPermissionState();
  const blockedMessage = reminderBlockedMessage(permission);
  const blocked = blockedMessage != null;
  const blockedHintId = `${titleId}-blocked`;

  return (
    <ModalDialog open={open} onClose={onCancel} ariaLabelledBy={titleId}>
        <h2 id={titleId} className="text-lg font-semibold">
          Set reminder
        </h2>
        <p className="mt-2 text-xs text-brand-muted">
          Rings while Notelikeus is open or was used recently.
        </p>

        {blocked ? (
          <p id={blockedHintId} role="alert" className={`${WARNING_ALERT} mt-3 px-3 py-2 text-sm`}>
            {blockedMessage}
          </p>
        ) : permission === 'default' ? (
          <p className="mt-2 text-xs text-brand-muted">
            {REMINDER_PERMISSION_PROMPT_HINT}
          </p>
        ) : null}

        {/* The same three quick choices the Android and Windows dialogs offer, resolved by the
            shared arithmetic in reminderTime.ts so all three land on the same instant. Choosing
            one confirms directly: it is already an exact answer. */}
        <div
          role="group"
          aria-labelledby={presetsLabelId}
          className="mt-4 flex flex-wrap gap-2"
        >
          <span id={presetsLabelId} className="sr-only">
            Quick reminder choices
          </span>
          {reminderPresets().map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onConfirm(preset.at)}
              disabled={blocked}
              aria-describedby={blocked ? blockedHintId : undefined}
              className={`rounded-full border border-brand-outline/50 px-3 py-1.5 text-sm text-brand-primary transition-colors hover:bg-brand-primary/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${CHROME_FOCUS}`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <label htmlFor={`${titleId}-at`} className="mt-5 block text-xs text-brand-muted">
          Or choose date &amp; time
        </label>
        <input
          id={`${titleId}-at`}
          type="datetime-local"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          aria-invalid={isPast || undefined}
          aria-describedby={isPast ? pastHintId : undefined}
          className={`mt-1.5 w-full rounded-note ${FIELD_BORDER} bg-transparent px-4 py-3 text-sm text-brand-primary outline-none focus:border-brand-primary/50 ${CHROME_FOCUS}`}
        />

        {isPast ? (
          <p id={pastHintId} role="alert" className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">
            That time has passed. Choose a time in the future.
          </p>
        ) : null}

        <details className="mt-4 text-xs text-brand-muted">
          <summary className={`cursor-pointer rounded ${CHROME_FOCUS}`}>How reminders work</summary>
          <p className="mt-1.5">
            On the web a reminder can be late, or missed, if the browser is fully closed. The Android
            app uses system alarms, and the Windows app rings while it is running, including from the
            system tray.
          </p>
        </details>

        <div className="mt-5 flex justify-end gap-2">
          {initialTimestamp != null ? (
            <button
              type="button"
              onClick={onRemove}
              className={`mr-auto rounded-note px-4 py-2 text-sm text-red-700 dark:text-red-400 transition-colors hover:bg-red-500/10 dark:hover:bg-red-950/30 ${CHROME_FOCUS}`}
            >
              Remove
            </button>
          ) : null}
          <button
            type="button"
            onClick={onCancel}
            className={`rounded-note px-4 py-2 text-sm text-brand-muted transition-colors hover:text-brand-primary ${CHROME_FOCUS}`}
          >
            Cancel
          </button>
          <button
            type="button"
            // Disabled on an unparseable value rather than on an empty string: a half-typed
            // datetime-local reads as a non-empty value that `new Date` answers NaN for, and
            // confirming that used to set `reminderTimestamp` to NaN.
            onClick={() => parsed != null && !isPast && !blocked && onConfirm(parsed)}
            disabled={parsed == null || isPast || blocked}
            aria-describedby={blocked ? blockedHintId : undefined}
            className={`rounded-note bg-brand-primary px-4 py-2 text-sm font-semibold text-true-surface transition-transform disabled:opacity-40 active:scale-95 ${CHROME_FOCUS}`}
          >
            Set
          </button>
        </div>
    </ModalDialog>
  );
}
