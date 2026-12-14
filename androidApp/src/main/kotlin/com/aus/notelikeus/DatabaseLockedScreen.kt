package com.aus.notelikeus

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.aus.notelikeus.data.local.DatabaseKeyProblem

/**
 * Shown instead of the app while the database is locked. Giving up on it takes two deliberate taps,
 * the second after reading what it costs; trying again is always offered.
 *
 * Deliberately independent of the app's theme and view models, which may need the database.
 */
@Composable
fun DatabaseLockedScreen(
    problem: DatabaseKeyProblem,
    onRetry: () -> Unit,
    onStartOver: () -> Unit,
) {
    var confirming by rememberSaveable { mutableStateOf(false) }
    MaterialTheme(colorScheme = if (isSystemInDarkTheme()) darkColorScheme() else lightColorScheme()) {
        Surface(Modifier.fillMaxSize()) {
            Column(
                Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Text(stringResource(R.string.db_locked_title), style = MaterialTheme.typography.headlineSmall)
                Text(stringResource(messageFor(problem)))
                Text(stringResource(R.string.db_locked_unchanged))
                Button(onClick = onRetry, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.db_locked_retry))
                }
                TextButton(onClick = { confirming = true }, modifier = Modifier.fillMaxWidth()) {
                    Text(stringResource(R.string.db_locked_start_over))
                }
            }
        }
        if (confirming) {
            AlertDialog(
                onDismissRequest = { confirming = false },
                title = { Text(stringResource(R.string.db_locked_confirm_title)) },
                text = { Text(stringResource(R.string.db_locked_confirm_message)) },
                confirmButton = {
                    TextButton(onClick = {
                        confirming = false
                        onStartOver()
                    }) { Text(stringResource(R.string.db_locked_start_over)) }
                },
                dismissButton = {
                    TextButton(onClick = { confirming = false }) {
                        Text(stringResource(R.string.db_locked_cancel))
                    }
                },
            )
        }
    }
}

private fun messageFor(problem: DatabaseKeyProblem): Int = when (problem) {
    DatabaseKeyProblem.TEMPORARY -> R.string.db_locked_temporary
    DatabaseKeyProblem.KEY_INVALIDATED, DatabaseKeyProblem.KEY_MISSING -> R.string.db_locked_key_gone
    DatabaseKeyProblem.DAMAGED, DatabaseKeyProblem.DATABASE_MISMATCH -> R.string.db_locked_damaged
}
