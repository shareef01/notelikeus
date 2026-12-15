import { useId } from 'react';
import { useBodyScrollLock } from '@/hooks/useBodyScrollLock';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { CloseIcon } from '@/components/icons/Icons';
import { CHROME_FOCUS } from '@/lib/ui/focusStyles';

const PRIVACY_POLICY_BODY = `Notelikeus is an offline-first notes application across Android, Windows (Desktop), and Web. You can use Notelikeus completely offline without creating an account or signing in. This policy describes how the app handles information locally on your device and when you optionally enable cloud sync.

Summary
• Offline-first by default: On Android, Windows, and Web, notes are stored locally on your device. You can use the full application without creating an account.
• Optional cloud sync: When you sign in, note text, checklists, and metadata sync to Supabase (PostgreSQL) under your user account. Attachment files may be stored in Cloudflare R2.
• Local data isolation: On Android and legacy Kotlin Windows, signing out removes the account's notes from the device; if some edits haven't been uploaded yet, the notes are kept on the device instead, encrypted and kept for that account only, out of reach of any other account that signs in there, and they upload when that account signs in there again. On Rust Windows, signing out returns to guest notes. The signed-out account’s notes and attachments stay encrypted on the device and become available when that account signs in again. On Web, they stay in the browser, encrypted and kept for that account only, out of reach of any other account that signs in there; they are removed when a different account signs in (unless they include edits that haven't been uploaded) or when you clear the site's data.
• Encryption: Android local databases are encrypted at rest with SQLCipher backed by Android Keystore. Attachment image files and staged pending bytes on Android are encrypted with AES-GCM under a dedicated Android Keystore key. The Rust Windows app seals notes, attachments and sign-in sessions with AES-GCM using a key protected by Windows DPAPI. The legacy Kotlin Windows app uses SQLCipher for notes and AES-GCM for attachments, with keys protected by DPAPI. On Web, note titles, bodies, and checklists in IndexedDB, and staged pending attachment blobs, are sealed with AES-GCM under non-extractable WebCrypto keys (profile-at-rest only; not an XSS mitigation).
• Synced cloud notes are not end-to-end encrypted by the app; they rely on TLS plus Supabase Auth, row-level security, and Worker authorization for attachments.
• Diagnostics stay local: an optional sync-diagnostics report shows counts and version numbers, never note content or credentials, and is never transmitted.
• The app does not include third-party tracking, analytics, or advertising SDKs.

Information stored on your device
• Android & Windows Desktop: Note titles, body text, colors, checklists, labels, and reminder timestamps in encrypted local storage. Local app preferences (theme, view mode, app lock status).
• Web: Note content, checklists, labels, and preferences stored in local browser storage (IndexedDB / localStorage). Operates fully as a guest / local-first PWA without requiring sign-in.

Cloud sync (optional)
When you choose to sign in and use sync, note content is stored in Supabase under your authenticated identity. Signing out on Android or legacy Kotlin Windows removes the account's notes from the device so the next account cannot inherit them; edits that haven't been uploaded yet are kept on the device, encrypted and kept for that account only, and upload when it signs in there again. On Rust Windows, signing out returns to guest notes. The signed-out account’s notes and attachments stay encrypted on the device and become available when that account signs in again. On Web they stay in the browser, encrypted and kept for that account only, until a different account signs in there or you clear the site's data. Either way, cloud data remains until you delete it.

Sign-in security check
Whenever the app emails you a code, to sign in or to confirm it's you before deleting cloud data or your account, it first runs Cloudflare Turnstile, a security check that tells people apart from automated abuse of the sign-in email. On Web it loads from challenges.cloudflare.com while the sign-in form or the confirmation step is on screen, including the sign-in form the web app shows when you first open it. On Android it runs in an in-app view of the web app's check page, and on Windows in your default browser, only when you ask for a code. Cloudflare processes information about your browser or device, such as your IP address and browser characteristics, to decide whether the request comes from a person; Cloudflare's own privacy policy covers that processing. Notelikeus receives only a single-use pass token, which is sent to Supabase with the code request. Using Notelikeus without an account on Android or Windows never runs the check.

Deleting your account
You can delete your account from Settings → Delete account in the Android, Windows and web apps. If you haven't signed in within the last ten minutes, the app first emails you a code to confirm it's you; the same applies to "Sign out and delete cloud data". Deletion takes effect immediately and cannot be undone.
• Your notes, deleted-note records and sync data are removed from Supabase at once.
• Your images are removed from Cloudflare R2, and then your account, including your email address, is removed from Supabase Auth. This normally finishes within seconds; if a service is unavailable it is retried hourly until it succeeds.
• The device you delete from removes its local copy straight away, including edits not yet uploaded. Other signed-in devices remove theirs the next time they sync.
• For a short time afterwards the server keeps your account's random internal id, with no email or note content, so a device still signed in can be told the account is gone; an hourly cleanup removes it, normally within two to three hours.
Supabase and Cloudflare may hold data in their own routine backups until those expire. Backup files you exported are yours and are not affected.

Security
• Android: SQLCipher-encrypted Room database; attachment bytes sealed with AES-GCM under Android Keystore. Optional app-wide lock uses device biometric APIs.
• Windows Desktop: The Rust Windows app seals notes, attachments and sign-in sessions with AES-GCM using a key protected by Windows DPAPI. The legacy Kotlin Windows app uses SQLCipher for notes and AES-GCM for attachments, with keys protected by DPAPI. An exported backup can recover local-only notes if the Windows profile key is lost.
• Web: Note titles, bodies, checklists and the positions of images within a note in IndexedDB, and staged pending attachment blobs, are sealed with AES-GCM under non-extractable WebCrypto keys (profile-at-rest only; not an XSS control). The rest is not sealed and is readable at the profile boundary. In IndexedDB: labels, reminder times, flags, colours, timestamps, attachment identifiers, types and sizes, and sync cursors. In local storage: the sign-in session while signed in, saved filters (their names, search words and any label names they use), recent searches, and a list of deleted notes (ids, deletion times and a fingerprint of each). In CacheStorage: the ids and times of pending reminders, never note text.
• Cloud security: PostgreSQL row-level security and authorized RPCs restrict read and write operations to the authenticated owner.

Permissions
• Internet: Authentication and cloud sync
• Notifications: Deliver reminders you schedule for notes
• Biometric: Unlock the app when app lock is enabled (Android)

Backups
Backup export and import are manual. Backup files are written to a location you choose. You are responsible for securing copied files.
• JSON: note titles, bodies, checklists, labels, colours and reminder times. No images.
• .nlkbak: a plain ZIP holding the same JSON document plus the attachment image bytes included in the export. Rename it to .zip and you can open it and see exactly what it contains.
Neither format is encrypted. Anyone who has an exported file can read the notes in it.
Neither format contains sign-in tokens, session data, encryption keys, sync cursors, or your account identifier. Device-only exports use local data. A complete backup can download images stored only in the cloud where supported. The app reports any images it cannot include.

Diagnostics
Sync diagnostics shows counts and version numbers only: app and database versions, how many notes are active, archived, trashed or pinned, how many are waiting to sync, the last sync time, and a category name for the last error. It contains no note or checklist text, no images, no email address, no sign-in tokens, and not your account identifier — your account appears only as a short scrambled tag that cannot be turned back into an identity. It is shown on screen and never transmitted; copying it is entirely your choice.

Links in notes
Tapping a link opens your default browser. Notelikeus does not track link usage.

Third parties
We do not sell your data. We do not use analytics or advertising SDKs in this app. Cloud providers used when you enable sync are Supabase (auth and note data; sign-in emails you a one-time code at the address you enter) and Cloudflare (web hosting and attachment objects). Cloudflare Turnstile runs the security check whenever the app emails you a code (see Sign-in security check).

Children
Notelikeus is not directed at children under 13. We do not knowingly collect personal information from children.

Changes
We may update this policy as the app evolves. Material changes will be reflected in the app's privacy text and the policy document.

Contact
For privacy questions, open an issue on the project's GitHub repository: https://github.com/shareef01/notelikeus/issues

Last updated: December 2026`;

const [introduction, ...policySections] = PRIVACY_POLICY_BODY.split('\n\n');
const lastUpdated = policySections.pop();

interface PrivacyPolicyDialogProps {
  open: boolean;
  onClose: () => void;
}

export function PrivacyPolicyDialog({ open, onClose }: PrivacyPolicyDialogProps) {
  const panelRef = useFocusTrap<HTMLDivElement>(open, onClose);
  const titleId = useId();
  useBodyScrollLock(open);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/80 p-4 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className="flex max-h-[min(85dvh,52rem)] w-full max-w-2xl flex-col overflow-hidden rounded-[20px] border border-brand-outline/50 bg-true-surface shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-brand-outline/35 px-5 py-4 sm:px-7">
          <div>
            <h2 id={titleId} className="text-2xl font-bold tracking-tight text-brand-primary">Privacy policy</h2>
            <p className="mt-1 text-xs text-brand-muted">{lastUpdated}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className={`grid size-11 shrink-0 place-items-center rounded-full bg-brand-primary/8 text-brand-primary ${CHROME_FOCUS}`}
          >
            <CloseIcon size={20} />
          </button>
        </header>
        <div tabIndex={0} aria-label="Privacy policy text" className={`min-h-0 overflow-y-auto overscroll-contain px-5 py-5 text-sm leading-relaxed text-brand-secondary sm:px-7 ${CHROME_FOCUS}`}>
          <p>{introduction}</p>
          {policySections.map((section) => {
            const [heading, ...lines] = section.split('\n');
            const firstBullet = lines.findIndex(line => line.startsWith('• '));
            // ES2022 target: no Array#findLastIndex.
            const lastBullet = lines.reduce((last, line, i) => (line.startsWith('• ') ? i : last), -1);
            return (
              <section key={heading} className="mt-5 space-y-2 border-t border-brand-outline/30 pt-4">
                <h3 className="text-base font-semibold text-brand-primary">{heading}</h3>
                {firstBullet < 0 ? <p>{lines.join(' ')}</p> : <>
                  {firstBullet > 0 && <p>{lines.slice(0, firstBullet).join(' ')}</p>}
                  <ul className="list-disc space-y-2 pl-5">
                    {lines.slice(firstBullet, lastBullet + 1).map(line => <li key={line}>{line.slice(2)}</li>)}
                  </ul>
                  {lastBullet < lines.length - 1 && <p>{lines.slice(lastBullet + 1).join(' ')}</p>}
                </>}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
