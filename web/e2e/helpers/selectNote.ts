import { expect, type Page } from '@playwright/test';

/**
 * Selects the note whose checkbox is named by [fragment], the way a person does.
 *
 * On a touch screen the circle is hidden and lets taps through until selecting starts, so the first
 * note is selected by a long press on its card; once selecting, the circles take taps. A long press
 * works with a mouse too, so this one path serves both pointers. Force-clicking the hidden circle
 * stopped working on touch when it began letting taps through: the tap opened the note instead.
 */
export async function selectNote(page: Page, fragment: string): Promise<void> {
  const checkbox = page.getByRole('checkbox', { name: fragment, exact: false }).first();
  if (await page.locator('[data-selecting]').count()) {
    await checkbox.click({ force: true });
  } else {
    const card = page.locator('article', { has: checkbox }).locator('[data-note-open]').first();
    const box = (await card.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
  }
  await expect(checkbox, `"${fragment}" should be selected`).toHaveAttribute('aria-checked', 'true');
}
