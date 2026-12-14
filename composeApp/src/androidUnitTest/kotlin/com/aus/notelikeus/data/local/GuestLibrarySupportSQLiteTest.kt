package com.aus.notelikeus.data.local

import android.app.Application
import androidx.room.Room
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import com.aus.notelikeus.data.local.entity.LabelEntity
import com.aus.notelikeus.data.sync.DatasetAuthority
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.sync.InMemoryDatasetEpochStore
import com.aus.notelikeus.data.sync.LocalCommitGate
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.seconds

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class GuestLibrarySupportSQLiteTest {
    @Test
    fun `Room switches guest rows while the existing epoch authority remains quarantined`() = runTest(timeout = 30.seconds) {
        // Same Room SupportSQLite API as SQLCipher; Android framework SQLite runs inside Robolectric.
        val db = Room.inMemoryDatabaseBuilder<NotelikeusDatabase>(RuntimeEnvironment.getApplication())
            .openHelperFactory(FrameworkSQLiteOpenHelperFactory())
            .build()
        try {
            val store = GuestLibraryStore(db)
            val epoch = DatasetEpochAuthority(InMemoryDatasetEpochStore())
            val guest = LiveLibraryState.Ready(LiveLibraryOwner.Guest, assertIs<DatasetAuthority.Stable>(epoch.awaitAuthority()).epoch)
            assertTrue(store.claimEmptyLibrary(guest))
            val label = LabelEntity(id = 3, name = "Guest")
            db.labelDao.insertLabel(label)

            val account = LiveLibraryState.Ready(LiveLibraryOwner.Account("account"), epoch.beginIsolation())
            val toAccount = assertIs<DatasetAuthority.Isolating>(epoch.authorityOrNull())
            LocalCommitGate.isolate {
                assertTrue(store.parkGuest(account, toAccount))
                assertEquals(LiveLibraryState.RowsSwitched(guest, account), store.state())
                assertTrue(db.labelDao.getAllLabelsOnce().isEmpty())
                assertTrue(store.finish(account))
                assertNull(epoch.currentEpochOrNull())
                assertEquals(account.epoch, epoch.completeIsolation())
            }

            val guestAgain = guest.copy(epoch = epoch.beginIsolation())
            val toGuest = assertIs<DatasetAuthority.Isolating>(epoch.authorityOrNull())
            LocalCommitGate.isolate {
                assertTrue(store.restoreGuest(account, toGuest))
                assertEquals(LiveLibraryState.RowsSwitched(account, guestAgain), store.state())
                assertTrue(store.finish(guestAgain))
                assertNull(epoch.currentEpochOrNull())
                assertEquals(guestAgain.epoch, epoch.completeIsolation())
            }
            assertEquals(guestAgain, store.state())
            assertEquals(listOf(label), db.labelDao.getAllLabelsOnce())
        } finally {
            db.close()
        }
    }
}
