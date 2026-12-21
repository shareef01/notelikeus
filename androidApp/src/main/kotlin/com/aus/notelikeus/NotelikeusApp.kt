package com.aus.notelikeus

import android.app.Application
import android.util.Log
import androidx.work.Configuration
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.appfunctions.service.AppFunctionConfiguration
import androidx.work.WorkManager
import com.aus.notelikeus.appfunctions.NoteAppFunctions
import com.aus.notelikeus.data.local.DatabaseKeyManager
import com.aus.notelikeus.data.local.DatabaseKeyProblem
import com.aus.notelikeus.data.local.DatabaseLockedException
import com.aus.notelikeus.data.local.NotelikeusDatabase
import com.aus.notelikeus.data.local.databaseLock
import com.aus.notelikeus.data.local.warmUp
import com.aus.notelikeus.data.remote.CloudSessionManager
import com.aus.notelikeus.data.remote.NotificationChannels
import com.aus.notelikeus.data.remote.ReconciliationSyncWorker
import com.aus.notelikeus.data.ReminderAlarmReconciler
import com.aus.notelikeus.data.sync.DatasetEpochAuthority
import com.aus.notelikeus.data.guest.GuestAdoptionController
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.ui.navigation.InternalNavigationToken
import com.aus.notelikeus.di.initKoin
import com.aus.notelikeus.util.formatFailureDiagnostic
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.koin.android.ext.koin.androidContext
import org.koin.core.context.GlobalContext
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Flips once the encrypted database has finished opening on the background startup thread.
 * [MainActivity] holds the first composition back on this, so nothing that resolves through
 * Koin to a DAO can pull the database open onto the main thread.
 *
 * A [MutableStateFlow] rather than `mutableStateOf`, and the distinction is a crash rather than a
 * style preference. This is a process-lived `object`, so it initialises on whichever thread first
 * touches it — and the first toucher on a cold start is [markReady], running on the background
 * startup dispatcher. A snapshot state created on that thread, after composition has already taken
 * its snapshot, is read back with:
 *
 * ```
 * IllegalStateException: Reading a state that was created after the snapshot was taken
 *     or in a snapshot that has not yet been applied
 * ```
 *
 * Observed on first launch after install, where the database open is slowest and the two are most
 * likely to interleave. A flow has no snapshot identity, so the failure mode is not merely
 * unlikely here — it cannot occur. The Compose-side state is created by `collectAsState` inside
 * composition, on the main thread, which is where snapshot state is meant to be created.
 *
 * See docs/FINDINGS.md F9.
 */
object AppStartup {
    private val _isReady = MutableStateFlow(false)
    val isReady: StateFlow<Boolean> = _isReady.asStateFlow()

    fun markReady() {
        _isReady.value = true
    }

    private val _databaseProblem = MutableStateFlow<DatabaseKeyProblem?>(null)

    /** Set while the database is locked. [isReady] stays false for as long as it is. */
    val databaseProblem: StateFlow<DatabaseKeyProblem?> = _databaseProblem.asStateFlow()

    fun markDatabaseProblem(problem: DatabaseKeyProblem?) {
        _databaseProblem.value = problem
    }
}

class NotelikeusApp : Application(), Configuration.Provider, AppFunctionConfiguration.Provider {

    // Process-lived by design, matching CloudNoteSyncCoordinator's scope: it does one job at
    // startup and outlives any screen.
    private val startupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override val workManagerConfiguration: Configuration
        get() = Configuration.Builder()
            .build()

    /**
     * Tells the AppFunctions runtime how to construct [NoteAppFunctions].
     *
     * Without this the whole feature was inert: the KSP-generated bindings had no way to
     * instantiate the enclosing class, so the two dependencies, the compiler and
     * NoteAppFunctions itself were all along for the ride with nothing invoking them.
     */
    override val appFunctionConfiguration: AppFunctionConfiguration
        get() = AppFunctionConfiguration.Builder()
            .addEnclosingClassFactory(NoteAppFunctions::class.java) { NoteAppFunctions() }
            .build()

    override fun onCreate() {
        super.onCreate()

        // Loaded before Koin, so nothing can reach the database before the native library exists.
        // Room opens the encrypted database through SQLCipher's JNI; without it there is no usable
        // database at all, and PlaintextDatabaseMigrator will later fail with UnsatisfiedLinkError
        // — an Error, not an Exception, so that class's own `catch (_: Exception)` guards do not
        // contain it. Swallowing this silently does not prevent that crash, it only removes the
        // one log line that would explain it.
        try {
            System.loadLibrary("sqlcipher")
        } catch (error: UnsatisfiedLinkError) {
            Log.e(
                "NotelikeusApp",
                "SQLCipher native library failed to load; the encrypted database cannot be opened " +
                    "(${formatFailureDiagnostic(error)})"
            )
        }

        initKoin {
            androidContext(this@NotelikeusApp)
        }
        // Any receiver/widget process runs Application.onCreate first; fail closed on the adoption
        // gate until the coordinator installs its check and startup recovery settles the owner.
        GuestAdoptionBlocking.requireInstall()

        // Creating the database singleton runs the key-manager decrypt (Keystore + file IO)
        // and, on the first launch after the encryption rollout, a full sqlcipher_export
        // re-encryption. Room defers the actual open and its migrations to first use, which
        // used to be the first composition — koinViewModel() -> repository -> DAO — on the
        // main thread. Resolving it and checking out the writer connection here moves all of
        // that to the background; MainActivity gates the UI on AppStartup until it finishes.
        // Finish any interrupted account transition before letting the activity read local notes.
        openDatabase()

        InternalNavigationToken.init(this)
    }

    /**
     * Opens the database off the main thread, then lets the UI start. A locked database is
     * reported through [AppStartup.databaseProblem] instead, and this can simply be run again.
     *
     * @param startOver only from the user's confirmation on the locked screen: the database is
     *   moved aside first.
     */
    fun openDatabase(startOver: Boolean = false) {
        AppStartup.markDatabaseProblem(null)
        startupScope.launch {
            val koin = GlobalContext.get()
            try {
                if (startOver) koin.get<DatabaseKeyManager>().startOverKeepingOldFiles()
                koin.get<NotelikeusDatabase>().warmUp()
            } catch (error: Exception) {
                val locked = error.databaseLock() ?: if (startOver) {
                    Log.e("NotelikeusApp", "Could not start over (${formatFailureDiagnostic(error)})")
                    DatabaseLockedException(DatabaseKeyProblem.TEMPORARY, error)
                } else {
                    throw error
                }
                AppStartup.markDatabaseProblem(locked.problem)
                return@launch
            }
            koin.get<DatasetEpochAuthority>().awaitAuthority()
            // Guest-adoption and legacy-isolation recovery must finish before any note is read:
            // it settles pending park/restore intents, restores or parks guest rows, restores a
            // returning account's sealed work, and only then exposes the live library.
            try {
                koin.get<GuestAdoptionController>().recoverOnStartup(
                    currentUid = koin.get<CloudSessionManager>().getCurrentAccount().userId,
                )
            } catch (cancellation: CancellationException) {
                throw cancellation
            } catch (error: Exception) {
                // Fail closed: the coordinator keeps its gate shut, so no old account or guest
                // rows are shown, committed, uploaded or reminded about until recovery succeeds.
                Log.e("NotelikeusApp", "Guest library recovery failed closed (${formatFailureDiagnostic(error)})")
            }
            // A reminder syncs as a note field, but AlarmManager does not sync and forgets alarms
            // when the app is force-stopped. Re-arm future reminders from the stored notes at every
            // launch; a reminder whose time already passed while the app was stopped is not replayed
            // here (delivery-state semantics remain open, AND-R2/AND-R3). A failure here must not hold the
            // UI back or fail startup.
            runCatching { koin.get<ReminderAlarmReconciler>().scheduleActiveReminders() }
                .onFailure { error ->
                    if (error is CancellationException) throw error
                    Log.w("NotelikeusApp", "Could not restore reminder alarms (${formatFailureDiagnostic(error)})")
                }
            AppStartup.markReady()
            NotificationChannels.createReminderChannel(this@NotelikeusApp)
            scheduleReconciliationSync()
        }
    }

    private fun scheduleReconciliationSync() {
        val request = PeriodicWorkRequestBuilder<ReconciliationSyncWorker>(12, TimeUnit.HOURS)
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build()
            )
            .build()
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            ReconciliationSyncWorker.WORK_NAME,
            ExistingPeriodicWorkPolicy.KEEP,
            request
        )
    }
}
