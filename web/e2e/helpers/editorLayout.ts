import { expect, type Page } from '@playwright/test';

export type EditorLayoutName = 'Float note' | 'Dock note' | 'Full screen';

/** The layout menu in the editor header (tablet and up): open it and choose one of the three. */
export async function chooseEditorLayout(page: Page, name: EditorLayoutName): Promise<void> {
  await page.getByRole('button', { name: /^Editor layout:/ }).click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
  await expect(page.getByRole('menuitemradio', { name })).toHaveCount(0);
}

/** The layout the trigger currently reports. */
export async function currentEditorLayout(page: Page): Promise<string> {
  const label = (await page.getByRole('button', { name: /^Editor layout:/ }).getAttribute('aria-label')) ?? '';
  return label.replace(/^Editor layout: /, '').replace(/\. Change layout$/, '');
}
