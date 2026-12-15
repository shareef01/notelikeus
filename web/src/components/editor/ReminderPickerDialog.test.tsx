import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ReminderPickerDialog } from '@/components/editor/ReminderPickerDialog';
import { toLocalDateTimeInputValue } from '@/lib/reminders/reminderTime';
import type { NotificationPermissionState } from '@/lib/reminders/reminderScheduler';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderPicker(
  initialTimestamp: number | null,
  notificationState: NotificationPermissionState = 'granted',
) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onConfirm = vi.fn();
  act(() => {
    root.render(
      createElement(ReminderPickerDialog, {
        open: true,
        initialTimestamp,
        onCancel: vi.fn(),
        onConfirm,
        onRemove: vi.fn(),
        notificationState,
      }),
    );
  });
  const setButton = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'Set',
  ) as HTMLButtonElement;
  return {
    container,
    onConfirm,
    setButton,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('ReminderPickerDialog', () => {
  it('keeps a future second-occurrence reminder enabled during the repeated hour', () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-11-07T01:15:00-05:00'));
    const existing = Date.parse('2027-11-07T01:30:00-05:00');
    const picker = renderPicker(existing);
    try {
      expect(picker.setButton.disabled).toBe(false);
      expect(picker.container.querySelector('[role="alert"]')).toBeNull();
      act(() => picker.setButton.click());
      expect(picker.onConfirm).toHaveBeenCalledWith(existing);
    } finally {
      picker.cleanup();
      clock.mockRestore();
      if (originalTz == null) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });

  it('keeps the dialog open and explains a time that has already passed', () => {
    const { container, onConfirm, setButton, cleanup } = renderPicker(Date.now() - 86_400_000);

    expect(setButton.disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('That time has passed');
    expect(container.querySelector('input')?.getAttribute('aria-invalid')).toBe('true');
    act(() => setButton.click());
    expect(onConfirm).not.toHaveBeenCalled();
    cleanup();
  });

  it('sets a time in the future', () => {
    const future = Date.now() + 2 * 86_400_000;
    const { container, onConfirm, setButton, cleanup } = renderPicker(future);

    expect(setButton.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    act(() => setButton.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    // The input has minute precision, so the confirmed time is the minute the user sees.
    expect(toLocalDateTimeInputValue(onConfirm.mock.calls[0][0])).toBe(toLocalDateTimeInputValue(future));
    cleanup();
  });

  it('keeps the other platforms\' reminder notes out of the blocked-warning flow', () => {
    const { container, cleanup } = renderPicker(null, 'denied');
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).not.toMatch(/Android|Windows/);
    const details = container.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(details.textContent).toMatch(/Android.*Windows/s);
    // The warning is the first text of the body and the platform note sits below the controls.
    expect(container.textContent!.indexOf('blocked for this site')).toBeLessThan(
      container.textContent!.indexOf('Android'),
    );
    cleanup();
  });

  it.each(['denied', 'unsupported'] as const)(
    'explains a %s notification permission before a time is chosen and sets nothing',
    (state) => {
      const { container, setButton, onConfirm, cleanup } = renderPicker(null, state);
      const alert = container.querySelector('[role="alert"]');
      expect(alert?.textContent).toMatch(
        state === 'denied' ? /blocked for this site/ : /can’t show notifications/,
      );
      // Every way to set a time is off, and each says why.
      const presets = Array.from(container.querySelectorAll('[role="group"] button'));
      expect(presets.length).toBeGreaterThan(0);
      for (const button of [...presets, setButton] as HTMLButtonElement[]) {
        expect(button.disabled).toBe(true);
        expect(button.getAttribute('aria-describedby')).toBe(alert?.id);
      }
      act(() => (presets[0] as HTMLButtonElement).click());
      expect(onConfirm).not.toHaveBeenCalled();
      cleanup();
    },
  );

  it('keeps removing an existing reminder available when notifications are blocked', () => {
    const { container, cleanup } = renderPicker(Date.now() + 3_600_000, 'denied');
    const remove = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Remove',
    ) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    cleanup();
  });

  it('says the browser will ask when permission has not been decided', () => {
    const { container, setButton, cleanup } = renderPicker(null, 'default');
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Your browser will ask');
    const presets = Array.from(container.querySelectorAll('[role="group"] button'));
    expect((presets[0] as HTMLButtonElement).disabled).toBe(false);
    expect(setButton).toBeTruthy();
    cleanup();
  });
});
