import { useState } from 'react';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';
import { copyText } from '@/lib/notes/outdatedDraft';

interface Props {
  /** The unsaved words, as text. Empty when there is nothing to lose. */
  draftText: string;
  /** Images added in this tab and not yet stored cannot be copied as text. */
  hasPendingAttachments: boolean;
  contentColor: string;
  onDiscard: () => void;
  /** Replaceable so tests need not reload the page. */
  reload?: () => void;
}

const button = `rounded-full bg-[color-mix(in_srgb,currentColor_14%,transparent)] px-3 py-1.5 font-medium disabled:opacity-50 ${CHROME_FOCUS}`;

/**
 * A newer build has upgraded the local database, so this tab cannot save. Retrying cannot help:
 * only the newer code can open it. Nothing here copies or reloads by itself; the person copies the
 * draft, then reloads.
 */
export function OutdatedDatabaseNotice({ draftText, hasPendingAttachments, contentColor, onDiscard, reload }: Props) {
  // Both are tied to the exact text they were made for: typing afterwards makes them stale.
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [confirmedText, setConfirmedText] = useState<string | null>(null);
  const [copyBlocked, setCopyBlocked] = useState(false);
  const hasDraft = draftText !== '';
  const copiedCurrent = copiedText === draftText;
  const confirmedCurrent = confirmedText === draftText;
  const copiedStale = hasDraft && copiedText !== null && !copiedCurrent;
  const mayReload = !hasDraft || copiedCurrent || confirmedCurrent;

  async function handleCopy() {
    const text = draftText; // what was asked for, even if typing continues while the clipboard works
    const ok = await copyText(text);
    setCopiedText(ok ? text : null);
    setCopyBlocked(!ok);
  }

  return (
    <div
      role="alert"
      className="mb-4 flex flex-col gap-2 rounded-note border border-red-500/40 bg-red-500/10 p-3 text-sm"
      style={{ color: contentColor }}
    >
      <span>
        Notelikeus was updated in another tab, so this tab cannot save. Your text is still here.
        {hasDraft ? ' Copy it, then reload this page.' : ' Reload this page.'}
        {' '}If the message returns after reloading, close every Notelikeus tab and open it again while online.
      </span>
      {hasPendingAttachments ? (
        <span>Images added in this tab are not stored yet and cannot be copied. Reloading loses them.</span>
      ) : null}
      {copiedCurrent && hasDraft ? <span>Draft copied.</span> : null}
      {copiedStale ? <span>The text changed after it was copied. Copy it again.</span> : null}
      {copyBlocked && hasDraft ? (
        <>
          <span>Copying was blocked. Select the text below and copy it yourself.</span>
          <textarea
            readOnly
            aria-label="Draft text"
            value={draftText}
            rows={6}
            onFocus={(event) => event.currentTarget.select()}
            className="w-full rounded-note border border-current/30 bg-transparent p-2"
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={confirmedCurrent}
              onChange={(event) => setConfirmedText(event.target.checked ? draftText : null)}
            />
            I have copied this text myself. Reloading discards it from this tab.
          </label>
        </>
      ) : null}
      <span className="flex flex-wrap gap-2">
        {hasDraft ? (
          <button type="button" className={button} onClick={() => void handleCopy()}>
            Copy draft
          </button>
        ) : null}
        <button
          type="button"
          className={button}
          disabled={!mayReload}
          onClick={() => (reload ?? (() => window.location.reload()))()}
        >
          Reload page
        </button>
        <button type="button" onClick={onDiscard} className={`rounded-full px-3 py-1.5 font-medium underline underline-offset-2 ${CHROME_FOCUS}`}>
          Discard changes
        </button>
      </span>
    </div>
  );
}
