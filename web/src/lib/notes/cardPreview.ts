/**
 * Shape text for a card preview without touching the stored note.
 *
 * `stripMarkdownForPreview` keeps the note's line breaks, and the card renders them with
 * `whitespace-pre-line` inside a `line-clamp`. A blank line still occupies a clamped line: with a
 * two-line preview, "Saturday morning\n\nBuy groceries…" used line 1 for text and line 2 for the
 * empty line, so the browser's truncation ellipsis sat alone on an empty line ("…") — and a note
 * that started with blank lines showed only that ellipsis. Dropping blank lines gives those lines
 * to the text while keeping the meaningful single line breaks (checklist markers, short lines).
 * The stored content and the editor are untouched; this only affects what a card displays (D-08).
 */
export function collapsePreviewBlankLines(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .join('\n');
}
