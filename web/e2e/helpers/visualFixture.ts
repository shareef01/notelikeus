import { expect, type Page } from '@playwright/test';

/**
 * The synthetic board the visual audit and the layout specs share, so "before" and "after" are
 * measured on identical content: a pinned note, a checklist, an image card, Arabic and German text,
 * a reminder, a long title, an untitled note and filler. Guest mode, written to IndexedDB through
 * the same hooks the performance spec uses. No real data.
 */
export async function enterGuestBoard(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toHaveCount(0, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue without an account' }).click();
  await page.waitForFunction(() => (window as any).__NOTELIKEUS_NOTES_STORE__?.getState().status === 'ready');
}

export interface VisualBoardOptions {
  pinned?: boolean;
  filler?: number;
  colours?: boolean;
}

export async function seedVisualBoard(page: Page, options: VisualBoardOptions = {}): Promise<void> {
  const { pinned = true, filler = 14, colours = true } = options;
  await page.evaluate(
    async ({ pinned, filler, colours }) => {
      const w = window as any;
      const label = (name: string) => ({ id: `label-${name.toLowerCase()}`, name });
      const C = colours
        ? { red: 0xffffcdd2 | 0, green: 0xffc8e6c9 | 0, blue: 0xffbbdefb | 0, yellow: 0xfffff59d | 0 }
        : { red: 0, green: 0, blue: 0, yellow: 0 };
      const make = (i: number, title: string, content: string, extra: Record<string, unknown> = {}) => ({
        id: `v${i}`, localId: i + 1, title, content, color: 0, timestamp: Date.now() - i * 3_600_000,
        isPinned: false, isArchived: false, isTrashed: false, position: i, reminderTimestamp: null,
        serverUpdatedAt: null, labels: [], attachments: [], checklist: [], ...extra,
      });
      const canvas = new OffscreenCanvas(1200, 800);
      const ctx = canvas.getContext('2d')!;
      const gradient = ctx.createLinearGradient(0, 0, 1200, 800);
      gradient.addColorStop(0, '#5b8def');
      gradient.addColorStop(1, '#e0a96d');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 1200, 800);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      await w.__NOTELIKEUS_THUMBNAIL_METRICS__.storePendingAttachment('v-img1', blob, 'image/jpeg', 'v3');
      const notes = [
        make(0, 'Quarterly planning', 'Goals for Q1: ship the offline editor, cut cold start under 200 ms, and review the sync backlog.\n\nOwners: Mara, Jonas, Aylin.', { isPinned: pinned, labels: [label('Work')], color: C.red }),
        make(1, 'Groceries', '', { checklist: [
          { id: 'a1', text: 'Oat milk', isChecked: true, position: 0 },
          { id: 'a2', text: 'Rye bread', isChecked: false, position: 1 },
          { id: 'a3', text: 'Lingonberry jam', isChecked: false, position: 2 },
          { id: 'a4', text: 'Coffee beans, medium roast', isChecked: false, position: 3 },
        ], labels: [label('Home')], color: C.green }),
        make(2, 'ملاحظة بالعربية', 'هذه ملاحظة قصيرة باللغة العربية.\nالسطر الثاني من الملاحظة مع رقم 2026.'),
        make(3, 'Wanderung am Wochenende', 'Route: Bahnhof – Waldweg – Aussichtspunkt. Proviant, Regenjacke und Karte nicht vergessen.', {
          attachments: [{ id: 'v-img1', noteId: 4, storagePath: 'pending:v-img1', type: 'image', mimeType: 'image/jpeg' }],
          labels: [label('Travel')], color: C.blue }),
        make(4, 'Call dentist', 'Ask about the 14:30 slot on Thursday.', { reminderTimestamp: Date.now() + 86_400_000, labels: [label('Health')] }),
        make(5, 'Reading list', 'Designing Data-Intensive Applications\nThe Elements of Typographic Style\nA Pattern Language', { color: C.yellow }),
        make(6, 'A very long title that keeps going to see how a card handles two lines of heading text comfortably', 'Short body.'),
        make(7, '', 'Untitled thought without a heading, only body text so the card has to lead with the preview line.'),
        ...Array.from({ length: filler }, (_, i) => make(8 + i, `Note ${i + 1}`, `Body of note ${i + 1} with a few words to wrap and give the board some density.`)),
      ];
      await w.__NOTELIKEUS_LOCAL_NOTES__.putNotes('__guest__', notes);
      w.__NOTELIKEUS_NOTES_STORE__.getState().setNotes(notes);
    },
    { pinned, filler, colours },
  );
  await expect(page.locator('[data-note-open]').first()).toBeVisible();
  await page.waitForTimeout(600);
}
