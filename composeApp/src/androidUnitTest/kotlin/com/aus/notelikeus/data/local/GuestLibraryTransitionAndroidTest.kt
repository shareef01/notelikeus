package com.aus.notelikeus.data.local

import android.app.Application
import android.content.ContextWrapper
import android.content.SharedPreferences
import androidx.room.Room
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.remote.PendingCloudSyncStore
import com.aus.notelikeus.data.sync.DatasetEpoch
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.DatasetEpochStore
import com.aus.notelikeus.data.sync.DatasetPending
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class GuestLibraryTransitionAndroidTest {
    @Test
    fun `failed preference commit cannot be recovered from cached preferences`() = runTest(timeout = 30.seconds) {
        val context = RuntimeEnvironment.getApplication()
        var failCommit = false
        val wrapped = object : ContextWrapper(context) {
            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
                val delegate = super.getSharedPreferences(name, mode)
                return object : SharedPreferences by delegate {
                    override fun edit(): SharedPreferences.Editor {
                        val editor = delegate.edit()
                        return object : SharedPreferences.Editor by editor {
                            // Model the mutated preference map that can remain after a write error.
                            override fun commit(): Boolean = editor.commit() && !failCommit
                        }
                    }
                }
            }
        }
        val db = Room.inMemoryDatabaseBuilder<NotelikeusDatabase>(context)
            .openHelperFactory(FrameworkSQLiteOpenHelperFactory())
            .build()
        try {
            val store = PendingCloudSyncStore(wrapped)
            store.save(DatasetPending(epoch = DatasetEpoch("guest-before-error")))
            val epochs = DatasetEpochAuthority(store)
            val room = GuestLibraryStore(db)
            val coordinator = GuestLibraryTransitionCoordinator(room, epochs)
            val guest = coordinator.claimEmpty(LiveLibraryOwner.Guest)
            val label = LabelEntity(id = 3, name = "Private guest label")
            db.labelDao.insertLabel(label)
            failCommit = true
            assertFailsWith<IllegalStateException> { coordinator.transition(guest, LiveLibraryOwner.Account("account")) }
            failCommit = false
            assertTrue(PendingCloudSyncStore(context).load().isIsolating) // The cached map did change.
            assertFailsWith<IllegalStateException> { coordinator.recover() }
            assertNull(epochs.currentEpochOrNull())
            assertEquals(guest, room.state())
            assertEquals(listOf(label), db.labelDao.getAllLabelsOnce())
        } finally {
            db.close()
        }
    }

    @Test
    fun `SupportSQLite recovers a SharedPreferences-backed isolation`() = runTest(timeout = 30.seconds) {
        val context = RuntimeEnvironment.getApplication()
        val name = "guest-transition.db"
        fun open() = Room.databaseBuilder<NotelikeusDatabase>(context, name)
            .openHelperFactory(FrameworkSQLiteOpenHelperFactory())
            .build()
        val prefs = PendingCloudSyncStore(context)
        val guest = LiveLibraryState.Ready(LiveLibraryOwner.Guest, DatasetEpoch("guest"))
        val account = LiveLibraryState.Ready(LiveLibraryOwner.Account("account"), DatasetEpoch("account"))
        val label = LabelEntity(id = 3, name = "Private guest label")
        prefs.save(DatasetPending(epoch = guest.epoch))
        try {
            val first = open()
            try {
                val interruption = object : DatasetEpochStore by prefs {
                    override suspend fun save(pending: DatasetPending) {
                        prefs.save(pending)
                        check(!pending.isIsolating) { "injected after quarantine committed" }
                    }
                }
                val coordinator = GuestLibraryTransitionCoordinator(
                    GuestLibraryStore(first), DatasetEpochAuthority(interruption) { account.epoch },
                )
                coordinator.claimEmpty(guest.owner)
                first.labelDao.insertLabel(label)
                val error = assertFailsWith<IllegalStateException> { coordinator.transition(guest, account.owner) }
                assertEquals("injected after quarantine committed", error.message)
            } finally {
                first.close()
            }
            val reopened = open()
            try {
                val store = PendingCloudSyncStore(context)
                val coordinator = GuestLibraryTransitionCoordinator(GuestLibraryStore(reopened), DatasetEpochAuthority(store))
                assertEquals(account, coordinator.recover())
                assertEquals(DatasetPending(epoch = account.epoch), store.load())
                assertTrue(reopened.labelDao.getAllLabelsOnce().isEmpty())
                val restored = coordinator.transition(account, guest.owner)
                assertEquals(guest.owner, restored.owner)
                assertEquals(listOf(label), reopened.labelDao.getAllLabelsOnce())
            } finally {
                reopened.close()
            }
        } finally {
            context.deleteDatabase(name)
        }
    }
}
