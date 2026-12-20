/** Strip lightweight markdown for note card previews (matches Android RichTextParser). */
export function stripMarkdownForPreview(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    // Android and Windows also accept the underscore spelling of bold, so a preview must strip
    // it before the single-underscore italic rule can leave half of it behind.
    .replace(/__(.+?)__/g, '$1')
    .replace(/_(.+?)_/g, '$1')
    .replace(/\[(.+?)\]\([^)]+\)/g, '$1')
    .replace(/^• /gm, '')
    // Task-list syntax typed or pasted as text reads as a checkbox, not as brackets.
    .replace(/^(\s*)[-*] \[ \] /gm, '$1☐ ')
    .replace(/^(\s*)[-*] \[[xX]\] /gm, '$1☑ ');
}

const SAFE_HREF_SCHEME = /^(?:https?:|mailto:)/i;
const ANY_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Normalizes a note-authored URL for use as an anchor href. Bare domains/paths
 * are treated as https (matching the link-insert dialog); any explicit scheme
 * other than http(s)/mailto (javascript:, data:, vbscript:, ...) is rejected,
 * since note content can arrive unreviewed via typed text or backup import.
 */
export function toSafeHref(url: string): string {
  const trimmed = url.trim();
  if (SAFE_HREF_SCHEME.test(trimmed)) return trimmed;
  if (!ANY_SCHEME.test(trimmed)) return `https://${trimmed}`;
  return '#';
}
