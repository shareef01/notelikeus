import { GridViewIcon, ViewDenseIcon, ViewListIcon } from '@/components/icons/Icons';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import type { ViewColumns } from '@/store/uiStore';

const MODES: {
  value: ViewColumns;
  label: string;
  shortLabel: string;
  icon: typeof ViewListIcon;
}[] = [
  { value: 1, label: 'List — one column', shortLabel: 'List', icon: ViewListIcon },
  { value: 2, label: 'Grid — comfortable cards', shortLabel: 'Grid', icon: GridViewIcon },
  // Measured at 1024–1440 with the sidebar open, Compact and Grid often hold the same number of
  // columns (both 3 at 1280); what Compact always does is pack the cards denser. "More columns"
  // promised columns the board does not always have (D-09).
  { value: 3, label: 'Compact — denser cards', shortLabel: 'Compact', icon: ViewDenseIcon },
];

import { useRovingRadioGroup } from '@/hooks/useRovingRadioGroup';

const MODE_VALUES: ViewColumns[] = [1, 2, 3];

interface ViewModeToggleProps {
  value: ViewColumns;
  onChange: (value: ViewColumns) => void;
}

function nextMode(value: ViewColumns): ViewColumns {
  return value === 3 ? 1 : ((value + 1) as ViewColumns);
}

/** Segmented control from md up; single cycle button on phones to keep search space. */
export function ViewModeToggle({ value, onChange }: ViewModeToggleProps) {
  const current = MODES.find((mode) => mode.value === value) ?? MODES[1];
  const CurrentIcon = current.icon;
  const { getContainerProps, getRadioProps } = useRovingRadioGroup({
    items: MODE_VALUES,
    value,
    onChange,
  });

  return (
    <>
      <button
        type="button"
        onClick={() => onChange(nextMode(value))}
        className={`tap-target flex size-10 shrink-0 items-center justify-center rounded-full text-brand-muted transition-colors hover:bg-brand-primary/5 hover:text-brand-primary md:hidden ${CHROME_FOCUS}`}
        aria-label={`View: ${current.shortLabel}. Tap to change`}
        title={current.label}
      >
        <CurrentIcon size={20} />
      </button>

      <div
        className="hidden shrink-0 items-center gap-0.5 rounded-full border border-brand-outline/35 bg-true-surface-variant/55 p-1 md:flex"
        role="radiogroup"
        aria-label="Notes view size"
        {...getContainerProps()}
      >
        {MODES.map(({ value: mode, label, icon: Icon }) => {
          const selected = value === mode;
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={label}
              title={label}
              onClick={() => onChange(mode)}
              {...getRadioProps(mode)}
              className={`flex size-9 items-center justify-center rounded-full transition-all duration-150 ${CHROME_FOCUS} ${
                selected
                  ? 'view-toggle-selected bg-brand-primary text-true-surface shadow-xs font-semibold'
                  : 'text-brand-muted hover:text-brand-primary'
              }`}
            >
              <Icon size={18} />
            </button>
          );
        })}
      </div>
    </>
  );
}
