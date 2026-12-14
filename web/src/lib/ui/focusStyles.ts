/** Shared keyboard focus ring for chrome controls (drawer, toolbar, settings rows). */
export const CHROME_FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary';

/**
 * Focus for a text field: the same 2px ring as chrome controls. A field used to signal focus by
 * tinting its 1px border at 40–50% opacity, a change too faint to find the caret's field by.
 */
export const INPUT_FOCUS =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-primary focus:border-brand-primary';

/**
 * Border of a boxed text field. The boundary is what shows that a field is there, so it must reach
 * 3:1 against what surrounds it (WCAG 1.4.11) in every theme. The outline token at 40–100% measured
 * about 1.1–1.35:1 in the dark theme. `themeContrast.test.ts` asserts this alpha against every theme
 * block in globals.css, so keep the two in step.
 */
// 0.85 on every client (Compose `FIELD_BORDER_ALPHA`, Slint `Theme.field-border`), so a field
// looks the same everywhere; Android dialogs sit on surfaceContainerHigh and need that margin.
// See docs/design/DESIGN_SYSTEM.md §4.
export const FIELD_BORDER_MUTED_ALPHA = 0.85;
export const FIELD_BORDER = 'border border-brand-muted/85';
