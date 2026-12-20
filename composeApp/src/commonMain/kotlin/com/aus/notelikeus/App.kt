package com.aus.notelikeus

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.*
import androidx.compose.material3.windowsizeclass.ExperimentalMaterial3WindowSizeClassApi
import androidx.compose.material3.windowsizeclass.WindowSizeClass
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.compose.rememberNavController
import com.aus.notelikeus.ui.auth.SignInGate
import com.aus.notelikeus.ui.auth.GuestAdoptionDialog
import com.aus.notelikeus.ui.main.CloudSyncEvent
import com.aus.notelikeus.ui.main.MainViewModel
import com.aus.notelikeus.ui.navigation.EditorWindowLauncher
import com.aus.notelikeus.ui.navigation.NavGraph
import com.aus.notelikeus.ui.navigation.Screen
import com.aus.notelikeus.ui.navigation.SharedImagePayload
import com.aus.notelikeus.ui.navigation.rememberEditorWindowLauncher
import com.aus.notelikeus.ui.theme.NotelikeusTheme
import com.aus.notelikeus.util.AppConfig
import org.jetbrains.compose.resources.stringResource
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.*
import com.aus.notelikeus.data.attachments.AttachmentSyncService
import com.aus.notelikeus.ui.components.AttachmentThumbnailLoader
import com.aus.notelikeus.ui.components.LocalAttachmentThumbnailLoader
import org.koin.compose.koinInject
import org.koin.compose.viewmodel.koinViewModel
import org.koin.core.annotation.KoinExperimentalAPI

@OptIn(ExperimentalMaterial3WindowSizeClassApi::class, KoinExperimentalAPI::class)
@Composable
fun App(
    windowSizeClass: WindowSizeClass,
    onShowBiometricPrompt: (title: String, onSuccess: () -> Unit, onError: () -> Unit) -> Unit,
    onExportBackup: (MainViewModel) -> Unit = {},
    onExportNotesOnly: (MainViewModel) -> Unit = {},
    onImportBackup: (MainViewModel) -> Unit = {},
    initialSidebarCollapsed: Boolean = false,
    onSidebarCollapsedChange: (Boolean) -> Unit = {},
    pendingNoteId: Long? = null,
    pendingCreateNote: Boolean = false,
    pendingSharedTitle: String? = null,
    pendingSharedContent: String? = null,
    onConsumeSharedContent: () -> Unit = {},
    pendingSharedImage: SharedImagePayload? = null,
    onConsumeSharedImage: () -> Unit = {},
    pendingFocusSearch: Boolean = false,
    pendingOpenSettings: Boolean = false,
    navigationRequest: Long = 0L,
    /**
     * False while the desktop window is hidden in the system tray. App lock only ever asked at
     * launch, and closing the window used to end the process; now that it can stay running in the
     * tray (NL-01), hiding it has to lock again, or reopening it from the tray would skip the lock.
     */
    isWindowVisible: Boolean = true,
    /**
     * Window chrome drawn above the app content. Desktop passes its custom title bar here rather
     * than rendering it in `main.kt`, so it sits inside [NotelikeusTheme] and tracks the user's
     * theme — including true-dark — instead of being a light strip above a dark app.
     */
    titleBar: @Composable () -> Unit = {}
) {
    val viewModel: MainViewModel = koinViewModel()
    val state by viewModel.state.collectAsStateWithLifecycle()
    
    // In the ViewModel, so a rotation keeps the app unlocked (UX27-15); see MainViewModel.appUnlocked.
    var isUnlocked by viewModel::appUnlocked
    var needsUnlock by remember { mutableStateOf(false) }
    var hasInitializedLock by viewModel::appLockInitialized

    // autoSyncOnForeground documented a foreground pull and carried all its guards — a 30s
    // throttle, signed-in and auto-sync-enabled checks — but nothing ever called it. This is the
    // observer it was written for.
    LifecycleResumeEffect(Unit) {
        viewModel.autoSyncOnForeground()
        onPauseOrDispose { }
    }

    val unlockAppLabel = stringResource(Res.string.unlock_app)

    LaunchedEffect(state.areSettingsLoaded, state.isAppLockEnabled) {
        if (!state.areSettingsLoaded || hasInitializedLock) return@LaunchedEffect
        hasInitializedLock = true
        if (state.isAppLockEnabled) {
            needsUnlock = true
        } else {
            isUnlocked = true
        }
    }

    // Lock as the window hides, so its content is already covered when it comes back; prompt only
    // once it is visible again, since the prompt is a window of its own.
    LaunchedEffect(isWindowVisible) {
        if (!hasInitializedLock || !state.isAppLockEnabled) return@LaunchedEffect
        if (!isWindowVisible) {
            isUnlocked = false
        } else if (!isUnlocked) {
            needsUnlock = true
        }
    }

    LaunchedEffect(needsUnlock) {
        if (needsUnlock && state.isAppLockEnabled) {
            needsUnlock = false
            onShowBiometricPrompt(
                unlockAppLabel,
                { isUnlocked = true },
                { isUnlocked = false }
            )
        }
    }

    // Cards read attachment bytes through this rather than each holding a service of their own.
    val attachmentSync: AttachmentSyncService = koinInject()
    val thumbnailLoader = remember(attachmentSync) {
        AttachmentThumbnailLoader { attachment -> attachmentSync.readAttachmentBytes(attachment) }
    }

    NotelikeusTheme(
        preference = state.themePreference
    ) {
        CompositionLocalProvider(LocalAttachmentThumbnailLoader provides thumbnailLoader) {
            Surface(modifier = Modifier.fillMaxSize()) {
                Column(modifier = Modifier.fillMaxSize()) {
                    titleBar()
                    Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                        AppContent(
                            viewModel = viewModel,
                            state = state,
                            windowSizeClass = windowSizeClass,
                            onShowBiometricPrompt = onShowBiometricPrompt,
                            onExportBackup = onExportBackup,
                            onExportNotesOnly = onExportNotesOnly,
                            onImportBackup = onImportBackup,
                            initialSidebarCollapsed = initialSidebarCollapsed,
                            onSidebarCollapsedChange = onSidebarCollapsedChange,
                            pendingNoteId = pendingNoteId,
                            pendingCreateNote = pendingCreateNote,
                            pendingSharedTitle = pendingSharedTitle,
                            pendingSharedContent = pendingSharedContent,
                            onConsumeSharedContent = onConsumeSharedContent,
                            pendingSharedImage = pendingSharedImage,
                            onConsumeSharedImage = onConsumeSharedImage,
                            pendingFocusSearch = pendingFocusSearch,
                            pendingOpenSettings = pendingOpenSettings,
                            navigationRequest = navigationRequest,
                            isUnlocked = isUnlocked,
                            onUnlocked = { isUnlocked = true },
                            unlockAppLabel = unlockAppLabel
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3WindowSizeClassApi::class, KoinExperimentalAPI::class)
@Composable
private fun AppContent(
    viewModel: MainViewModel,
    state: com.aus.notelikeus.ui.main.MainState,
    windowSizeClass: WindowSizeClass,
    onShowBiometricPrompt: (title: String, onSuccess: () -> Unit, onError: () -> Unit) -> Unit,
    onExportBackup: (MainViewModel) -> Unit,
    onExportNotesOnly: (MainViewModel) -> Unit,
    onImportBackup: (MainViewModel) -> Unit,
    initialSidebarCollapsed: Boolean,
    onSidebarCollapsedChange: (Boolean) -> Unit,
    pendingNoteId: Long?,
    pendingCreateNote: Boolean,
    pendingSharedTitle: String?,
    pendingSharedContent: String?,
    onConsumeSharedContent: () -> Unit,
    pendingSharedImage: SharedImagePayload? = null,
    onConsumeSharedImage: () -> Unit = {},
    pendingFocusSearch: Boolean = false,
    pendingOpenSettings: Boolean = false,
    navigationRequest: Long,
    isUnlocked: Boolean,
    onUnlocked: () -> Unit,
    unlockAppLabel: String
) {
    var gateError by remember { mutableStateOf<String?>(null) }

        // Signing in is optional: the gate is shown until the user either signs in or explicitly
        // chooses local-only use, and that choice is persisted so it is asked once, not per launch.
        // "Sign in" in settings brings it back for a local-only user without undoing the choice.
        val isSignInGateVisible = !state.cloudAccount.isSignedIn &&
            (!state.hasChosenOffline || state.isSignInRequested)

        // Only consumed while the gate is the thing on screen. MainScreen keys its own effect on
        // this same event and shows a snackbar, which suspends until the snackbar is dismissed
        // before clearing — so this effect clearing the event first flipped that key to null,
        // cancelled the suspended effect, and pulled the snackbar back off screen. Every Failure
        // the main screen tried to report (a refused sync, a failed sign-out) flashed and vanished.
        LaunchedEffect(state.pendingCloudSyncEvent, isSignInGateVisible) {
            val event = state.pendingCloudSyncEvent
            if (isSignInGateVisible && event is CloudSyncEvent.Failure) {
                gateError = event.text()
                viewModel.clearPendingCloudSyncEvent()
            }
        }

        if (isSignInGateVisible) {
            SignInGate(
                codeSentTo = state.emailCodeSentTo,
                onRequestCode = { email ->
                    gateError = null
                    viewModel.requestEmailCode(email)
                },
                onSubmitCode = { email, code ->
                    gateError = null
                    viewModel.signInWithEmailCode(email, code)
                },
                onUseDifferentEmail = {
                    gateError = null
                    viewModel.resetEmailCode()
                },
                isSigningIn = state.isSigningIn,
                onEmailPassword = { email, password, create ->
                    gateError = null
                    viewModel.signInWithEmailPassword(email, password, create)
                },
                onSkip = {
                    gateError = null
                    if (state.isSignInRequested) viewModel.cancelSignInRequest() else viewModel.continueOffline()
                },
                externalError = gateError
            )
        } else {
            Surface(modifier = Modifier.fillMaxSize()) {
                Box(modifier = Modifier.fillMaxSize()) {
                    val navController = rememberNavController()

                    // Desktop opens each note in its own OS window (the web app's float layout
                    // as a real window); Android keeps the in-pane editor route.
                    val editorWindowLauncher = rememberEditorWindowLauncher { note, action, message ->
                        viewModel.stageEditorUndo(note, action, message)
                    }
                    
                    NavigationTriggerHandler(
                        navigationRequest = navigationRequest,
                        isUnlocked = isUnlocked,
                        isAppLockEnabled = state.isAppLockEnabled,
                        pendingCreateNote = pendingCreateNote,
                        pendingNoteId = pendingNoteId,
                        navController = navController,
                        editorWindowLauncher = editorWindowLauncher,
                    )
                    
                    NavGraph(
                        navController = navController,
                        mainViewModel = viewModel,
                        windowSizeClass = windowSizeClass,
                        editorWindowLauncher = editorWindowLauncher,
                        initialSidebarCollapsed = initialSidebarCollapsed,
                        onSidebarCollapsedChange = onSidebarCollapsedChange,
                        isAppLockEnabled = state.isAppLockEnabled,
                        onRequestAppUnlock = { onSuccess ->
                            onShowBiometricPrompt(
                                unlockAppLabel,
                                {
                                    onUnlocked()
                                    onSuccess()
                                },
                                { }
                            )
                        },
                        onAppLockEnabled = onUnlocked,
                        onExportBackup = { onExportBackup(viewModel) },
                        onExportNotesOnly = { onExportNotesOnly(viewModel) },
                        onImportBackup = { onImportBackup(viewModel) },
                        onSignIn = { viewModel.requestSignIn() },
                        pendingSharedTitle = pendingSharedTitle,
                        pendingSharedContent = pendingSharedContent,
                        onConsumeSharedContent = onConsumeSharedContent,
                        pendingSharedImage = pendingSharedImage,
                        onConsumeSharedImage = onConsumeSharedImage,
                        pendingFocusSearch = pendingFocusSearch,
                        pendingOpenSettings = pendingOpenSettings
                    )

                    if (!isUnlocked) {
                        AppLockOverlay(
                            showLockPrompt = state.areSettingsLoaded && state.isAppLockEnabled,
                            onUnlock = {
                                onShowBiometricPrompt(unlockAppLabel, onUnlocked, { })
                            }
                        )
                    }

                    if (isUnlocked) {
                        state.guestAdoptionOffer?.let { offer ->
                            GuestAdoptionDialog(
                                offer = offer,
                                busy = state.isGuestAdoptionBusy,
                                error = state.guestAdoptionError?.let { stringResource(it) },
                                onImport = { viewModel.importGuestNotes() },
                                onKeepSeparate = { viewModel.keepGuestNotesSeparate() },
                                onNotNow = { viewModel.dismissGuestAdoptionOffer() },
                            )
                        }
                    }
                }
            }
    }
}

@Composable
private fun AppLockOverlay(showLockPrompt: Boolean, onUnlock: () -> Unit) {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.surface
    ) {
        if (!showLockPrompt) return@Surface
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(horizontal = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Icon(
                Icons.Default.Lock,
                contentDescription = stringResource(Res.string.app_lock_title),
                modifier = Modifier.size(64.dp),
                tint = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.55f)
            )
            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = stringResource(Res.string.app_lock_title),
                style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                textAlign = TextAlign.Center
            )
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = stringResource(Res.string.app_lock_message),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center
            )
            Spacer(modifier = Modifier.height(24.dp))
            FilledTonalButton(onClick = onUnlock) {
                Text(
                    stringResource(Res.string.unlock_app),
                    fontWeight = FontWeight.SemiBold
                )
            }
        }
    }
}

@Composable
private fun NavigationTriggerHandler(
    navigationRequest: Long,
    isUnlocked: Boolean,
    isAppLockEnabled: Boolean,
    pendingCreateNote: Boolean,
    pendingNoteId: Long?,
    navController: NavHostController,
    editorWindowLauncher: EditorWindowLauncher,
) {
    var internalPendingCreateNote by remember { mutableStateOf(false) }
    var internalPendingNoteId by remember { mutableStateOf<Long?>(null) }
    if (pendingCreateNote) internalPendingCreateNote = true
    pendingNoteId?.let { internalPendingNoteId = it }

    LaunchedEffect(navigationRequest, isUnlocked, isAppLockEnabled) {
        if (navigationRequest == 0L) return@LaunchedEffect
        if (isAppLockEnabled && !isUnlocked) return@LaunchedEffect

        if (internalPendingCreateNote) {
            if (AppConfig.isDesktop) {
                editorWindowLauncher.launch(null, null)
            } else {
                navController.navigate(Screen.Editor.createRoute(null)) {
                    popUpTo(Screen.Main.route) { saveState = true }
                    launchSingleTop = true
                }
            }
            internalPendingCreateNote = false
        }
        internalPendingNoteId?.let { id ->
            if (AppConfig.isDesktop) {
                editorWindowLauncher.launch(id, null)
            } else {
                navController.navigate(Screen.Editor.createRoute(id)) {
                    popUpTo(Screen.Main.route) { saveState = true }
                    launchSingleTop = true
                }
            }
            internalPendingNoteId = null
        }
    }
}
