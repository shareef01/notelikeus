import { useId } from 'react';
import {
  ModalDialog,
  dialogCancelButtonClass,
  dialogPrimaryButtonClass,
} from '@/components/ui/ModalDialog';
import {
  getGuestAdoptionOffer, GuestAdoptionOfferChanged, importGuestNotes, keepGuestNotesSeparate,
} from '@/lib/local/guestAdoptionOffer';
import { loadLocalNotesIntoStore } from '@/lib/local/hydrateFromRemote';
import { reconcileNowAfterUserAction } from '@/lib/notes/notesSyncService';
import { formatUnknownError } from '@/lib/errors/formatUnknownError';
import { useAuthStore, selectUserId } from '@/store/authStore';
import { useGuestAdoptionStore } from '@/store/guestAdoptionStore';
import { useToastStore } from '@/store/toastStore';

const secondaryButtonClass = dialogCancelButtonClass.replace('text-brand-muted', 'text-brand-primary font-medium');

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The guest-notes question after sign-in (docs/GUEST_ADOPTION.md). "Not now" is first, so it has
 * the initial focus, and it is also what Escape does: the default decides nothing.
 */
export function GuestAdoptionDialog() {
  const titleId = useId();
  const pending = useGuestAdoptionStore((state) => state.pending);
  const busy = useGuestAdoptionStore((state) => state.busy);
  const error = useGuestAdoptionStore((state) => state.error);
  const signedInUserId = useAuthStore(selectUserId);

  // A question asked for another account (signed out or switched meanwhile) is never shown.
  const open = pending != null && pending.userId === signedInUserId;
  if (!open || !pending) return null;
  const { userId, offer } = pending;
  const isCurrent = () => selectUserId(useAuthStore.getState()) === userId
    && useGuestAdoptionStore.getState().pending === pending;

  const notNow = () => {
    if (isCurrent() && !useGuestAdoptionStore.getState().busy) useGuestAdoptionStore.getState().close();
  };
  const keepSeparate = () => {
    if (!isCurrent() || useGuestAdoptionStore.getState().busy) return;
    keepGuestNotesSeparate(userId, offer);
    useGuestAdoptionStore.getState().close();
    useToastStore.getState().show('Guest notes kept in this browser, separate from your account');
  };
  const importNotes = async () => {
    const store = useGuestAdoptionStore.getState();
    if (!isCurrent() || store.busy) return;
    store.setBusy(true);
    store.setError(null);
    try {
      await importGuestNotes(userId, offer);
      if (!isCurrent()) return;
    } catch (failure: unknown) {
      if (!isCurrent()) return;
      if (failure instanceof GuestAdoptionOfferChanged) {
        try {
          const updated = await getGuestAdoptionOffer(userId);
          if (!isCurrent()) return;
          if (updated) {
            store.ask(userId, updated);
            store.setError('Guest notes changed. Review the updated count before importing.');
          } else {
            store.close();
          }
          return;
        } catch (refreshFailure: unknown) {
          console.warn('[Notelikeus] Could not refresh the guest note offer:', formatUnknownError(refreshFailure));
        }
      }
      if (!isCurrent()) return;
      console.warn('[Notelikeus] Guest note import failed:', formatUnknownError(failure));
      store.setBusy(false);
      store.setError('Could not finish importing guest notes. Try again.');
      return;
    }
    try {
      await loadLocalNotesIntoStore(userId);
      if (!isCurrent()) return;
      useGuestAdoptionStore.getState().close();
      useToastStore.getState().show(`Imported ${plural(offer.notes, 'guest note')}`);
      void reconcileNowAfterUserAction(userId).catch(() => {
        // The sync banner reports it; the notes are already saved in this browser.
      });
    } catch (failure: unknown) {
      if (!isCurrent()) return;
      console.warn('[Notelikeus] Could not refresh notes after guest import:', formatUnknownError(failure));
      store.close();
      useToastStore.getState().show('Guest notes saved. Reload to see them.');
    }
  };

  const pictures = offer.pictures > 0 ? ` and ${plural(offer.pictures, 'picture')}` : '';
  return (
    <ModalDialog open onClose={notNow} ariaLabelledBy={titleId}>
      <h2 id={titleId} className="text-lg font-semibold text-brand-primary">
        Notes from guest mode
      </h2>
      <p className="mt-2 text-sm text-brand-muted">
        This browser has {plural(offer.notes, 'note')}
        {pictures} written without an account. Import them into this account (they will sync to your
        other devices), or keep them separate in this browser (shown again after you sign out).
        Nothing is uploaded unless you import.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-red-600">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" className={dialogCancelButtonClass} onClick={notNow} disabled={busy}>
          Not now
        </button>
        <button type="button" className={secondaryButtonClass} onClick={keepSeparate} disabled={busy}>
          Keep separate
        </button>
        <button type="button" className={dialogPrimaryButtonClass} onClick={() => void importNotes()} disabled={busy}>
          {busy ? 'Importing…' : 'Import guest notes'}
        </button>
      </div>
    </ModalDialog>
  );
}
