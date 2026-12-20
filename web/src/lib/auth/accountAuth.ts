import {
  endDeletedAccountSessionSupabase,
  sendEmailSignInCodeSupabase,
  signOutSupabase,
  verifyEmailSignInCodeSupabase,
} from '@/lib/auth/supabaseAuth';
import { clearOwner } from '@/lib/local/notesLocalRepository';
import { clearPendingAttachmentsForOwner } from '@/lib/local/pendingAttachmentRepository';
import { deleteAllSupabaseCloudData } from '@/lib/supabase/deleteAllUserCloudData';
import { requestAccountDeletion } from '@/lib/supabase/deleteAccount';
import { stopNotesRealtimeSync } from '@/lib/notes/notesSyncService';
import { hideDeletedAccountLocally } from '@/lib/notes/deletedAccountVisibility';
import {
  DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE,
  DeletedAccountCleanupError,
  clearDeletedAccountCleanupPending,
  markDeletedAccountCleanupPending,
} from '@/lib/notes/deletedAccountCleanup';
import { useAuthStore } from '@/store/authStore';
import { useNotesStore } from '@/store/notesStore';
import { captureOwnerScope } from '@/lib/local/ownerScope';

/**
 * Step 1 of email sign-in: emails a one-time code (creating the account on first use).
 * [captchaToken] is the Turnstile token the hosted project requires; builds without CAPTCHA omit it.
 */
export async function sendEmailSignInCode(email: string, captchaToken?: string): Promise<void> {
  await sendEmailSignInCodeSupabase(email, captchaToken);
}

/** Step 2 of email sign-in: exchanges the typed code for a session. */
export async function verifyEmailSignInCode(email: string, code: string): Promise<void> {
  await verifyEmailSignInCodeSupabase(email, code);
}

/**
 * Signs out. With [options.deleteCloudData], first deletes the account's cloud data and then this
 * browser's copy of it.
 *
 * The local copy has to go with the cloud one: its notes, pending edits and pending attachments are
 * exactly what the next sign-in pushes, so keeping them uploaded everything straight back into the
 * cloud the user had just emptied. Android and Windows already wipe local account data on sign-out.
 * The local wipe runs only after the cloud wipe succeeded (a failed wipe throws before it), and
 * before sign-out, while the account id is still known.
 *
 * An ordinary sign-out keeps the local copy, so offline edits upload at the next sign-in.
 */
export async function signOutAccount(options: { deleteCloudData?: boolean; ownerId?: string } = {}): Promise<void> {
  const scope = captureOwnerScope();
  const ownerId = options.ownerId ?? useAuthStore.getState().user?.uid;
  if (ownerId && scope.ownerId !== ownerId) throw new Error('Account changed');
  if (options.deleteCloudData) {
    if (!ownerId) throw new Error('Sign in again to delete cloud data.');
    try { await deleteAllSupabaseCloudData(ownerId); }
    catch (error) { scope.assertActive(); throw error; }
    if (ownerId && scope.isActive()) {
      await clearOwner(ownerId);
      await clearPendingAttachmentsForOwner(ownerId);
    }
  }
  if (!scope.isActive()) return;
  await signOutSupabase();
}

/**
 * Removes this browser's copy of an account that has been deleted, and ends its session.
 *
 * Only ever called on a definite answer from the server. Pending edits go with the notes: they are
 * what the next sign-in would otherwise try to push, and the account they belong to is gone.
 *
 * Owner/epoch scoped and idempotent. The account's rows are always cleared under its own owner id,
 * so a cleanup that finishes after the user has switched to another account cannot remove that
 * account's data, sign it out, or replace its screen. Session-wide effects run only while the
 * deleted owner is still the active one. A failure leaves the durable pending marker in place and
 * throws a [DeletedAccountCleanupError] — the session is not ended over an uncleaned browser, and
 * Retry runs this same function again.
 */
export async function clearDeletedAccount(ownerId: string | undefined): Promise<void> {
  if (!ownerId) return;
  const scope = captureOwnerScope();
  const ownerIsActive = () => scope.ownerId === ownerId && scope.isActive();
  markDeletedAccountCleanupPending(ownerId);
  if (ownerIsActive()) hideDeletedAccountLocally(ownerId, stopNotesRealtimeSync);

  // Attempt both clears even if the first fails, so Retry resumes from progress instead of
  // starting over. Both are scoped to this owner id only.
  const failures: unknown[] = [];
  try {
    await clearOwner(ownerId);
  } catch (error) {
    failures.push(error);
  }
  try {
    await clearPendingAttachmentsForOwner(ownerId);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length > 0) {
    if (ownerIsActive()) {
      useNotesStore.getState().setError(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
    }
    throw new DeletedAccountCleanupError(failures[0]);
  }

  if (ownerIsActive()) {
    try {
      await endDeletedAccountSessionSupabase(ownerId);
    } catch (error) {
      if (ownerIsActive()) {
        useNotesStore.getState().setError(DELETED_ACCOUNT_CLEANUP_FAILED_MESSAGE);
      }
      throw new DeletedAccountCleanupError(error);
    }
  }
  // Only a complete cleanup forgets that this browser owes the owner a removal.
  clearDeletedAccountCleanupPending(ownerId);
}

/**
 * Deletes the signed-in account for good, everywhere, then this browser's copy of it.
 *
 * Throws before touching anything local if the server did not accept the request.
 */
export async function deleteAccount(ownerId = useAuthStore.getState().user?.uid): Promise<void> {
  if (!ownerId) throw new Error('Sign in again to delete your account.');
  const assertOwner = () => {
    if (useAuthStore.getState().user?.uid !== ownerId) throw new Error('Account changed; confirm deletion again for the account you intend to delete.');
  };
  assertOwner();
  try {
    await requestAccountDeletion(ownerId);
  } catch (error) {
    // A late reauthentication refusal must not turn into a deletion prompt for another account.
    assertOwner();
    throw error;
  }
  await clearDeletedAccount(ownerId);
}
