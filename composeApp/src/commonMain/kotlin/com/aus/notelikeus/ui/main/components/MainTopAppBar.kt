package com.aus.notelikeus.ui.main.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.material3.ColorScheme
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.animation.animateColorAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Clear
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Deselect
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Restore
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.SelectAll
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import org.jetbrains.compose.resources.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import notelikeus.composeapp.generated.resources.Res
import notelikeus.composeapp.generated.resources.*
import androidx.compose.ui.unit.sp
import com.aus.notelikeus.domain.model.Label
import com.aus.notelikeus.domain.model.NoteSortOrder
import com.aus.notelikeus.domain.model.NoteViewMode
import com.aus.notelikeus.ui.main.NoteFilter
import com.aus.notelikeus.ui.theme.Chrome
import com.aus.notelikeus.util.AppConfig
import com.aus.notelikeus.ui.components.AppFilterChip
import com.aus.notelikeus.ui.theme.Spacing
import com.aus.notelikeus.ui.theme.Size
import com.aus.notelikeus.ui.theme.Elevation
import com.aus.notelikeus.domain.model.NoteQuery

private val TopBarRowHeight = 56.dp

/**
 * The selection bar's fill: the theme's own `primaryContainer` tint laid over the header, read
 * with `onPrimaryContainer`. It used to be `primaryContainer.copy(alpha = 0.55f)`, and `copy`
 * replaces alpha rather than scaling it: the token's faint 10-15% tint became a 55% wash, a solid
 * mid-grey under dark-theme text at about 2.8:1.
 */
internal fun selectionBarContainer(scheme: ColorScheme): Color =
    scheme.primaryContainer.compositeOver(scheme.surface)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainTopAppBar(
    searchQuery: String,
    onSearchQueryChange: (String) -> Unit,
    onViewModeChange: (NoteViewMode) -> Unit,
    selectedCount: Int,
    allFilteredSelected: Boolean = false,
    onToggleSelectAll: () -> Unit = {},
    onClearSelection: () -> Unit,
    onDeleteSelected: () -> Unit,
    onArchiveSelected: () -> Unit,
    onRestoreSelected: () -> Unit,
    selectionAllPinned: Boolean = false,
    onPinSelected: () -> Unit = {},
    currentFilter: NoteFilter,
    onMenuClick: () -> Unit,
    onProfileClick: () -> Unit,
    /**
     * Signed-in address, used for the account button's initial. Null falls back to a generic
     * account glyph. The button used to show the app's brand mark, which already appears in the
     * title bar and the drawer header — three logos, and none of them told you whose notes these
     * were or hinted that the control opens your account.
     */
    accountEmail: String? = null,
    query: NoteQuery,
    onQueryChange: ((NoteQuery) -> NoteQuery) -> Unit,
    onOpenFilters: () -> Unit,
    allLabels: List<Label>,
    onSortOrderCycle: () -> Unit = {},
    recentSearches: List<String> = emptyList(),
    onRecentSearchClick: (String) -> Unit = {},
    onClearRecentSearches: () -> Unit = {},
    onClearFilters: () -> Unit = {},
    listScrolled: Boolean = false,
    searchFocusRequester: androidx.compose.ui.focus.FocusRequester? = null,
    showMenuIcon: Boolean = true,
    modifier: Modifier = Modifier
) {
    val haptic = LocalHapticFeedback.current
    val focusManager = LocalFocusManager.current
    var isSearchFocused by remember { mutableStateOf(false) }
    
    val internalFocusRequester = remember { androidx.compose.ui.focus.FocusRequester() }
    val focusRequester = searchFocusRequester ?: internalFocusRequester

    val settingsContentDescription = stringResource(Res.string.cd_open_settings)
    val searchPlaceholder = when (currentFilter) {
        NoteFilter.ACTIVE -> stringResource(Res.string.search_notes)
        NoteFilter.ARCHIVED -> stringResource(Res.string.search_archive)
        NoteFilter.TRASHED -> stringResource(Res.string.search_trash)
    }
    val headerColor = MaterialTheme.colorScheme.surface
    val showRecentSearches = selectedCount == 0 &&
        isSearchFocused &&
        recentSearches.isNotEmpty() &&
        searchQuery.isEmpty()
    val searchBorderColor by animateColorAsState(
        targetValue = when {
            selectedCount > 0 -> MaterialTheme.colorScheme.primary.copy(alpha = Chrome.SelectedBorder)
            isSearchFocused -> MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)
            else -> MaterialTheme.colorScheme.outline.copy(alpha = Chrome.Hairline)
        },
        label = "search_border"
    )
    val searchFillAlpha = when {
        selectedCount > 0 -> 0.55f
        isSearchFocused -> 0.55f
        else -> 0.72f
    }

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = headerColor,
        tonalElevation = if (listScrolled) Elevation.card else Elevation.none,
        shadowElevation = Elevation.none
    ) {
        Column(modifier = Modifier.statusBarsPadding()) {
            AnimatedContent(
                targetState = selectedCount > 0,
                transitionSpec = {
                    fadeIn() togetherWith fadeOut()
                },
                label = "topbar"
            ) { isSelectionMode ->
                if (isSelectionMode) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(TopBarRowHeight)
                            .padding(horizontal = Spacing.lg, vertical = Spacing.xs)
                            .border(Spacing.hairline, searchBorderColor, CircleShape),
                        shape = CircleShape,
                        color = selectionBarContainer(MaterialTheme.colorScheme),
                        contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                        tonalElevation = Elevation.none,
                        shadowElevation = Elevation.none
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(horizontal = Spacing.xs),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            IconButton(onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                onClearSelection()
                            }) {
                                Icon(Icons.Default.Close, contentDescription = stringResource(Res.string.cd_clear_selection))
                            }
                            IconButton(onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                onToggleSelectAll()
                            }) {
                                Icon(
                                    if (allFilteredSelected) Icons.Default.Deselect else Icons.Default.SelectAll,
                                    contentDescription = stringResource(
                                        if (allFilteredSelected) Res.string.cd_deselect_all else Res.string.cd_select_all
                                    )
                                )
                            }
                            SelectionCount(selectedCount, Modifier.weight(1f))
                            if (currentFilter == NoteFilter.ACTIVE) {
                                IconButton(onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onPinSelected()
                                }) {
                                    Icon(
                                        if (selectionAllPinned) Icons.Default.PushPin else Icons.Outlined.PushPin,
                                        contentDescription = stringResource(
                                            if (selectionAllPinned) Res.string.cd_unpin_notes else Res.string.cd_pin_notes
                                        )
                                    )
                                }
                            }
                            if (currentFilter != NoteFilter.ACTIVE) {
                                IconButton(onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onRestoreSelected()
                                }) {
                                    Icon(Icons.Default.Restore, contentDescription = stringResource(Res.string.cd_restore))
                                }
                            }
                            if (currentFilter == NoteFilter.ACTIVE) {
                                IconButton(onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onArchiveSelected()
                                }) {
                                    Icon(Icons.Default.Archive, contentDescription = stringResource(Res.string.cd_archive))
                                }
                            }
                            IconButton(onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                onDeleteSelected()
                            }) {
                                // Outside Trash this only moves the notes there, so it is not "Delete".
                                val deleteDescription = if (currentFilter == NoteFilter.TRASHED) {
                                    stringResource(Res.string.cd_delete)
                                } else {
                                    stringResource(Res.string.action_move_to_trash)
                                }
                                Icon(Icons.Default.Delete, contentDescription = deleteDescription)
                            }
                        }
                        }
                    } else {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(TopBarRowHeight)
                                .padding(horizontal = Spacing.lg, vertical = Spacing.xs),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(Spacing.sm)
                        ) {
                            if (showMenuIcon) {
                                IconButton(onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onMenuClick()
                                }) {
                                    Icon(
                                        Icons.Default.Menu,
                                        contentDescription = stringResource(Res.string.cd_menu),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }

                            Surface(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxHeight()
                                    .border(Spacing.hairline, searchBorderColor, CircleShape),
                                shape = CircleShape,
                                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = searchFillAlpha),
                                tonalElevation = Elevation.none,
                                shadowElevation = Elevation.none
                            ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .padding(horizontal = Spacing.xs),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                            BasicTextField(
                                value = searchQuery,
                                onValueChange = onSearchQueryChange,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                ),
                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                modifier = Modifier
                                    .weight(1f)
                                    .focusRequester(focusRequester)
                                    .onFocusChanged { isSearchFocused = it.isFocused }
                                    .semantics { contentDescription = searchPlaceholder },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                keyboardActions = KeyboardActions(onSearch = {
                                    if (searchQuery.isNotBlank()) {
                                        onRecentSearchClick(searchQuery)
                                    }
                                    focusManager.clearFocus()
                                }),
                                decorationBox = { innerTextField ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Icon(
                                            Icons.Default.Search,
                                            contentDescription = null,
                                            modifier = Modifier.size(Size.icon),
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
                                        )
                                        Spacer(modifier = Modifier.width(10.dp))
                                        Box(
                                            modifier = Modifier.weight(1f),
                                            contentAlignment = Alignment.CenterStart
                                        ) {
                                            if (searchQuery.isEmpty()) {
                                                Text(
                                                    text = searchPlaceholder,
                                                    style = MaterialTheme.typography.bodyLarge,
                                                    // Placeholders must clear 4.5:1 too (60% was ~2.5:1).
                                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                            innerTextField()
                                        }
                                    }
                                }
                            )

                            if (searchQuery.isNotEmpty()) {
                                IconButton(onClick = {
                                    haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                    onSearchQueryChange("")
                                }) {
                                    Icon(
                                        Icons.Default.Clear,
                                        contentDescription = stringResource(Res.string.cd_clear_search),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            } else if (AppConfig.isDesktop) {
                                Surface(
                                    shape = RoundedCornerShape(4.dp),
                                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f),
                                    border = BorderStroke(Spacing.hairline, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)),
                                    modifier = Modifier.padding(end = Spacing.xs)
                                ) {
                                    Text(
                                        text = "Ctrl K",
                                        style = MaterialTheme.typography.labelSmall.copy(
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.SemiBold
                                        ),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp)
                                    )
                                }
                            }
                            }
                            }

                            Box(
                                modifier = Modifier
                                    .size(Size.chipHeight)
                                    .clip(CircleShape)
                                    .border(
                                        width = Spacing.hairline,
                                        color = MaterialTheme.colorScheme.outlineVariant.copy(
                                            alpha = Chrome.Divider
                                        ),
                                        shape = CircleShape
                                    )
                                    .semantics { contentDescription = settingsContentDescription }
                                    .clickable(role = Role.Button) {
                                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                                        onProfileClick()
                                    },
                                contentAlignment = Alignment.Center
                            ) {
                                AccountAvatar(email = accountEmail)
                            }
                        }
                    }
                }

            AnimatedVisibility(
                visible = showRecentSearches,
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut()
            ) {
                RecentSearchRow(
                    searches = recentSearches,
                    onSearchClick = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onRecentSearchClick(it)
                        focusManager.clearFocus()
                    },
                    onClearAll = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onClearRecentSearches()
                    }
                )
            }

            // One line, and it says what is *on* rather than offering everything that could be.
            //
            // It folds away once the list scrolls, but never while a filter is active: a hidden
            // filter is a list that silently is not showing everything, and this row is the only
            // thing saying so.
            AnimatedVisibility(
                visible = selectedCount == 0 &&
                    !showRecentSearches &&
                    (!listScrolled || query.hasActiveFilters),
                enter = expandVertically() + fadeIn(),
                exit = shrinkVertically() + fadeOut()
            ) {
                FilterSummaryRow(
                    query = query,
                    allLabels = allLabels,
                    onOpenFilters = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onOpenFilters()
                    },
                    onQueryChange = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onQueryChange(it)
                    },
                    onClearFilters = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onClearFilters()
                    },
                    onViewModeChange = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onViewModeChange(it)
                    },
                    onSortOrderCycle = {
                        haptic.performHapticFeedback(HapticFeedbackType.ContextClick)
                        onSortOrderCycle()
                    }
                )
            }

            if (listScrolled) {
                HorizontalDivider(
                    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = Chrome.Divider),
                    thickness = Spacing.hairline
                )
            }
        }
    }
}

@Composable
private fun RecentSearchRow(
    searches: List<String>,
    onSearchClick: (String) -> Unit,
    onClearAll: () -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = Spacing.xxs),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            Icons.Default.History,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            modifier = Modifier.padding(start = Spacing.lg, end = Spacing.sm).size(Size.iconMedium)
        )
        LazyRow(
            modifier = Modifier.weight(1f),
            contentPadding = PaddingValues(end = Spacing.lg),
            horizontalArrangement = Arrangement.spacedBy(Spacing.sm)
        ) {
            items(searches) { query ->
                AppFilterChip(
                    selected = false,
                    onClick = { onSearchClick(query) },
                    label = query,
                    compact = true,
                    modifier = Modifier.semantics { role = Role.Button }
                )
            }
        }
        TextButton(
            onClick = onClearAll,
            modifier = Modifier.padding(end = Spacing.sm)
        ) {
            Text(
                stringResource(Res.string.clear_recent_searches),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}

/**
 * The account button's face: the signed-in initial, matching the drawer's account row, or a
 * generic person glyph when there is no address to draw from.
 */
@Composable
private fun AccountAvatar(email: String?) {
    val initial = email?.trim()?.firstOrNull()?.uppercaseChar()
    Box(
        modifier = Modifier
            .size(30.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.18f)),
        contentAlignment = Alignment.Center
    ) {
        if (initial != null) {
            Text(
                text = initial.toString(),
                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Bold),
                color = MaterialTheme.colorScheme.primary
            )
        } else {
            Icon(
                imageVector = Icons.Outlined.Person,
                contentDescription = null,
                modifier = Modifier.size(Size.iconMedium),
                tint = MaterialTheme.colorScheme.primary
            )
        }
    }
}

/**
 * "3 selected", or just "3" when the words do not fit (LP-A06).
 *
 * At 320dp the bar holds five icon buttons and leaves about 40dp for the count, so "1 selected"
 * wrapped to two lines and was clipped to "1 / sele". The number alone fits; a screen reader
 * still hears the full phrase.
 */
@Composable
internal fun SelectionCount(count: Int, modifier: Modifier = Modifier) {
    val full = stringResource(Res.string.selected_count, count)
    BoxWithConstraints(modifier) {
        // Keyed on the width, so turning the phone back to a wider layout brings the words back.
        var numberOnly by remember(maxWidth, full) { mutableStateOf(false) }
        Text(
            text = if (numberOnly) count.toString() else full,
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            maxLines = 1,
            softWrap = false,
            onTextLayout = { if (it.hasVisualOverflow && !numberOnly) numberOnly = true },
            modifier = Modifier.semantics { contentDescription = full }
        )
    }
}
