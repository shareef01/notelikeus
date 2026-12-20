import { BlockIcon, CheckIcon, PaletteIcon } from '@/components/icons/Icons';
import { argbToCss, NOTE_COLOR_NAMES, noteColorsForTheme, noteColorsMatch } from '@/theme/colors';
import { contentColorForBackground } from '@/theme/contrast';
import { useNotePaletteDark } from '@/theme/useNotePaletteDark';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';

const SWATCH_BASE =
  // 32px with a 12px gap in the row: centres land exactly 44px apart, which is what lets a 44px
  // hit area touch its neighbour without ever overlapping it. The arithmetic is the point — at the
  // previous 28px/8px every swatch target would have fought the next one for the same pixels.
  'tap-target relative flex size-8 shrink-0 items-center justify-center rounded-full border transition-[box-shadow,transform,border-color]';
const SWATCH_SELECTED =
  'scale-105 border-brand-primary shadow-[0_0_0_2px_rgb(var(--surface-rgb)),0_0_0_4px_rgb(var(--primary-rgb))]';
const SWATCH_IDLE = 'border-black/15 hover:scale-105 dark:border-white/15';

interface ColorSwatchProps {
  argb: number;
  selected: boolean;
  onClick: () => void;
  label?: string;
}

export function ColorSwatch({ argb, selected, onClick, label }: ColorSwatchProps) {
  const isDefault = argb === 0;
  const checkColor = isDefault ? undefined : contentColorForBackground(argb);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label ?? (isDefault ? NOTE_COLOR_NAMES[0] : 'Note color')}
      aria-pressed={selected}
      data-note-color-swatch=""
      className={`${SWATCH_BASE} ${CHROME_FOCUS} ${selected ? SWATCH_SELECTED : SWATCH_IDLE}`}
      style={{ backgroundColor: isDefault ? 'rgb(var(--surface-variant-rgb))' : argbToCss(argb) }}
    >
      {isDefault && !selected ? <BlockIcon size={13} className="text-brand-muted/55" /> : null}
      {selected ? (
        <span
          className={isDefault ? 'text-brand-primary' : undefined}
          style={checkColor ? { color: checkColor } : undefined}
        >
          <CheckIcon size={12} />
        </span>
      ) : null}
    </button>
  );
}

interface ColorSwatchRowProps {
  selectedColor: number | null;
  onSelect: (color: number | null) => void;
  /** When true, highlight the “all colors” control instead of a specific swatch. */
  allSelected?: boolean;
  onSelectAll?: () => void;
  /** Allow the palette to wrap in constrained sheet layouts. */
  wrap?: boolean;
  /**
   * Several colours at once (the filter row, NL-04). When given, it decides which swatches are
   * marked and a press reports the swatch's colour for the caller to toggle.
   */
  selectedColors?: readonly number[];
  /** When given, only the swatches matching one of these note colours are shown. */
  only?: readonly number[];
}

export function ColorSwatchRow({
  selectedColor,
  onSelect,
  allSelected = false,
  onSelectAll,
  wrap = false,
  selectedColors,
  only,
}: ColorSwatchRowProps) {
  const isDark = useNotePaletteDark();
  // Names follow the palette's own order, so they are attached before anything is filtered out.
  const colors = noteColorsForTheme(isDark)
    .map((argb, paletteIndex) => ({ argb, name: NOTE_COLOR_NAMES[paletteIndex] }))
    .filter(({ argb }) => !(onSelectAll && argb === 0))
    .filter(({ argb }) => !only || only.some((color) => noteColorsMatch(color, argb)));

  return (
    <div className={`flex items-center gap-3 ${wrap ? 'flex-wrap' : ''}`}>
      {onSelectAll ? (
        <button
          type="button"
          onClick={onSelectAll}
          aria-label="All colors"
          aria-pressed={allSelected}
          title="All colors"
          // "No colour filter" is the resting state, so it gets a quiet marker (a solid outline,
          // primary icon) instead of the double ring a chosen colour wears; two rings side by side
          // read as "a colour is picked" when none is.
          className={`${SWATCH_BASE} bg-true-surface-variant/40 ${CHROME_FOCUS} ${
            allSelected
              ? 'border-brand-primary text-brand-primary'
              : `${SWATCH_IDLE} text-brand-muted`
          }`}
        >
          <PaletteIcon size={14} />
        </button>
      ) : null}
      {onSelectAll ? <span aria-hidden className="h-5 w-px shrink-0 bg-brand-outline/40" /> : null}
      {colors.map(({ argb, name }) => {
        return (
          <ColorSwatch
            key={argb}
            argb={argb}
            label={name ?? undefined}
            selected={
              selectedColors
                ? selectedColors.some((value) => noteColorsMatch(value, argb))
                : !allSelected && selectedColor != null && noteColorsMatch(selectedColor, argb)
            }
            onClick={() =>
              onSelect(
                selectedColors
                  ? argb
                  : selectedColor != null && noteColorsMatch(selectedColor, argb)
                    ? null
                    : argb,
              )
            }
          />
        );
      })}
    </div>
  );
}
