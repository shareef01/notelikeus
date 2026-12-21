package com.aus.notelikeus

import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import com.aus.notelikeus.data.backup.BackupExportResult
import com.aus.notelikeus.ui.main.BackupTransferEvent
import com.aus.notelikeus.ui.main.MainViewModel
import com.aus.notelikeus.util.formatFailureDiagnostic
import android.util.Log
import kotlinx.coroutines.Dispatchers
import okio.Path.Companion.toOkioPath
import java.io.File
import androidx.activity.enableEdgeToEdge
import androidx.fragment.app.FragmentActivity
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.windowsizeclass.ExperimentalMaterial3WindowSizeClassApi
import androidx.compose.material3.windowsizeclass.calculateWindowSizeClass
import androidx.compose.runtime.*
import androidx.compose.ui.res.stringResource
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import com.aus.notelikeus.data.local.DatabaseRecoveryNotice
import com.aus.notelikeus.data.guest.GuestAdoptionBlocking
import com.aus.notelikeus.domain.repository.SettingsRepository
import com.aus.notelikeus.domain.model.ThemeBase
import com.aus.notelikeus.domain.model.ThemePreference
import com.aus.notelikeus.ui.navigation.extractEditorNoteId
import com.aus.notelikeus.ui.navigation.isInternalEditorNoteIntent
import com.aus.notelikeus.ui.navigation.extractSharedText
import com.aus.notelikeus.ui.navigation.intentRequestsNewNote
import com.aus.notelikeus.ui.navigation.ExternalImageIngestor
import com.aus.notelikeus.ui.navigation.ExternalShare
import com.aus.notelikeus.ui.navigation.IngestionResult
import com.aus.notelikeus.ui.navigation.SharedImagePayload
import com.aus.notelikeus.ui.navigation.extractExternalShare
import com.aus.notelikeus.data.attachments.GUEST_STAGING_OWNER
import com.aus.notelikeus.data.remote.CloudSessionManager
import android.widget.Toast
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import org.koin.android.ext.android.inject
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf

class MainActivity : FragmentActivity() {

    private val settingsRepository: SettingsRepository by inject()
    private val sessionManager: CloudSessionManager by inject()
    private val imageIngestor: ExternalImageIngestor by inject()
    private var pendingNoteId by mutableStateOf<Long?>(null)
    private var pendingCreateNote by mutableStateOf(false)
    private var pendingSharedTitle by mutableStateOf<String?>(null)
    private var pendingSharedContent by mutableStateOf<String?>(null)
    private var pendingSharedImage by mutableStateOf<SharedImagePayload?>(null)
    private var isIntentConsumed = false
    private var deferredInternalNoteIntent: Intent? = null
    // mutableLongStateOf, not mutableStateOf: this is a counter bumped on every deep link and
    // every widget tap, and the generic version boxes a java.lang.Long on each one.
    private var navigationRequest by mutableLongStateOf(0L)
    private var showDatabaseRecoveryNotice by mutableStateOf(false)

    private val sharedImageViewModel by lazy {
        androidx.lifecycle.ViewModelProvider(this)[SharedImageViewModel::class.java]
    }

    @OptIn(ExperimentalMaterial3WindowSizeClassApi::class)
    override fun onCreate(savedInstanceState: Bundle?) {
        val splashScreen = installSplashScreen()
        splashScreen.setKeepOnScreenCondition {
            !AppStartup.isReady.value && AppStartup.databaseProblem.value == null
        }
        super.onCreate(savedInstanceState)
        isIntentConsumed = savedInstanceState?.getBoolean(KEY_INTENT_CONSUMED, false) ?: false
        if (!isIntentConsumed) {
            handleIntent(intent)
        }
        enableEdgeToEdge()
        applySecureFlagWhileAppLockEnabled()
        
        setContent {
            val windowSizeClass = calculateWindowSizeClass(this)
            val scope = rememberCoroutineScope()

            // Nothing below may run before AppStartup: the first koinViewModel() call resolves
            // the DAO, which opens the encrypted database. Until the background open finishes,
            // composing nothing keeps the window on the system splash screen instead of
            // blocking Main on the key-manager decrypt or a first-run re-encryption.
            // Collected rather than read directly: AppStartup publishes through a flow so its
            // value can be written from the background startup thread without creating snapshot
            // state there. collectAsState creates that state here, in composition, on the main
            // thread.
            val isStartupReady by AppStartup.isReady.collectAsState()
            val databaseProblem by AppStartup.databaseProblem.collectAsState()
            databaseProblem?.let { problem ->
                val app = application as NotelikeusApp
                DatabaseLockedScreen(
                    problem = problem,
                    onRetry = { app.openDatabase() },
                    onStartOver = { app.openDatabase(startOver = true) },
                )
            }
            if (isStartupReady) {
                val theme by settingsRepository.themePreference.collectAsState(ThemePreference())
                val systemDark = isSystemInDarkTheme()
                val lightBackground = when (theme.base) {
                    ThemeBase.SYSTEM -> !systemDark
                    ThemeBase.LIGHT -> true
                    ThemeBase.DARK -> false
                }
                SideEffect {
                    WindowCompat.getInsetsController(window, window.decorView).apply {
                        isAppearanceLightStatusBars = lightBackground
                        isAppearanceLightNavigationBars = lightBackground
                    }
                }

                // The quarantine that records this notice runs during the database open, so it
                // can only be read once that has finished — not in onCreate.
                LaunchedEffect(Unit) {
                    showDatabaseRecoveryNotice =
                        DatabaseRecoveryNotice.pending(this@MainActivity) != null
                }

                // A reminder/widget tap that arrived before startup recovery established the live
                // owner was held back instead of being validated against an unknown owner. Validate
                // it now so a stale or unbound alert cannot open another owner's same-id note while
                // the current owner's reminder still opens.
                LaunchedEffect(isStartupReady) {
                    val deferred = deferredInternalNoteIntent
                    if (isStartupReady && deferred != null) {
                        deferredInternalNoteIntent = null
                        handleIntent(deferred)
                    }
                }

                // Backup transfer goes through the Storage Access Framework: the app writes and
                // reads only the single document the user picked, and needs no storage
                // permission. Until this was wired, App()'s no-op defaults applied and both
                // rows in the profile sheet did nothing at all when tapped.
                var pendingExportJson by remember { mutableStateOf<String?>(null) }
                var backupViewModel by remember { mutableStateOf<MainViewModel?>(null) }

                val exportJsonLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.CreateDocument(BACKUP_JSON_MIME_TYPE),
                ) { uri ->
                    val json = pendingExportJson
                    val viewModel = backupViewModel
                    pendingExportJson = null
                    backupViewModel = null
                    if (uri == null || json == null) return@rememberLauncherForActivityResult
                    scope.launch(Dispatchers.IO) {
                        val written = BackupDocumentIo.write(contentResolver, uri, json)
                        viewModel?.reportBackupTransfer(
                            if (written) BackupTransferEvent.Exported
                            else BackupTransferEvent.ExportFailed,
                        )
                    }
                }

                val exportBundleLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.CreateDocument(BACKUP_BUNDLE_MIME_TYPE),
                ) { uri ->
                    val viewModel = backupViewModel
                    backupViewModel = null
                    if (uri == null || viewModel == null) return@rememberLauncherForActivityResult
                    // Streamed straight into the picked document, one image at a time: building the
                    // bundle in memory first ran out of heap on a large library (F-07).
                    scope.launch(Dispatchers.IO) {
                        val result = BackupDocumentIo.openSink(contentResolver, uri)
                            ?.let { sink -> viewModel.exportBackupBundle(sink) }
                            ?: Result.failure(IllegalStateException("no output stream for the picked document"))
                        result.fold(
                            onSuccess = { outcome ->
                                viewModel.reportBackupTransfer(
                                    BackupTransferEvent.BundleExported(outcome),
                                )
                            },
                            onFailure = { error ->
                                Log.w(TAG, "Writing the backup bundle failed (${formatFailureDiagnostic(error)})")
                                // A half-written bundle must not be left looking like a backup.
                                BackupDocumentIo.delete(contentResolver, uri)
                                viewModel.reportBackupTransfer(BackupTransferEvent.ExportFailed)
                            },
                        )
                    }
                }

                val importBackupLauncher = rememberLauncherForActivityResult(
                    ActivityResultContracts.OpenDocument(),
                ) { uri ->
                    val viewModel = backupViewModel
                    backupViewModel = null
                    if (uri == null || viewModel == null) return@rememberLauncherForActivityResult
                    scope.launch(Dispatchers.IO) {
                        // Never buffered whole (F-07): a bundle is copied to a cache file and
                        // imported one image at a time; a JSON backup is read only up to its limit.
                        val head = BackupDocumentIo.readHead(contentResolver, uri)
                        if (head == null) {
                            viewModel.reportBackupTransfer(BackupTransferEvent.ImportFailed)
                            return@launch
                        }
                        if (viewModel.looksLikeBackupBundle(uri.lastPathSegment, head)) {
                            val staged = File.createTempFile("import", ".nlkbak", cacheDir)
                            try {
                                if (BackupDocumentIo.copyToFile(contentResolver, uri, staged)) {
                                    viewModel.importBackupBundle(staged.toOkioPath())
                                } else {
                                    viewModel.reportBackupTransfer(BackupTransferEvent.ImportFailed)
                                }
                            } finally {
                                staged.delete()
                            }
                        } else {
                            val json = BackupDocumentIo.read(contentResolver, uri)
                            if (json == null) {
                                viewModel.reportBackupTransfer(BackupTransferEvent.ImportFailed)
                            } else {
                                viewModel.importBackup(json)
                            }
                        }
                    }
                }

                App(
                    windowSizeClass = windowSizeClass,
                    onExportBackup = { viewModel ->
                        // The destination comes first: the bundle is written straight into it.
                        backupViewModel = viewModel
                        exportBundleLauncher.launch(viewModel.bundleFileName())
                    },
                    onExportNotesOnly = { viewModel ->
                        scope.launch {
                            val result = viewModel.exportBackup()
                            if (result is BackupExportResult.Success) {
                                pendingExportJson = result.json
                                backupViewModel = viewModel
                                exportJsonLauncher.launch(BACKUP_JSON_FILE_NAME)
                            } else {
                                val detail = when (result) {
                                    is BackupExportResult.Error -> formatFailureDiagnostic(result.throwable)
                                    BackupExportResult.WriteFailed -> "WriteFailed"
                                    is BackupExportResult.Success -> "Success"
                                }
                                Log.w(TAG, "Building the JSON backup failed ($detail)")
                                viewModel.reportBackupTransfer(BackupTransferEvent.ExportFailed)
                            }
                        }
                    },
                    onImportBackup = { viewModel ->
                        backupViewModel = viewModel
                        importBackupLauncher.launch(BACKUP_IMPORT_MIME_TYPES)
                    },
                    onShowBiometricPrompt = { title, onSuccess, onError ->
                        showBiometricPrompt(title, onSuccess, onError)
                    },
                    pendingNoteId = pendingNoteId,
                    pendingCreateNote = pendingCreateNote,
                    pendingSharedTitle = pendingSharedTitle,
                    pendingSharedContent = pendingSharedContent,
                    onConsumeSharedContent = {
                        pendingSharedTitle = null
                        pendingSharedContent = null
                    },
                    pendingSharedImage = sharedImageViewModel.pendingSharedImage,
                    onConsumeSharedImage = {
                        sharedImageViewModel.pendingSharedImage = null
                    },
                    navigationRequest = navigationRequest
                )

                LaunchedEffect(sharedImageViewModel.pendingSharedImage) {
                    // The payload itself says a note is still owed: the editor clears it when it
                    // takes it. The consumed flag is set as soon as ingestion starts, so it cannot.
                    if (sharedImageViewModel.pendingSharedImage != null) {
                        isIntentConsumed = true
                        intent.putExtra(EXTRA_INTENT_CONSUMED, true)
                        pendingCreateNote = true
                        navigationRequest++
                    }
                }
                
                LaunchedEffect(sharedImageViewModel.ingestFailed) {
                    if (sharedImageViewModel.ingestFailed) {
                        isIntentConsumed = true
                        intent.putExtra(EXTRA_INTENT_CONSUMED, true)
                        Toast.makeText(
                            this@MainActivity,
                            R.string.error_shared_image_failed,
                            Toast.LENGTH_LONG,
                        ).show()
                        sharedImageViewModel.ingestFailed = false
                    }
                }

                // Shown once, over the app, when the database had to be moved aside during startup.
                // Without this the user sees an empty note list and no reason for it.
                if (showDatabaseRecoveryNotice) {
                    AlertDialog(
                        onDismissRequest = { dismissDatabaseRecoveryNotice() },
                        confirmButton = {
                            TextButton(onClick = { dismissDatabaseRecoveryNotice() }) {
                                Text(stringResource(R.string.db_recovery_dismiss))
                            }
                        },
                        title = { Text(stringResource(R.string.db_recovery_title)) },
                        text = { Text(stringResource(R.string.db_recovery_message)) }
                    )
                }
            }
        }
    }

    /**
     * Mirrors the App Lock setting onto FLAG_SECURE.
     *
     * App Lock gates the UI behind BiometricPrompt, but without this the note list is still
     * readable from the recents switcher and still screenshottable — the lock is bypassed by
     * pressing the recents key, which is not much of a lock for a notes app. FLAG_SECURE blanks
     * the recents thumbnail and blocks capture.
     *
     * Tied to the setting rather than set unconditionally: it also blocks screen recording and
     * casting, which is a real cost to impose on someone who never asked to lock the app.
     */
    private fun applySecureFlagWhileAppLockEnabled() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                settingsRepository.isAppLockEnabled
                    .distinctUntilChanged()
                    .collect { locked ->
                        if (locked) {
                            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        } else {
                            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                        }
                    }
            }
        }
    }

    private fun dismissDatabaseRecoveryNotice() {
        showDatabaseRecoveryNotice = false
        DatabaseRecoveryNotice.consume(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        // Process death gap fix: Do not persist consumed=true if the payload is still in transient ViewModel memory.
        val effectivelyConsumed = isIntentConsumed && sharedImageViewModel.pendingSharedImage == null
        outState.putBoolean(KEY_INTENT_CONSUMED, effectivelyConsumed)
    }

    public override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        isIntentConsumed = false
        deferredInternalNoteIntent = null
        handleIntent(intent)
    }

    internal fun isIntentConsumedForTests(): Boolean = isIntentConsumed
    internal fun navigationRequestForTests(): Long = navigationRequest
    internal fun getPendingSharedImageForTests(): SharedImagePayload? = sharedImageViewModel.pendingSharedImage
    internal fun isIngestionInProgressForTests(): Boolean = sharedImageViewModel.isIngestionInProgress

    /**
     * Lets a unit test observe what would be persisted across process death.
     *
     * `onSaveInstanceState` inherits `Activity`'s protected visibility, so a test in the same module
     * cannot call it directly; this forwards to it rather than duplicating its logic.
     */
    internal fun saveInstanceStateForTests(outState: android.os.Bundle) = onSaveInstanceState(outState)

    private fun handleIntent(intent: Intent) {
        if (isIntentConsumed || intent.getBooleanExtra(EXTRA_INTENT_CONSUMED, false)) return
        val share = extractExternalShare(intent)
        if (share != null) {
            when (share) {
                is ExternalShare.Text -> {
                    isIntentConsumed = true
                    intent.putExtra(EXTRA_INTENT_CONSUMED, true)
                    pendingSharedTitle = share.subject
                    pendingSharedContent = share.content
                    pendingCreateNote = true
                    navigationRequest++
                }
                is ExternalShare.Image -> {
                    val originatingOwner = sessionManager.getCurrentAccount().userId ?: GUEST_STAGING_OWNER
                    // Accepted means this Activity handed the payload to the ViewModel, which owns it
                    // for the rest of the Activity's life. Duplicate means an earlier payload is still
                    // pending and this share is refused. Either way the Intent is settled here and
                    // marked consumed: doing it up front — rather than waiting for the LaunchedEffect
                    // below — is what stops a configuration change from re-running handleIntent() and
                    // re-importing, or from importing a refused share the user was never told about.
                    val acceptance = sharedImageViewModel.ingest(share, originatingOwner, imageIngestor)
                    if (acceptance == ShareIngestAcceptance.Duplicate) {
                        Log.w(TAG, "Dropped a share delivered while an earlier image was pending")
                    }
                    isIntentConsumed = true
                    intent.putExtra(EXTRA_INTENT_CONSUMED, true)
                }
            }
            return
        }

        val createNote = intentRequestsNewNote(intent)
        // Owner validation needs the settled live owner, which startup recovery establishes before
        // AppStartup.isReady. Hold an internal note tap until then rather than validating against an
        // unknown owner: this keeps a current-owner reminder tap working while stale/unbound ones
        // are still rejected once the owner is known.
        if (
            shouldDeferInternalNoteIntent(
                startupReady = AppStartup.isReady.value,
                ownerBindingActive = GuestAdoptionBlocking.ownerBindingActive(),
                internalEditorNoteIntent = isInternalEditorNoteIntent(intent),
            )
        ) {
            deferredInternalNoteIntent = intent
            return
        }
        val noteId = extractEditorNoteId(intent)
        if (noteId == null && !createNote) return
        isIntentConsumed = true
        intent.putExtra(EXTRA_INTENT_CONSUMED, true)
        if (noteId != null) pendingNoteId = noteId
        if (createNote) pendingCreateNote = true
        navigationRequest++
    }

    private fun showBiometricPrompt(
        title: String,
        onSuccess: () -> Unit,
        onError: () -> Unit
    ) {
        val executor = ContextCompat.getMainExecutor(this)
        val biometricPrompt = BiometricPrompt(this, executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    super.onAuthenticationSucceeded(result)
                    onSuccess()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    super.onAuthenticationError(errorCode, errString)
                    onError()
                }
            })

        val promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setAllowedAuthenticators(
                androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG or
                    androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
            )
            .build()

        biometricPrompt.authenticate(promptInfo)
    }

    private companion object {
        const val TAG = "MainActivity"
        const val BACKUP_JSON_MIME_TYPE = "application/json"
        const val BACKUP_BUNDLE_MIME_TYPE = "application/zip"
        const val BACKUP_JSON_FILE_NAME = "notelikeus-backup.json"

        /**
         * Providers disagree about what a backup file is — Drive and Downloads commonly report
         * `application/octet-stream` — so the picker accepts the types a JSON or `.nlkbak`
         * realistically arrives as. Content is sniffed and validated on import either way.
         */
        val BACKUP_IMPORT_MIME_TYPES = arrayOf(
            "application/json",
            "application/zip",
            "application/octet-stream",
            "text/plain",
        )

        const val KEY_INTENT_CONSUMED = "com.aus.notelikeus.KEY_INTENT_CONSUMED"
        const val EXTRA_INTENT_CONSUMED = "com.aus.notelikeus.EXTRA_INTENT_CONSUMED"
    }
}

class SharedImageViewModel : androidx.lifecycle.ViewModel() {
    var pendingSharedImage by androidx.compose.runtime.mutableStateOf<SharedImagePayload?>(null)
    var ingestFailed by androidx.compose.runtime.mutableStateOf(false)
    var isIngestionInProgress = false

    fun ingest(
        share: com.aus.notelikeus.ui.navigation.ExternalShare.Image,
        originatingOwnerId: String,
        imageIngestor: com.aus.notelikeus.ui.navigation.ExternalImageIngestor
    ): ShareIngestAcceptance {
        // Prevent overlapping imports AND rapid successive shares overriding unconsumed payloads.
        // Reported as Duplicate rather than a failure: the caller's share is either already being
        // imported or already waiting to be consumed, so telling the user it failed would be a lie.
        if (isIngestionInProgress || pendingSharedImage != null) {
            return ShareIngestAcceptance.Duplicate
        }
        isIngestionInProgress = true
        viewModelScope.launch {
            when (val result = imageIngestor.ingest(share.uri, share.mimeType)) {
                is com.aus.notelikeus.ui.navigation.IngestionResult.Success -> {
                    pendingSharedImage = com.aus.notelikeus.ui.navigation.SharedImagePayload(
                        bytes = result.bytes,
                        mimeType = result.mimeType,
                        title = share.subject,
                        content = share.content,
                        originatingOwnerId = originatingOwnerId
                    )
                    isIngestionInProgress = false
                }
                is com.aus.notelikeus.ui.navigation.IngestionResult.Failure -> {
                    isIngestionInProgress = false
                    ingestFailed = true
                }
            }
        }
        return ShareIngestAcceptance.Accepted
    }
}

/**
 * Synchronous outcome of handing an incoming share to [SharedImageViewModel].
 *
 * The asynchronous half — whether the provider actually produced bytes — is reported separately
 * through [SharedImageViewModel.pendingSharedImage] and [SharedImageViewModel.ingestFailed].
 */
enum class ShareIngestAcceptance {
    /** The payload is now owned by the ViewModel and the Intent must be treated as consumed. */
    Accepted,

    /** The same share is already in flight or already pending; nothing was lost, nothing to report. */
    Duplicate,
}

/**
 * Whether an internal note tap (reminder notification or widget) must wait for startup recovery.
 *
 * Owner validation needs the settled live owner, which recovery establishes before
 * `AppStartup.isReady`. Holding the intent until then keeps a current-owner reminder tap working
 * (it is re-validated after ready) while a stale or unbound one is still rejected once the owner is
 * known. Non-note intents (shares, create-note) and legacy wiring without owner binding are never
 * deferred.
 */
internal fun shouldDeferInternalNoteIntent(
    startupReady: Boolean,
    ownerBindingActive: Boolean,
    internalEditorNoteIntent: Boolean,
): Boolean = !startupReady && ownerBindingActive && internalEditorNoteIntent
