import { CheckIcon } from '@/components/icons/Icons';
import type { AccentColor, ThemeBase, ThemePreference } from '@/store/settingsStore';

export const BASE_ORDER: ThemeBase[] = ['system', 'light', 'dark'];
export const ACCENT_ORDER: AccentColor[] = ['neutral', 'blue', 'green'];

type SwatchMeta = {
  label: string;
  /** Main fill — the surface colour this option produces. */
  surface: string;
  /** The primary hue, shown as a dot. */
  accent: string;
  /** Second half, for the System split. */
  surfaceAlt?: string;
};

const BASE_META: Record<ThemeBase, SwatchMeta> = {
  system: {
    label: 'System',
    surface: '#f4f4f2',
    surfaceAlt: '#1b1b1b',
    accent: '#8b8b8b',
  },
  light: { label: 'Light', surface: '#ffffff', accent: '#151515' },
  dark: { label: 'Dark', surface: '#1b1b1b', accent: '#ededed' },
};

const ACCENT_META: Record<AccentColor, SwatchMeta> = {
  neutral: { label: 'Neutral', surface: '#ffffff', accent: '#151515' },
  blue: { label: 'Blue', surface: '#ffffff', accent: '#0b57d0' },
  green: { label: 'Green', surface: '#ffffff', accent: '#1b6b2e' },
};

function Swatch({ meta, selected }: { meta: SwatchMeta; selected: boolean }) {
  // The preview stays whole: the check is a corner badge outside the circle, so what the option
  // looks like is never covered by the sign that it is chosen.
  return (
    <span className="relative flex size-10 sm:size-11">
      <span
        className={`relative flex size-full items-center justify-center overflow-hidden rounded-full ${
          selected
            ? 'ring-2 ring-brand-primary ring-offset-2 ring-offset-true-surface'
            : 'ring-1 ring-brand-outline/45'
        }`}
      >
        {meta.surfaceAlt ? (
          <>
            <span
              className="absolute inset-0"
              style={{
                background: `linear-gradient(120deg, ${meta.surface} 49.5%, ${meta.surfaceAlt} 50.5%)`,
              }}
            />
            <span
              className="absolute left-[28%] top-[30%] size-1.5 rounded-full shadow-sm"
              style={{ backgroundColor: '#151515' }}
              aria-hidden
            />
            <span
              className="absolute right-[28%] bottom-[30%] size-1.5 rounded-full shadow-sm"
              style={{ backgroundColor: '#f5f5f5' }}
              aria-hidden
            />
          </>
        ) : (
          <>
            <span className="absolute inset-0" style={{ backgroundColor: meta.surface }} />
            <span
              className="absolute left-1/2 top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-sm"
              style={{ backgroundColor: meta.accent }}
              aria-hidden
            />
          </>
        )}
      </span>
      {selected ? (
        <span
          className="absolute -right-1 -top-1 z-10 flex size-4 items-center justify-center rounded-full bg-brand-primary text-true-surface ring-2 ring-true-surface"
          aria-hidden
          data-swatch-check=""
        >
          <CheckIcon size={10} />
        </span>
      ) : null}
    </span>
  );
}

import { useRovingRadioGroup } from '@/hooks/useRovingRadioGroup';

function SwatchRow<T extends string>({
  label,
  order,
  meta,
  value,
  onChange,
}: {
  label: string;
  order: T[];
  meta: Record<T, SwatchMeta>;
  value: T;
  onChange: (next: T) => void;
}) {
  const { getContainerProps, getRadioProps } = useRovingRadioGroup({
    items: order,
    value,
    onChange,
  });

  return (
    <div>
      <p className="px-1 pb-2 text-[11px] font-semibold uppercase tracking-wide text-brand-muted">
        {label}
      </p>
      <div
        className="grid grid-cols-3 gap-2"
        role="radiogroup"
        aria-label={label}
        {...getContainerProps()}
      >
        {order.map((option) => {
          const optionMeta = meta[option];
          const selected = value === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={optionMeta.label}
              onClick={() => onChange(option)}
              {...getRadioProps(option)}
              className={`flex flex-col items-center gap-2 rounded-xl border px-1 py-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-brand-primary/50 forced-colors:focus-visible:[outline:2px_solid_Highlight] forced-colors:focus-visible:outline-offset-2 ${
                selected ? 'border-brand-primary/50 bg-brand-primary/10' : 'border-brand-outline/35 hover:bg-brand-primary/5'
              }`}
            >
              <Swatch meta={optionMeta} selected={selected} />
              <span
                className={`text-center text-xs leading-tight sm:text-sm ${
                  selected ? 'font-semibold text-brand-primary' : 'font-medium text-brand-muted'
                }`}
              >
                {optionMeta.label}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface ThemePickerProps {
  value: ThemePreference;
  onBaseChange: (base: ThemeBase) => void;
  onAccentChange: (accent: AccentColor) => void;
  onAmoledChange: (amoled: boolean) => void;
}

/**
 * Appearance as three independent settings, matching the Kotlin clients.
 *
 * It used to be one row of six fused themes, where "OLED", "Midnight" and "Forest" each bundled a
 * black level with a hue — so a blue theme could never also be pure black. Splitting them makes
 * every combination reachable, and makes the two clients agree on what appearance even is.
 */
export function ThemePicker({
  value,
  onBaseChange,
  onAccentChange,
  onAmoledChange,
}: ThemePickerProps) {
  // Pure black is a dark-theme idea, and on System it depends on what the OS is doing right now.
  const amoledApplies = value.base !== 'light';

  return (
    <div className="flex flex-col gap-5 px-4 py-4 sm:px-5 sm:py-5">
      <SwatchRow
        label="Theme"
        order={BASE_ORDER}
        meta={BASE_META}
        value={value.base}
        onChange={onBaseChange}
      />
      <SwatchRow
        label="Accent"
        order={ACCENT_ORDER}
        meta={ACCENT_META}
        value={value.accent}
        onChange={onAccentChange}
      />
      <label
        className={`flex items-center justify-between gap-4 rounded-xl border border-brand-outline/35 px-3 py-3 ${
          amoledApplies ? '' : 'opacity-45'
        }`}
      >
        <span>
          <span className="block text-sm font-medium text-brand-primary">Pure black</span>
          <span className="block text-xs text-brand-muted">
            True black backgrounds on dark themes. Saves power on OLED screens.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="peer sr-only"
          checked={value.amoled}
          disabled={!amoledApplies}
          onChange={(event) => onAmoledChange(event.target.checked)}
        />
        <span aria-hidden className="relative h-6 w-11 shrink-0 rounded-full border border-brand-outline bg-true-surface-variant transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-[18px] after:rounded-full after:bg-brand-muted after:transition-transform peer-checked:bg-brand-primary peer-checked:after:translate-x-5 peer-checked:after:bg-true-surface peer-focus-visible:ring-2 peer-focus-visible:ring-brand-primary" />
      </label>
    </div>
  );
}
