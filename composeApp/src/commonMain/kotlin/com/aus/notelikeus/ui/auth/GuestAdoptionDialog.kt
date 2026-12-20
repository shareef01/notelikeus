package com.aus.notelikeus.ui.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.aus.notelikeus.data.guest.GuestAdoptionOffer
import com.aus.notelikeus.ui.theme.Size
import com.aus.notelikeus.ui.theme.Spacing
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.guest_adoption_body_many_notes
import notelikeus.composeapp.generated.resources.guest_adoption_body_one_note
import notelikeus.composeapp.generated.resources.guest_adoption_import
import notelikeus.composeapp.generated.resources.guest_adoption_importing
import notelikeus.composeapp.generated.resources.guest_adoption_keep_separate
import notelikeus.composeapp.generated.resources.guest_adoption_not_now
import notelikeus.composeapp.generated.resources.guest_adoption_pictures_many
import notelikeus.composeapp.generated.resources.guest_adoption_pictures_one
import notelikeus.composeapp.generated.resources.guest_adoption_title
import org.jetbrains.compose.resources.stringResource

/**
 * The explicit question after sign-in when guest notes exist that this account has not decided
 * about (docs/GUEST_ADOPTION.md).
 *
 * "Not now" is first in focus order and is also what Back, Escape and tapping outside do: the
 * default action decides nothing and never consents. "Import guest notes" is the only affirmative
 * action and says what it does (they sync to other devices). "Keep separate" leaves them on this
 * device, never uploaded, visible again after sign-out.
 */
@Composable
internal fun GuestAdoptionDialog(
    offer: GuestAdoptionOffer,
    busy: Boolean,
    error: String?,
    onImport: () -> Unit,
    onKeepSeparate: () -> Unit,
    onNotNow: () -> Unit,
) {
    val notNowFocus = remember { FocusRequester() }
    LaunchedEffect(offer.accountUid, offer.fingerprint) {
        // Dialog content attaches after the first composition; request focus on the next frame so
        // the initial focus really lands on Not now (Back/Escape then dismiss without consenting).
        withFrameNanos { }
        runCatching { notNowFocus.requestFocus() }
    }
    Dialog(onDismissRequest = { if (!busy) onNotNow() }) {
        Surface(
            shape = MaterialTheme.shapes.large,
            color = MaterialTheme.colorScheme.surface,
            tonalElevation = 6.dp,
            modifier = Modifier.widthIn(max = 420.dp),
        ) {
            Column(modifier = Modifier.padding(Spacing.xxl)) {
                Text(
                    text = stringResource(Res.string.guest_adoption_title),
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                )
                Spacer(modifier = Modifier.height(Spacing.md))
                Text(
                    text = guestAdoptionBody(offer),
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (error != null) {
                    Spacer(modifier = Modifier.height(Spacing.md))
                    Text(
                        text = error,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                Spacer(modifier = Modifier.height(Spacing.xl))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    TextButton(
                        onClick = onNotNow,
                        enabled = !busy,
                        modifier = Modifier.focusRequester(notNowFocus),
                    ) {
                        Text(stringResource(Res.string.guest_adoption_not_now))
                    }
                    TextButton(onClick = onKeepSeparate, enabled = !busy) {
                        Text(stringResource(Res.string.guest_adoption_keep_separate))
                    }
                }
                Spacer(modifier = Modifier.height(Spacing.sm))
                Button(
                    onClick = onImport,
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
                ) {
                    if (busy) {
                        val importing = stringResource(Res.string.guest_adoption_importing)
                        CircularProgressIndicator(
                            modifier = Modifier
                                .size(Size.iconMedium)
                                .semantics { contentDescription = importing },
                            strokeWidth = Spacing.xxs,
                            color = MaterialTheme.colorScheme.onPrimary,
                        )
                    } else {
                        Text(
                            text = stringResource(Res.string.guest_adoption_import),
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun guestAdoptionBody(offer: GuestAdoptionOffer): String {
    val pictures = when (offer.pictures) {
        0 -> ""
        1 -> stringResource(Res.string.guest_adoption_pictures_one)
        else -> stringResource(Res.string.guest_adoption_pictures_many, offer.pictures)
    }
    return if (offer.notes == 1) {
        stringResource(Res.string.guest_adoption_body_one_note, pictures)
    } else {
        stringResource(Res.string.guest_adoption_body_many_notes, offer.notes, pictures)
    }
}
