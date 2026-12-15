import type { ChecklistItem } from '@/types/checklist';

/** The words an editor holds, as plain text a person can paste elsewhere. */
export function draftAsText(draft: { title: string; content: string; checklist: ChecklistItem[] }): string {
  const items = [...draft.checklist]
    .sort((a, b) => a.position - b.position)
    .map((item) => `${item.isChecked ? '[x]' : '[ ]'} ${item.text}`);
  return [draft.title, draft.content, ...items].filter((part) => part.trim() !== '').join('\n\n');
}

/** Writes only when called, and reports failure instead of throwing: clipboards can be blocked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
