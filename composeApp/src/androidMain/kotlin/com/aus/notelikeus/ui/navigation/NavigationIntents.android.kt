package com.aus.notelikeus.ui.navigation

import android.content.Context
import android.content.Intent
import com.aus.notelikeus.data.backup.NoteBackupImporter
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import java.util.UUID

actual object InternalNavigationToken {
    private var token: String? = null

    actual fun init(context: Any) {
        if (token != null) return
        val ctx = (context as Context).applicationContext
        val prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val stored = prefs.getString(KEY, null)?.takeIf { it.isNotBlank() }
        if (stored != null) {
            token = stored
            return
        }
        val created = UUID.randomUUID().toString()
        // commit(): the first launch must have the value on disk before a widget PendingIntent
        // can be built, and tests simulate process death by forgetting the in-memory copy.
        prefs.edit().putString(KEY, created).commit()
        token = created
    }

    actual fun current(): String = token ?: ""

    actual fun matches(intent: Any?): Boolean {
        val i = intent as? Intent ?: return false
        return i.getStringExtra(EXTRA_INTERNAL_NAV_TOKEN) == current()
    }

    /** Drops the in-memory copy so the next [init] must reload from disk (process-death stand-in). */
    internal fun forgetInMemoryForTests() {
        token = null
    }

    private const val KEY = "token"
    internal const val PREFS_NAME = "notelikeus_internal_nav"
}

actual fun extractEditorNoteId(intent: Any?): Long? {
    val i = intent as? Intent ?: return null
    if (!InternalNavigationToken.matches(i)) return null

    val noteId = extractRawEditorNoteId(i) ?: return null
    if (!ownerBindingAllowsNavigation(i)) return null
    return noteId
}

private fun extractRawEditorNoteId(i: Intent): Long? {
    // Check extra first
    val idFromExtra = i.getLongExtra("noteId", -1L).takeIf { it != -1L }
    if (idFromExtra != null) return idFromExtra

    // Check deep link. Reminders used host `note` before the widget helper; keep both.
    val data = i.data ?: return null
    if (data.scheme == "notelikeus" && (data.host == "editor" || data.host == "note")) {
        return data.lastPathSegment?.toLongOrNull()
    }
    return null
}

/**
 * Once the adoption owner binding is active, an internal note intent may only open a note when it
 * carries the owner that is currently live. A stale reminder notification or widget from a departed
 * owner, or an unbound intent written before owner binding existed, is rejected instead of opening
 * whichever note currently owns that id.
 */
private fun ownerBindingAllowsNavigation(i: Intent): Boolean {
    if (!GuestAdoptionBlocking.ownerBindingActive()) return true
    val boundOwner = i.getStringExtra(EXTRA_OWNER_BINDING)?.takeIf { it.isNotBlank() } ?: return false
    val currentOwner = GuestAdoptionBlocking.currentOwnerKey() ?: return false
    return boundOwner == currentOwner
}

/**
 * True for an internally marked intent that targets an existing note, regardless of whether its
 * owner binding can be validated yet. [MainActivity] uses this to defer a reminder/widget tap until
 * startup recovery has established the live owner.
 */
fun isInternalEditorNoteIntent(intent: Any?): Boolean {
    val i = intent as? Intent ?: return false
    if (!InternalNavigationToken.matches(i)) return false
    return extractRawEditorNoteId(i) != null
}

actual fun intentRequestsNewNote(intent: Any?): Boolean {
    val i = intent as? Intent ?: return false
    if (i.action == Intent.ACTION_SEND) {
        if (i.type == "text/plain") return true
        if (i.type?.startsWith("image/") == true) return true
    }
    if (!InternalNavigationToken.matches(i)) return false
    return i.getBooleanExtra("createNote", false)
}

sealed interface ExternalShare {
    data class Text(
        val subject: String?,
        val content: String?,
    ) : ExternalShare

    data class Image(
        val uri: android.net.Uri,
        val mimeType: String?,
        val subject: String?,
        val content: String?,
    ) : ExternalShare
}

fun extractStreamUri(intent: Intent): android.net.Uri? {
    val fromExtra = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
        // The typed getter is the modern path, but it yields null when the sending app stored the
        // stream through the untyped putExtra(String, Parcelable) overload — which third-party share
        // sheets still do. Falling back costs nothing and is what lets those shares import at all;
        // without it the intent matched no share branch and was treated as a plain "new note".
        intent.getParcelableExtra(Intent.EXTRA_STREAM, android.net.Uri::class.java)
            ?: untypedStreamExtra(intent)
    } else {
        untypedStreamExtra(intent)
    }
    if (fromExtra != null) return fromExtra
    val clipData = intent.clipData
    if (clipData != null && clipData.itemCount > 0) {
        return clipData.getItemAt(0)?.uri
    }
    return null
}

@Suppress("DEPRECATION")
private fun untypedStreamExtra(intent: Intent): android.net.Uri? =
    intent.getParcelableExtra(Intent.EXTRA_STREAM) as? android.net.Uri

fun extractExternalShare(intent: Intent?): ExternalShare? {
    val i = intent ?: return null
    if (i.action != Intent.ACTION_SEND) return null
    val type = i.type ?: return null
    if (type == "text/plain") {
        val shared = extractSharedText(i) ?: return null
        return ExternalShare.Text(subject = shared.first, content = shared.second)
    }
    if (type.startsWith("image/")) {
        val uri = extractStreamUri(i) ?: return null
        if (uri.scheme != "content") return null
        val subject = (i.getStringExtra(Intent.EXTRA_SUBJECT)
            ?: i.getCharSequenceExtra(Intent.EXTRA_TITLE)?.toString())
            ?.take(NoteBackupImporter.MAX_FIELD_CHARS)
            ?.takeIf { it.isNotBlank() }
        val text = (i.getStringExtra(Intent.EXTRA_TEXT)
            ?: i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
            ?.take(NoteBackupImporter.MAX_CONTENT_CHARS)
            ?.takeIf { it.isNotBlank() }
        return ExternalShare.Image(
            uri = uri,
            mimeType = type,
            subject = subject,
            content = text,
        )
    }
    return null
}

/**
 * Text arriving from another app through the share sheet, clamped to the limits the cloud schema
 * enforces (`notes_title_len`, `notes_content_len`).
 *
 * The sender chooses these strings, and nothing downstream trimmed them: a shared article longer
 * than [NoteBackupImporter.MAX_CONTENT_CHARS] produced a note that saved locally and was then
 * rejected by `apply_note_change` on every sync attempt, permanently and with no way for the user
 * to tell which note was stuck. Backup files — the other untrusted note source — are already held
 * to exactly these caps, so external share text is treated the same way.
 */
actual fun extractSharedText(intent: Any?): Pair<String?, String?>? {
    val i = intent as? Intent ?: return null
    if (i.action != Intent.ACTION_SEND || i.type != "text/plain") return null
    val subject = (i.getStringExtra(Intent.EXTRA_SUBJECT)
        ?: i.getCharSequenceExtra(Intent.EXTRA_TITLE)?.toString())
        ?.take(NoteBackupImporter.MAX_FIELD_CHARS)
    val text = (i.getStringExtra(Intent.EXTRA_TEXT)
        ?: i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
        ?.take(NoteBackupImporter.MAX_CONTENT_CHARS)
    if (subject.isNullOrBlank() && text.isNullOrBlank()) return null
    return Pair(subject?.takeIf { it.isNotBlank() }, text?.takeIf { it.isNotBlank() })
}

fun Intent.markInternalNavigation(): Intent =
    putExtra(EXTRA_INTERNAL_NAV_TOKEN, InternalNavigationToken.current())

/**
 * Explicit MainActivity launch from a non-Activity context (Glance widget, reminder trampoline).
 *
 * Without [Intent.FLAG_ACTIVITY_NEW_TASK] a Glance [actionStartActivity] can no-op on the
 * launcher. A per-note `notelikeus://editor/{id}` data URI keeps PendingIntents distinct and
 * lets [extractEditorNoteId] still work if extras are dropped.
 *
 * [ownerBinding] is the owner key the caller's note id belongs to. When omitted and owner binding
 * is active, the current settled owner is captured. A create-note intent creates a note in the
 * current library and needs no owner binding.
 */
fun widgetMainActivityIntent(
    context: Context,
    noteId: Long? = null,
    createNote: Boolean = false,
    ownerBinding: String? = null,
): Intent {
    // Build the explicit intent without `apply`: CodeQL's implicit-PendingIntent query does not
    // follow the receiver through a Kotlin `apply` lambda, so it treated this explicit intent as
    // implicit and reported the notification PendingIntent as a high-severity finding.
    val intent = Intent()
    intent.setClassName(context, "com.aus.notelikeus.MainActivity")
    intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    when {
        noteId != null -> {
            intent.data = android.net.Uri.parse("notelikeus://editor/$noteId")
            intent.putExtra("noteId", noteId)
            val binding = ownerBinding ?: if (GuestAdoptionBlocking.ownerBindingActive()) {
                GuestAdoptionBlocking.currentOwnerKey()
            } else {
                null
            }
            if (binding != null) intent.putExtra(EXTRA_OWNER_BINDING, binding)
        }
        createNote -> {
            intent.data = android.net.Uri.parse("notelikeus://editor/new")
            intent.putExtra("createNote", true)
        }
    }
    intent.markInternalNavigation()
    return intent
}
