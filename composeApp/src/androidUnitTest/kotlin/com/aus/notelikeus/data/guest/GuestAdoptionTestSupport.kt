package com.aus.notelikeus.data.guest

import android.app.Application
import androidx.room.Room
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import com.aus.notelikeus.data.attachments.AttachmentLocalStorage
import com.aus.notelikeus.data.attachments.AttachmentStagingStore
import com.aus.notelikeus.data.attachments.GUEST_STAGING_OWNER
import com.aus.notelikeus.data.attachments.StagedAttachment
import com.aus.notelikeus.data.attachments.encodeAttachments
import com.aus.notelikeus.data.local.NotelikeusDatabase
import com.aus.notelikeus.data.local.entity.ChecklistItemEntity
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.local.entity.NoteEntity
import com.aus.notelikeus.data.local.entity.NoteLabelCrossRef
import com.aus.notelikeus.data.repository.NoteRepositoryImpl
import com.aus.notelikeus.data.sync.FakeNoteSyncStateStore
import com.aus.notelikeus.data.sync.InMemorySealedAccountStore
import com.aus.notelikeus.data.sync.LocalCommitGate
import com.aus.notelikeus.data.sync.RecordingSyncCoordinator
import com.aus.notelikeus.data.sync.SignedOutAccountVault
import com.aus.notelikeus.domain.model.Attachment
import com.aus.notelikeus.domain.model.AttachmentPlacement
import com.aus.notelikeus.domain.model.Note
import com.aus.notelikeus.domain.platform.PlatformWidgetManager
import com.aus.notelikeus.domain.platform.ReminderManager
import com.aus.notelikeus.domain.platform.ScheduleOutcome
import com.aus.notelikeus.domain.repository.LocalCommitToken
import com.aus.notelikeus.domain.repository.UnsyncedWork
import com.aus.notelikeus.util.DateUtils
import kotlinx.coroutines.Dispatchers
import kotlin.random.Random

internal class TestGuestAdoptionStore : GuestAdoptionStore {
    var state: GuestAdoptionState = GuestAdoptionState()
    val decisions = mutableMapOf<String, String>()
    var failStateSave: ((GuestAdoptionState) -> Boolean)? = null
    var failStateLoad = false
    var failDecisionWrite = false
    var stateSaveCount = 0

    override suspend fun loadState(): GuestAdoptionState {
        if (failStateLoad) error("state load failed")
        return state
    }

    override suspend fun saveState(state: GuestAdoptionState) {
        stateSaveCount++
        if (failStateSave?.invoke(state) == true) error("state save failed")
        this.state = state
    }

    override suspend fun decidedFingerprint(accountUid: String): String? = decisions[accountUid]

    override suspend fun recordDecision(accountUid: String, fingerprint: String) {
        if (failDecisionWrite) error("decision write failed")
        decisions[accountUid] = fingerprint
    }

    override suspend fun clearDecision(accountUid: String) {
        decisions.remove(accountUid)
    }
}

internal class TestStagingStore : AttachmentStagingStore {
    data class Entry(val bytes: ByteArray, val meta: StagedAttachment)

    private val entries = mutableMapOf<Pair<String, String>, Entry>()
    var failStage = false
    var failBind = false
    var failRelease = false
    var failRead = false

    val staged = mutableListOf<Pair<String, String>>()
    val bound = mutableListOf<Triple<String, String, Long>>()
    val released = mutableListOf<Pair<String, String>>()

    fun putRaw(attachmentId: String, ownerId: String, noteId: Long?, bytes: ByteArray, mime: String = "image/jpeg") {
        entries[ownerId to attachmentId] = Entry(
            bytes,
            StagedAttachment(attachmentId, ownerId, noteId, mime, bytes.size.toLong(), 1_000L),
        )
    }

    fun contains(attachmentId: String, ownerId: String): Boolean = entries.containsKey(ownerId to attachmentId)

    fun metadataOf(attachmentId: String, ownerId: String): StagedAttachment? = entries[ownerId to attachmentId]?.meta

    override suspend fun stage(
        attachmentId: String,
        ownerId: String,
        noteId: Long?,
        bytes: ByteArray,
        mimeType: String,
    ): StagedAttachment? {
        if (failStage) return null
        val meta = StagedAttachment(attachmentId, ownerId, noteId, mimeType, bytes.size.toLong(), 2_000L)
        entries[ownerId to attachmentId] = Entry(bytes.copyOf(), meta)
        staged += ownerId to attachmentId
        return meta
    }

    override suspend fun readBytes(attachmentId: String, ownerId: String): ByteArray? {
        if (failRead) return null
        return entries[ownerId to attachmentId]?.bytes?.copyOf()
    }

    override suspend fun metadata(attachmentId: String, ownerId: String): StagedAttachment? =
        entries[ownerId to attachmentId]?.meta

    override suspend fun isStaged(attachmentId: String, ownerId: String): Boolean? =
        entries.containsKey(ownerId to attachmentId)

    override suspend fun bindNote(attachmentId: String, ownerId: String, noteId: Long) {
        if (failBind) error("bind failed")
        val existing = entries[ownerId to attachmentId] ?: return
        entries[ownerId to attachmentId] = existing.copy(meta = existing.meta.copy(noteId = noteId))
        bound += Triple(attachmentId, ownerId, noteId)
    }

    override suspend fun release(attachmentId: String, ownerId: String) {
        if (failRelease) error("release failed")
        entries.remove(ownerId to attachmentId)
        released += ownerId to attachmentId
    }

    override suspend fun list(ownerId: String): List<StagedAttachment> =
        entries.filterKeys { it.first == ownerId }.values.map { it.meta }

    fun clearCache() = Unit
}

internal class TestLocalStorage : AttachmentLocalStorage {
    private val files = mutableMapOf<String, ByteArray>()
    private var counter = 0

    fun put(path: String, bytes: ByteArray) {
        files[path] = bytes.copyOf()
    }

    override fun persistImageBytes(bytes: ByteArray, extension: String): String? {
        val path = "file:/test/image-${counter++}.$extension"
        files[path] = bytes.copyOf()
        return path
    }

    override fun readBytes(storagePath: String): ByteArray? = files[storagePath]?.copyOf()

    override fun exists(storagePath: String): Boolean? = files.containsKey(storagePath)

    override fun deleteIfLocal(storagePath: String) {
        files.remove(storagePath)
    }
}

internal class RecordingReminderManager : ReminderManager {
    val scheduled = mutableListOf<Pair<Long, Long>>()
    /** Owner key that was live when each reminder was armed; pins owner-binding at arm time. */
    val scheduledOwnerKeys = mutableListOf<Pair<String?, Long>>()
    val cancelled = mutableListOf<Long>()
    val cancelledNotifications = mutableListOf<Long>()
    val cancelAttempts = mutableListOf<Long>()
    val cancelledByOwner = mutableListOf<Pair<String?, Long>>()
    val cancelledNotificationsByOwner = mutableListOf<Pair<String?, Long>>()
    var failCancels = false
    var failNotificationCancels = false

    override fun scheduleReminder(noteId: Long, timestamp: Long) {
        scheduled += noteId to timestamp
        scheduledOwnerKeys += GuestAdoptionBlocking.currentOwnerKey() to noteId
    }

    override fun cancelReminder(noteId: Long) {
        cancelReminder(null, noteId)
    }

    override fun cancelReminder(ownerKey: String?, noteId: Long) {
        cancelAttempts += noteId
        cancelledByOwner += ownerKey to noteId
        if (failCancels) error("cancel failed for note $noteId")
        cancelled += noteId
    }

    override fun cancelReminderNotification(noteId: Long) {
        cancelReminderNotification(null, noteId)
    }

    override fun cancelReminderNotification(ownerKey: String?, noteId: Long) {
        cancelledNotificationsByOwner += ownerKey to noteId
        if (failNotificationCancels) error("notification cancel failed for note $noteId")
        cancelledNotifications += noteId
    }
}

internal class RecordingWidgetManager : PlatformWidgetManager {
    var refreshes = 0
    override suspend fun refreshWidgets() {
        refreshes++
    }
}

internal class FailableSyncCoordinator(
    /**
     * Mirrors `CloudNoteSyncCoordinator.scheduleForOrigin`: production refuses account work while
     * the adoption gate is closed (transition in flight, resolve not finished, offer pending), so
     * lanes that ask "was this upload actually queued?" exercise that refusal rather than a fake
     * that always accepts.
     */
    private val gateProvider: () -> AccountSyncGate? = { null },
    private val sessionUidProvider: () -> String? = { null },
) : RecordingSyncCoordinator() {
    var failBegin = false
    var failComplete = false

    override suspend fun beginDatasetIsolation() {
        if (failBegin) {
            failBegin = false
            error("durable marker write failed")
        }
        super.beginDatasetIsolation()
    }

    override suspend fun completeDatasetIsolation() {
        if (failComplete) {
            failComplete = false
            error("epoch completion failed")
        }
        super.completeDatasetIsolation()
    }

    override suspend fun scheduleUploadFromAction(
        noteId: Long,
        origin: LocalCommitToken,
    ): ScheduleOutcome {
        val gate = gateProvider()
        if (gate != null && !gate.syncAllowed(sessionUidProvider())) {
            return ScheduleOutcome.RefusedStaleOrigin
        }
        return super.scheduleUploadFromAction(noteId, origin)
    }
}

internal class GuestAdoptionHarness(
    application: Application,
    initialUid: String? = null,
    private val unsyncedWork: () -> UnsyncedWork = { UnsyncedWork(edits = 1) },
) : AutoCloseable {
    val db: NotelikeusDatabase = Room.inMemoryDatabaseBuilder<NotelikeusDatabase>(application)
        .openHelperFactory(FrameworkSQLiteOpenHelperFactory())
        .allowMainThreadQueries()
        .build()
    val store = TestGuestAdoptionStore()
    val syncState = FakeNoteSyncStateStore()
    var uid: String? = initialUid
    val syncCoordinator = FailableSyncCoordinator(
        gateProvider = { coordinator },
        sessionUidProvider = { uid },
    )
    val sealedStore = InMemorySealedAccountStore()
    val reminder = RecordingReminderManager()
    val widget = RecordingWidgetManager()
    val staging = TestStagingStore()
    val localStorage = TestLocalStorage()
    val scheduledImports = mutableListOf<Pair<List<Long>, LocalCommitToken>>()
    var importScheduler: (suspend (List<Long>, LocalCommitToken) -> Unit)? = null

    val repository = NoteRepositoryImpl(
        database = db,
        noteDao = db.noteDao,
        labelDao = db.labelDao,
        reminderManager = reminder,
        widgetManager = widget,
        syncCoordinator = syncCoordinator,
        ioDispatcher = Dispatchers.Unconfined,
    )
    val vault = SignedOutAccountVault(
        noteRepository = repository,
        syncStateStore = syncState,
        store = sealedStore,
        unsyncedWork = unsyncedWork,
    )

    lateinit var coordinator: GuestAdoptionCoordinator

    init {
        LocalCommitGate.installDatasetAuthorityQuarantine { GuestAdoptionBlocking.isBlocking() }
        coordinator = buildCoordinator()
    }

    fun buildCoordinator(): GuestAdoptionCoordinator = GuestAdoptionCoordinator(
        rows = GuestAdoptionRows(
            db = db,
            noteDao = db.noteDao,
            labelDao = db.labelDao,
            guestDao = db.guestLibraryDao,
            now = { NOW },
            random = Random(7),
        ),
        store = store,
        syncStateStore = syncState,
        syncCoordinatorProvider = { syncCoordinator },
        vault = vault,
        staging = staging,
        localStorage = localStorage,
        reminderManager = reminder,
        widgetManager = widget,
        sessionUidProvider = { uid },
        clearInMemoryState = { staging.clearCache() },
        clearStagingCache = { staging.clearCache() },
        scheduleImportedNotes = { ids, token ->
            importScheduler?.invoke(ids, token) ?: run {
                scheduledImports.add(ids to token)
                // Mirror production's NoteRepositoryImpl.finalizeImportedNotes: queue each note
                // through the coordinator's fenced schedule path, which the gate can refuse.
                ids.forEach { id -> syncCoordinator.scheduleUploadFromAction(id, token) }
            }
        },
        now = { NOW },
    ).also { coordinator = it }

    @Suppress("LongParameterList") // test fixture mirrors every persisted note field explicitly
    suspend fun seedLiveNote(
        id: Long,
        title: String,
        content: String = "body-$title",
        timestamp: Long = 1_000L + id,
        color: Int = 2,
        isPinned: Boolean = false,
        isArchived: Boolean = false,
        isTrashed: Boolean = false,
        position: Int = 0,
        reminderTimestamp: Long? = null,
        attachments: List<Attachment> = emptyList(),
        labelNames: List<String> = emptyList(),
        checklist: List<Triple<String, Boolean, Int>> = emptyList(),
        serverUpdatedAt: Long? = null,
    ): NoteEntity {
        val entity = NoteEntity(
            id = id,
            title = title,
            content = content,
            timestamp = timestamp,
            color = color,
            isPinned = isPinned,
            isArchived = isArchived,
            isTrashed = isTrashed,
            position = position,
            reminderTimestamp = reminderTimestamp,
            serverUpdatedAt = serverUpdatedAt,
            attachmentsJson = encodeAttachments(attachments),
        )
        db.noteDao.insertNote(entity)
        for ((name, checked, pos) in checklist) {
            db.noteDao.insertChecklistItem(
                ChecklistItemEntity(noteId = id, text = name, isChecked = checked, position = pos),
            )
        }
        for (name in labelNames) {
            val existing = db.labelDao.getAllLabelsOnce().firstOrNull { it.name == name }
            val labelId = existing?.id ?: db.labelDao.insertLabel(LabelEntity(name = name))
            db.noteDao.insertNoteLabelCrossRef(NoteLabelCrossRef(noteId = id, labelId = labelId))
        }
        return entity
    }

    suspend fun seedGuestNoteWithPicture(
        id: Long,
        title: String,
        attachmentId: String,
        bytes: ByteArray = byteArrayOf(1, 2, 3, 4),
        extra: (Attachment) -> Attachment = { it },
    ): Attachment {
        staging.putRaw(attachmentId, GUEST_STAGING_OWNER, id, bytes)
        val attachment = extra(
            Attachment(
                id = attachmentId,
                noteId = id,
                storagePath = "pending:$attachmentId",
                mimeType = "image/png",
                sizeBytes = bytes.size.toLong(),
                placement = AttachmentPlacement(bodySha256 = "sha-$id", offset = 3, ordinal = 1),
            ),
        )
        seedLiveNote(
            id = id,
            title = title,
            timestamp = 2_000L + id,
            color = 5,
            isPinned = true,
            position = id.toInt(),
            attachments = listOf(attachment),
        )
        return attachment
    }

    override fun close() {
        GuestAdoptionBlocking.install(null)
        LocalCommitGate.installDatasetAuthorityQuarantine(null)
        db.close()
    }

    companion object {
        const val NOW = 10_000_000L
    }
}
