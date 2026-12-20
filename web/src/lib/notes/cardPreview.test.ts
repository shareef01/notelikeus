import { describe, expect, it } from 'vitest';
import { collapsePreviewBlankLines } from '@/lib/notes/cardPreview';
import { stripMarkdownForPreview } from '@/lib/text/markdown';

describe('collapsePreviewBlankLines', () => {
  it('drops blank lines between paragraphs but keeps the single line breaks', () => {
    expect(collapsePreviewBlankLines('Saturday morning\n\nBuy groceries\n\nCall the bike shop')).toBe(
      'Saturday morning\nBuy groceries\nCall the bike shop',
    );
  });

  it('drops leading and trailing blank lines so the preview starts with text', () => {
    expect(collapsePreviewBlankLines('\n\n\nLeading text\n\n')).toBe('Leading text');
  });

  it('treats whitespace-only lines as blank and preserves indentation on real lines', () => {
    expect(collapsePreviewBlankLines('  ☐ Oat milk\n   \n  ☑ Eggs\n\t\n')).toBe('  ☐ Oat milk\n  ☑ Eggs');
  });

  it('normalizes CRLF/CR line endings and leaves a single line untouched', () => {
    expect(collapsePreviewBlankLines('One\r\n\r\nTwo\rThree')).toBe('One\nTwo\nThree');
    expect(collapsePreviewBlankLines('One line only')).toBe('One line only');
  });

  it('returns an empty string for empty or blank-only content', () => {
    expect(collapsePreviewBlankLines('')).toBe('');
    expect(collapsePreviewBlankLines('\n\n   \n')).toBe('');
  });

  it('produces a preview that begins with text for content that starts with a blank line', () => {
    const stored = '\n\nA long first paragraph that will be clamped in a two-line list preview.';
    const preview = collapsePreviewBlankLines(stripMarkdownForPreview(stored));
    expect(preview).toBe('A long first paragraph that will be clamped in a two-line list preview.');
    expect(preview.startsWith('\n')).toBe(false);
  });
});
