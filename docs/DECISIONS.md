# Decisions

Design and engineering calls made during the UI/UX + smart-filtering overhaul, with the
reasoning behind each, so they can be overruled on their merits rather than re-derived.

Each entry records **what was decided**, **why**, and **what it would cost to reverse**.

---

## D1 — Tinted surfaces carry note colour in the library

**Decided:** a coloured note renders as a tinted container (`container` + `onContainer` tonal
roles). The 2dp strip in List view is removed. Cards with no colour keep the existing hairline
outline so they still read as cards.

The active editors use the theme's writing surface and show the note colour in a short
accent near the title or toolbar. This keeps the colour visible while long notes use the
same text contrast in every note. Windows contrast themes use system colours throughout.

**Why:** the strip only existed in List view, and it was drawn from `contentColor`/`outline` —
it was never rendering the note's colour, so the two layouts disagreed about what it meant. It
also cost 12dp of horizontal measure in the densest layout. The defect it appeared to
compensate for — low-contrast body text on the maroon and dark green — is a palette problem,
fixed by tonal role sets rather than by adding a second, redundant colour signal.

**Cost to reverse:** low. Reinstating the strip is a `Box` in the List branch of `NoteCard`,
and the tonal roles give it a legible colour to use this time.

---

## D2 — Theme migration is read-time only. Stored preferences are never rewritten.

**Decided:** the six-value `AppTheme` enum collapses to `System / Light / Dark` plus an
independent AMOLED toggle and an accent choice. The stored preference string is mapped to the
new state **on read**. DataStore keeps its existing value (`FOREST`, `MIDNIGHT`, `TRUE_DARK`)
until the user actively changes the setting.

| Stored value | Resolves to |
|---|---|
| `AUTO` | System |
| `LIGHT` | Light |
| `DARK` | Dark |
| `TRUE_DARK` | Dark + AMOLED |
| `MIDNIGHT` | Dark + blue accent |
| `FOREST` | Dark + green accent |

**Why:** a write-time migration is a one-way door — it runs once, on first launch of the new
build, before anyone has seen the result. If the mapping is wrong the original value is gone.
Read-time mapping makes the whole change reversible by reverting the build. It also matches
the precedent already in this codebase: `LEGACY_THEME_DEFAULT_COLORS` in `Color.kt` maps two
legacy note-colour values back to "no colour" on read, for the same reason, and that comment
explains the alternative (a migration racing across three clients) was rejected.

**Cost to reverse:** none. Revert the build and every stored value still means what it did.

**Consequence to remember:** the mapping function is load-bearing indefinitely, not
transitional. It cannot be deleted after "everyone has upgraded", because nothing ever
rewrites the stored value. It is covered by a test across all six legacy values.

---

## D3 — AMOLED reuses the existing `true_dark_mode` DataStore key.

**Decided:** the AMOLED toggle reads and writes `TRUE_DARK_MODE_KEY`, which already exists.

**Why:** the key, the repository property, the `MainViewModel` setter and the `MainState`
field were all already built and wired — and nothing called the setter or read the state. It
was a complete, dead vertical slice of exactly this feature. Adding a second key beside it
would leave the dead one in place and create two sources of truth for one concept.

**Cost to reverse:** trivial.

**Note:** users who previously chose the `TRUE_DARK` theme resolve to Dark + AMOLED via D2's
read-time mapping, *not* via this key. The key is only written when someone toggles AMOLED in
the new settings UI. The two paths agree, but they are independent.

---

## D4 — One icon colour role. The five drawer accent hues are removed.

**Decided:** drawer and settings icons take a single colour role derived from selection state
against the theme's `primary`. `NavIdentity`'s five hues (sky / amber / rose / violet / teal)
are deleted. Colour is reserved for note colours and the single user-chosen accent.

**Why:** five saturated hues in one column read as unrelated icon sets rather than a system,
and they left selection with no colour of its own to signal with. The comment in `Color.kt`
already claimed this had been done — it had not; `NavIdentity` was still live and still used
by `MainDrawerContent`. This makes the comment true.

**Cost to reverse:** low, but reversing it re-creates the WCAG problem the `NavIdentityColor`
light/dark pairs were introduced to solve.

---

## D5 — The Glance widget keeps its own palette, sourced from the shared one.

**Decided:** `WidgetThemes.kt` continues to define `ColorProvider` constants, but derives them
from the shared palette source rather than from independent literals.

**Why:** Glance composables cannot read `MaterialTheme` — this is a framework constraint, not
a choice. Deriving the values means a palette change cannot silently leave the widget behind,
while accepting that the widget resolves its theme separately.

**Cost to reverse:** n/a. Logged in [`FINDINGS.md`](FINDINGS.md) (F6) as a gap that still owes a
widget-specific visual review.

---

## D6 — Search will be SQL-backed, without FTS.

**Decided:** Phase 2 replaces the in-Kotlin `contains()` scan with a normalized search-text
column maintained on write and queried with indexed SQL prefix matching, tokenized and
diacritic-folded in Kotlin at write time. Room FTS4/FTS5 is not used.

**Why:** FTS would have to generate and run correctly against **both** SQLCipher on Android
and `sqlite-bundled` on desktop, with FTS5 compiled into each. That is verifiable, but the
verification spike was declined, and committing a phase to an unproven capability across two
different SQLite builds is the kind of bet that fails late. The chosen approach uses only SQL
that is guaranteed present, adds no dependency, and still removes the actual defect: filtering
the entire note list in Kotlin on every keystroke.

**Cost to reverse:** moderate. The write-time normalization and the query surface stay useful
either way; swapping the storage for an FTS virtual table is a migration plus a query rewrite,
behind the same pure query function.

**Trade accepted:** slower than FTS5 on a large corpus. At this app's note counts the
difference is not measurable, and the brief's own budget (5,000 notes in under 50ms) is
reachable without it.

### Amended during Phase 2 — the SQL half turned out to be unnecessary

The normalised column happened; the SQL query did not, and should not.

Measured with the column in place, over 5,000 realistically-shaped notes:

| query | time | budget |
|---|---|---|
| free text | 1ms | 50ms |
| multi-token text | 1ms | 50ms |
| text + labels + colours + flags + sort | 1ms | 50ms |
| unfiltered | <1ms | 50ms |

Fifty times the headroom. Pushing the same predicates into a parameterised `RawQuery` would mean
rewiring the notes `Flow` to re-subscribe on every query change, and — worse — writing the query
semantics a second time in SQL, where it could disagree with the matcher the tests and the live
result count use. That is real complexity and a real correctness risk, bought for a saving that
does not register.

**So the plan changed on the evidence:** fold once on write, match in memory. The expensive thing
was never *where* the filtering ran, it was that the old code re-folded and re-allocated per note
per keystroke. `NoteQueryPerformanceTest` is the guard, and what would breach it is a change in
kind — folding per keystroke, or splitting the haystack per note — both of which were the previous
behaviour.

If a corpus ever arrives where this stops holding, the pure matcher is the right place to swap the
storage under, exactly as this entry originally described.

---

## D7 — The shared confirmation is a dialog, not a bottom sheet.

**Decided:** `ConfirmDialog`, built on `AlertDialog`, is the one confirmation component. The
design brief names a `ConfirmSheet`.

**Why:** this composable is in `commonMain` and therefore ships in the Windows build. A sheet
sliding up from the bottom edge is a phone convention; on a desktop window it is not what anyone
expects from a confirmation, and a modal dialog is. Building both — a sheet on Android, a dialog
on desktop — is two components to keep in agreement for a difference nobody asked for, in a phase
whose point is having fewer things that can disagree.

**What was kept from the brief's intent:** one component, used everywhere, that *states the
consequence*. `destructive` is a parameter rather than styling chosen per call site, which is what
fixed the real defect: of the four confirmations on the main screen, the two that coloured their
confirm action as destructive were "empty trash" and "delete", while "restore from cloud" — the
one that can silently remove notes the cloud no longer has — looked like the safest of the four.

**Cost to reverse:** low. The call sites pass content, not layout; swapping the surface is a
change inside this one file.

---

## D8 — The off-grid dp values are left as literals, not snapped to the grid.

**Decided:** the token sweep converted every `.dp` literal with an exact token — the 4dp grid, icon
and control sizes, radii, the reading measure — and left roughly 60 off-grid one-offs alone.
Phase 1 therefore does **not** fully meet the brief's "zero hardcoded dp values in screen code".

**What is left:** `6.dp` (15 uses) and `10.dp` (10) are the bulk; then a tail of 3, 7, 13, 15, 22,
28, 30, 52, 56, 64, 68, 72, 80, 220, 260, 280 and one 1408.

**Why:** snapping 6→8 and 10→12 is a *visible* layout change across the note card, the drawer and
the filter rail, and the value of doing it is grid tidiness rather than anything a user would
notice as better. The screens holding almost all of these — the notes list, the card, the editor,
the drawer — are rebuilt in the later phases of this project, where those numbers get chosen
deliberately against a real design rather than nudged to the nearest multiple. Doing it twice is
worse than doing it once, and doing it now spends the phase's verification budget on the part of
the work with the least user impact.

**Cost to reverse:** none — this is deferral, not a design position. The sweep script is a dozen
lines and the remaining values are already enumerated above.

**Note:** the ~18 `sp` literals in screen code are in the same position and deferred for the same
reason. The type *scale* is fully tokenised; what remains are per-call-site `fontSize` overrides,
each of which is a decision the screen phases should be making, not preserving.

---

## D9 — No backfill for the search column. Notes index themselves as they are written.

**Decided:** `MIGRATION_9_10` adds `searchText` and leaves every existing row null. Nothing sweeps
the table afterwards. A note gets indexed the next time it is saved, and until then the matcher
folds its fields on the spot.

**Why:** the obvious design was a startup pass filling nulls in batches, idempotent and
interruptible. Measured, it is not worth writing. At 5,000 notes:

| | time |
|---|---|
| fully indexed | **0ms** |
| fully un-indexed (the fallback) | **12ms** |

Both are inside the brief's 50ms budget, with four times the headroom in the worst case. So the
backfill would buy 12ms that nobody is waiting on, and it would pay for it by rewriting every row
of a SQLCipher-encrypted database holding the user's real notes. Every row rewritten is a row that
can go wrong; a pass that does nothing visible is a pass with only downside.

**What makes this safe rather than merely cheap:** the fallback is not a degraded mode, it is the
same answer computed a slower way, and there is a test asserting both paths return the identical
result set. The column is an optimisation over a correct default, not a replacement for one.

**Cost to reverse:** low, and it stays reversible precisely because null already means "not yet
indexed" everywhere. A backfill can be added later as a pure optimisation with no schema change
and no change to the matcher.

**When to revisit:** if a corpus turns up where the un-indexed path breaches the budget. The perf
test measures both paths on every run, so that shows up as a failure rather than as a complaint.

---

## D10 — The query is not persisted through `SavedStateHandle`.

**Decided:** `sort` and `view` persist to DataStore as durable preferences. The ad-hoc dimensions
— text, labels, colours, flags, date range — live only in memory and reset when the process does.
The brief asks for `SavedStateHandle` survival; this does not do it.

**Why:** the plumbing is riskier than the feature. `Koin.kt` already carries a comment explaining
that standalone note windows on desktop *cannot* use `koinViewModel` because no
`SavedStateRegistryOwner` exists there, and resolve the editor through a plain factory with a
throwaway handle instead. Injecting a real handle into `MainViewModel` from the shared module
means either a definition desktop cannot satisfy, or a nullable parameter that only Android fills.

The second option is what this project keeps finding and removing: a fully-wired mechanism that
nothing connects — `markRestored`, `saveNoteAndAwait`, `cloudSyncedNoteCount`, `isTrueDarkMode`,
`MainState.appTheme`. Adding a `savedStateHandle` parameter that defaults to a fresh handle would
compile, look implemented, and persist nothing.

**What is actually lost:** only Android process death, and only the ad-hoc filters. A cold start is
*supposed* to reset them — the brief says so in the same section — so the gap is the narrow case
where Android reclaims the process mid-session and the user returns expecting their filter intact.

**Cost to reverse:** moderate, and it belongs with the phase that rebuilds the filter surface,
where the restore path can be exercised rather than assumed. The query is already a single
immutable object with one setter, which is the hard part; what remains is DI and a handful of
primitive round-trips.

---

## D11 — The performance requirement and the performance assertion are different numbers.

**Decided:** `NoteQueryPerformanceTest` prints the measured time against the brief's **50ms**
requirement, and asserts against a **250ms** ceiling.

**Why:** asserting 50ms directly was flaky. It failed twice during full-gate runs and passed on
re-run at the same numbers — 8–14ms measured, nowhere near the limit. The failures were CI-style
variance (GC landing inside a timed run, another process on the machine), not the code changing.

A timing check that reddens at random is worse than no check, because the response to a flaky test
is to stop reading it. Once ignored, it guards nothing.

**Why the loose ceiling still works:** what this test protects against is a change in *kind*, not a
few milliseconds — folding per keystroke instead of on write, splitting the haystack per note,
scoring inside a comparator. Each of those is an order of magnitude. Two of the three have already
happened during this project and both were caught by this test; both would still breach 250ms
comfortably.

**How the requirement stays honest:** the measurement is printed on every run, labelled `within` or
`OVER` the 50ms requirement. If that number starts approaching 50ms the log says so, which is the
signal — not a red build at an arbitrary threshold.

**Cost to reverse:** none. Tightening the ceiling is one constant, if this ever runs somewhere with
predictable timing.

**What was tried first, and kept:** sharing one corpus across the class rather than rebuilding
5,000 notes per test, and widening the sample to the best of nine after five warmups. Both reduced
the variance and are worth having; they were not enough on their own.

## D12 — A drag blocked by the sort gets an offer; a drag blocked by a filter gets nothing.

Reordering is gated on `NoteQuery.allowsManualReorder`, which is false for two unrelated reasons:
an automatic sort is active, or a filter is narrowing the list. Until now both produced the same
result — the drag handle simply was not drawn — which is honest but silent. Someone who reorders
their notes, then sorts by Newest, then wants to reorder again finds the handle gone with no
statement of why or what to do.

The brief asks for a prompt on drag under an automatic sort, and that is what shipped: the handle
stays visible, a drag on it moves nothing, and a dialog offers the switch to manual order.

It deliberately does **not** do the same for the filter case, and the two are not symmetrical:

- **Sort** is a choice the user made and can unmake in one tap. Offering the switch is offering a
  real fix, and the dialog's Switch button performs it.
- **Filters** cannot be fixed by any sort. Position is a property of the whole list, so dragging
  note 3 above note 7 while notes 4–6 are hidden has no meaning to express. The only "fix" is
  clearing the filters, which is a much larger action to trigger from a stray drag — and one the
  filter summary row already offers, in view, one tap away, at the moment it applies.

So a filtered list keeps hiding the handle. `NoteQuery.switchingSortWouldAllowReorder` encodes the
distinction on the model rather than in the composable, so it is testable, and
`ManualReorderGateTest` asserts the two predicates are never both true.

**Reviewed and kept.** The cost is real and worth naming: the handle's visibility depends on *which*
blocker is active, which is one more rule than "manual sort and no filters". The smaller alternative
— keep hiding it in both cases, say nothing — was what shipped before.

Kept because the two blockers genuinely differ in what the user can do about them. A sort is one tap
from being unmade, so silence there withholds a fix the user could apply; a filter is not, so a
handle offering nothing would be the worse lie. Asymmetric rules are acceptable when the underlying
situations are asymmetric.

Reverting is still one commit if it wears badly.

## D13 — Saved filters live in settings, not in the notes database.

A saved filter is a name and a `NoteQuery`, stored as JSON under one preferences key.

The alternative was a Room table, which is what "user data" normally earns. It was rejected on
proportionality. A saved filter is a lens on the user's notes, not a note: losing one costs a few
taps to rebuild, while a new table costs a schema migration on an encrypted database, a sync story
against a Firebase document schema this project is not allowed to change, and a conflict-resolution
question for a Windows client that would not know what a saved filter is. That is a large amount of
risk to protect something cheap.

Three consequences, all accepted deliberately:

- **They do not sync.** Filters saved on the phone stay on the phone. Correct for what they are: a
  saved filter references label ids, which are local, so syncing one would need id translation to
  mean anything on another device.
- **Reads never throw.** A blob that will not parse yields an empty list and a warning in the log.
  This flow feeds the drawer, which is on screen from launch, so a throw here would be a settings
  value taking down the notes list — to protect shortcuts that cost a few taps. `SerializationException`
  and `IllegalArgumentException` are caught specifically rather than `Exception`, so a genuine bug
  in this code still surfaces.
- **Reads are tolerant of the future.** `ignoreUnknownKeys = true`, so a filter written by a later
  build that added a query dimension still loads here minus the field this build does not know,
  rather than the whole list being discarded because one entry had an extra key.

`NoteQuery` and `DateRange` gained `@Serializable`, which is already the house pattern — `Note`,
`Label`, `ChecklistItem` and `Attachment` all carry it.

Saved filters store `narrowingOnly()` — the query without sort and view. Those are persisted
preferences, so a shortcut that carried them would rewrite two settings the user did not touch
every time it was tapped, and flip the list to two columns sorted oldest because that happened to
be on screen when the filter was saved.

`SavedFilterStorageTest` runs against a real file-backed DataStore rather than a fake, because the
parts worth doubting — a truncated blob, an unknown field, whether a name really is the identity —
are exactly the parts a fake would paper over.

## D14 — A heading may only describe an order the list actually has.

Date section headings were emitted on every list, whatever the sort. That is right for one of the
three orders and wrong for the other two.

Under a **manual** order — which is the default — a note's date says nothing about where it sits.
Edit a note from last week: its `timestamp` moves to today, its `position` does not, so it stays
where it was and the list grows a "Today" heading in the middle while the real one still sits at
the top. The heading names a grouping the list does not have.

**Mid-search** the order is relevance, by design (`NoteQueryMatcher.search` overrides the chosen
sort while there is text). Every date heading over a relevance-ordered list is equally arbitrary.

`NoteQuery.ordering` names the three cases — `RELEVANCE`, `MANUAL`, `DATE` — and
`noteSectionHeadings` maps each to what can honestly be said:

| Order | Headings |
|---|---|
| Relevance | none |
| Manual | Pinned / Others |
| Date | Pinned, then one per day |

"Others" only appears as the counterpart to "Pinned". Over a list with nothing pinned it would
divide nothing from nothing, so it is omitted. The string (`section_other_notes`) already existed
in the table and nothing rendered it — the split was intended once and never wired.

The derivation moved out of the composable into a pure function returning a list index-aligned with
the notes, which makes it testable without a screen and also removes a small inefficiency: the old
version formatted a date for the current note **and again for the note before it**, for every note,
on every recomposition.

## D15 — A note with no title gets no title line, not the word "Untitled".

The card rendered `Untitled` in the title slot whenever a note had no title. That put a word the
user did not write in the most prominent position on the card, and pushed their actual first line
down a row to make space for it.

The card's own accessibility description had already decided otherwise. It falls through
title → first line of content → "Untitled", so a screen reader heard *"A note with no title at
all"* while the eye read *"Untitled"*. The same note, described two ways, and the screen reader had
the better of it.

Now the title `Text` is simply not composed when the title is empty — the row stays, because it
carries the timestamp and status icons — and the gap that separated title from body is dropped with
it, since it would be space under nothing.

`untitled` is still used, in the one place it is the honest answer: the accessibility description of
a note with no title *and* no content.

**Reviewed and kept.** The argument against — a card with no heading looks unfinished beside cards
that have one — did not survive contact: the note's own first line becomes the heading, so the card
reads as finished, just written by the user rather than by the app.

Confirmed on real notes as well as the emulator. An untitled note now leads with "A note with no
title at all" rather than the word *Untitled* above it, which is both shorter and more informative.

Reverting is still one commit if it wears badly.

---

## D16 — Compose Multiplatform 1.9.0: measured, exercised, and declined.

Dependabot's #68 bumps `compose-multiplatform` alone. This branch bumps it **with** `composeAdaptive`
(1.1.2 → 1.2.0, the CMP 1.9 line), which is what the catalog comment means by moving them together.

### The line does not go flat, and cannot be flattened from here

Resolved `org.jetbrains.compose.*` on `desktopRuntimeClasspath`:

| Version | What lands on it |
|---|---|
| **1.8.2** | `material3`, `material3-desktop` |
| **1.9.0** | the plugin, `desktop`/skiko, foundation, animation, components |
| **1.9.1** | `runtime`, `ui` and their siblings, pulled up by transitives |
| 1.2.0 | the adaptive artifacts (their own train) |
| 1.7.3 | `material-icons-*` (their own train, unchanged) |

There is no pin doing this. `compose.material3` comes from the plugin with no version of its own in
this repo, so **CMP 1.9.0 itself ships material3 at 1.8.2** — the split is JetBrains', not a
misconfiguration here, and no change to this catalog closes it.

That matters because material3 1.8.2 compiled against 1.8.2 and executing against ui 1.9.1 is the
same shape as the `NoSuchFieldError` in #49.

### So it was exercised, not trusted

- Compiles; **567 tests** pass, including the desktop Compose UI tests.
- The **packaged desktop app** starts and stays up 40s with an empty log. No
  `UnsatisfiedLinkError(RenderNodeContext_nMake)` — the skiko failure the comment warns about does
  not occur on this combination.
- The **Android build** was driven through material3-heavy surfaces — the notes list, the Filters
  `ModalBottomSheet` with its chips and disabled states, the drawer, the editor, the reminder
  `AlertDialog`. No `NoSuchFieldError`, `NoSuchMethodError`, `AbstractMethodError` or crash in
  logcat.

Note that this could only be tested *after* F19: the packaged app was dying at startup on `main` for
an unrelated reason, which masked the question entirely.

### Why it was declined

Everything above is evidence of absence, over the paths that were walked. A version skew of this
kind fails on the specific APIs that moved, and 40 seconds of an idle window plus one pass through
the UI is not proof that none of them are reachable. A screen nobody opened, or a state nobody
reached, is untested ground rather than working ground.

Weighed against that: nothing the app wants is on the far side of 1.9. The reward was currency, not
capability. **Reviewed and declined** — PR #77 and Dependabot's #68 are both closed, and the repo
stays on 1.8.2, which works.

This entry is the point of closing it this way rather than just clicking the button. The measurement
above cost a packaged-app run, a full test sweep and a hand-driven pass over the material3 surfaces,
and none of it has to be repeated. When 1.9 is revisited — because something actually needs it, or
because JetBrains un-splits material3 — the open question is already isolated. It is not "does 1.9
work"; it is **"which material3 APIs moved between 1.8.2 and 1.9.1, and does this app call any of
them"**. That is answerable from release notes plus a call-site search, without booting anything.

**`composeLifecycle` stays at 2.9.3** either way — that is #70, blocked for its own reason. The
reason given here originally was wrong, and D18 replaces it: Koin does not pin lifecycle exactly.
The real blocker was found by resolving and running rather than by reading, and it is firmer than
the guess it replaces.

---

## D17 — TypeScript 7.0.2 adopted for the web client; the shipped bundle is provably unchanged.

Dependabot's #48. A major-version bump usually deserves the same suspicion D16 gave Compose 1.9,
but the two are not the same shape, and the difference is measurable rather than a matter of taste.

### `tsc` does not build anything here

`build` is `tsc -b && vite build`, and every tsconfig sets `noEmit`. TypeScript type-checks; **Vite
and esbuild produce the bundle**. So the question "could TS 7 change what users receive" has a
direct answer rather than an argument.

Built `dist/` twice from the same tree, once under 5.9.3 and once under 7.0.2, and hashed every
file:

```
TS 5.9.3  c293a3e4b62726d9c153dabb5f0038b28aa14e9f0d7f6cfb29f9119b735714b5
TS 7.0.2  c293a3e4b62726d9c153dabb5f0038b28aa14e9f0d7f6cfb29f9119b735714b5
```

Byte-identical. The blast radius is confined to *whether type errors get caught*, and cannot reach
the artifact. That is the opposite of the Compose 1.9 case, where the risk was a runtime skew inside
the thing the user actually runs.

### It required two config changes, and both are repairs

TS 7 removed `baseUrl` and rejects non-relative `paths`. `tsconfig.app.json` used both, so the 340
`@/…` imports stopped resolving.

- `baseUrl: "."` deleted; `"@/*": ["src/*"]` becomes `["./src/*"]`.
- `"types": ["node"]` added — see F24.

Both are backward-compatible: verified that the new config type-checks clean on **5.9.3 as well as
7.0.2**, so this is not a one-way door and a revert of the version alone is sufficient.

### Verified

Under 7.0.2: `typecheck`, `lint`, `build` and **220 tests across 26 files** all pass. Cold
type-check goes from **6.5s to 1.9s**, which is the only user-visible benefit and it belongs to
whoever is editing the code, not to whoever is running the app.

### What it costs on disk

TS 7 is the Go port, so it is no longer one JavaScript package. It publishes **20 platform-specific
binaries** as optional dependencies, and the lockfile lists all 20 — which is why a one-line version
bump moves ~375 lines of `package-lock.json`. Only the matching one installs: on this machine that
is `@typescript/typescript-win32-x64` alone, and CI resolves `linux-x64` the same way.

Installed footprint here is 3.2 MB of JS shim plus 28 MB of native binary. Bigger than 5.9.3, and
paid once per developer machine rather than by anything that ships.

### What is being accepted

TS 7's checker is a new implementation. A new checker can in principle miss something the old one
caught, and a false negative is silent by nature — no failing build, just an error that stops being
reported. Nothing here proves that has not happened; what is proved is that the same 220 tests pass
and the same bytes ship.

Held to be an acceptable trade because the type checker is a development-time net, not the only one.
The 220 unit tests sit underneath it and were run. The Playwright e2e suite was **not** re-run, and
deliberately so: it drives the built bundle, and the bundle is byte-identical, so it would be
exercising the same artifact and could not distinguish the two versions.

---

## D18 — `composeLifecycle` stays at 2.9.3, because 2.11.0 breaks the desktop app at composition.

Dependabot's #70. The reason recorded in D16 — that `koin-compose-viewmodel:4.1.1` pins
`lifecycle-viewmodel-compose:2.9.3` exactly — **was wrong**, and it was wrong in the comfortable
direction: it made a real blocker sound like a settled one, so nobody would check.

Resolving `desktopRuntimeClasspath` on `main` shows Koin *requesting* 2.9.1 and Gradle upgrading it:

```
org.jetbrains.androidx.lifecycle:lifecycle-common:2.9.1 -> 2.9.3
```

An upgrade, not a pin. 2.9.3 is this catalog's choice, and nothing was stopping it moving.

### What actually stops it

Bumping to 2.11.0 fractures the Compose line the catalog comment exists to keep flat:

| Artifact | main | with lifecycle 2.11.0 |
|---|---|---|
| `org.jetbrains.compose.runtime:runtime` | 1.8.2 | **1.11.0** |
| `org.jetbrains.compose.runtime:runtime-saveable` | 1.8.2 | **1.11.0** |
| `org.jetbrains.compose.desktop:desktop-jvm` (carries skiko) | 1.8.2 | 1.8.2 |

148 artifacts stay on 1.8.2 while `runtime` alone jumps three minor versions, because lifecycle
2.11.0 depends on it directly and direct dependencies win conflict resolution.

### It compiles, packages, and then does not work

`createDistributable` succeeds. The packaged app launches and the entire UI fails to compose:

```
java.lang.IllegalStateException: CompositionLocal LocalHostDefaultProvider not present
  at androidx.compose.runtime.HostDefaultProviderKt.LocalHostDefaultProvider$lambda$0
  at androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner.getCurrent
  at com.aus.notelikeus.AppKt.App(App.kt:311)
```

Lifecycle 2.11.0's `LocalViewModelStoreOwner` is built on `compositionLocalWithHostDefaultOf`, a
Compose **runtime** 1.11 mechanism whose provider lives in Compose **ui** — and ui is still 1.8.2,
so the provider is never installed. `App()` dies on its first read.

Worth noting the symptom is **not** the `UnsatisfiedLinkError(RenderNodeContext_nMake)` the catalog
comment predicts. Same cause — a fractured Compose line — different failure. The comment describes
one instance of the class, not the class.

### The standing lesson

Nothing above is visible to `assembleDebug`, to `lint`, to the unit tests, or to CI. It packages
green and fails on launch, which is the third time in this project that the only test that would
have caught something was running the artifact. The reason it was found at all is that the recorded
justification was checked instead of trusted.

### Re-checked on 2026-08-27, and the fracture has widened

Checked rather than trusted, on the same principle as the paragraph above — this entry's own
predecessor (D16) was wrong in the comfortable direction, and the catalog has moved since this was
written (Room 2.8.4, sqlite 2.7.0, AGP 9.3.1).

It still holds, and there is now more of it. Resolving `desktopRuntimeClasspath` on
`origin/dependabot/gradle/composeLifecycle-2.11.0`:

| Artifact | main | with lifecycle 2.11.0 |
|---|---|---|
| `org.jetbrains.compose.runtime:runtime-saveable` | 1.8.2 | **1.11.0** |
| `org.jetbrains.compose.desktop:desktop-jvm` (carries skiko) | 1.8.2 | 1.8.2 |
| `androidx.compose.runtime:runtime` | *absent* | **1.11.1** |

The third row is new since this entry was written. The **androidx** Compose runtime — not the
JetBrains one — is now dragged onto the *desktop* classpath, which is the precise hazard the
`libs.versions.toml` comment describes for the androidx Compose artifacts: they are Android-first
and shadow the JetBrains fork on desktop. So 2.11.0 now fractures the line in two directions at
once rather than one.

#70 was closed on the strength of this rather than left open indefinitely. **Closing it is not a
decision that the bump is unwanted** — it is that the bump cannot land alone. Whenever the Compose
Multiplatform line moves off 1.8.x, this goes with it, and the check is the same one: resolve
`desktopRuntimeClasspath` and confirm the runtime, ui and skiko versions agree before packaging.

---

## D19 — Array elements in `firestore.rules` are left unvalidated, rather than half-validated.

**Decided:** `labels` and `checklist` are checked for type and length and nothing more. The
per-element check that would say "every entry is a map with the right fields" is not written,
and index-based approximations of it are deliberately not used either.

**Why:** the rules language has no iteration — no loop, no comprehension, no `all` over a list — so
the check cannot be expressed. Verified against the emulator rather than assumed: a rule using
`checklist.all(i, i.text is string)` **denies** a write whose data satisfies it, because the unknown
method errors and an errored condition evaluates to deny.

Element access by index *does* work — `checklist[0].keys().hasOnly([...])` correctly accepts a
well-formed element and rejects a malformed one, also confirmed on the emulator. It was rejected on
its merits: it can only cover indices named literally, so it would validate element 0 and wave
through elements 1 to 499. That is validation in appearance only, and the appearance is the harm —
the next person to read the rule would take it at face value and stop looking.

**What actually bounds the risk**, and why the gap is tolerable: only the owner can write to this
subtree, so a malformed element damages the writer's own note and nobody else's; Firestore's 1 MiB
document cap bounds total size; and all three clients already read these arrays defensively, coercing
field by field (`item["text"] as? String ?: ""`, and a label whose `name` is absent is dropped). The
defensive readers are the real enforcement point. The rules file now says so, so that this is not
rediscovered as an oversight.

**Cost to reverse:** none, and it becomes free the day the rules language gains iteration. A test —
`accepts malformed elements inside labels and checklist` — pins the current behaviour, so whoever
closes the gap properly will see it fail and know to update it.

**Related, and decided the other way:** `tombstones.deletedAt` gained a `> 0` bound in the same pass,
because that one *is* expressible and the failure it prevents is real — `pruneExpiredTombstones`
deletes a tombstone once `now - deletedAt >= 180 days`, so a `deletedAt` of 0 is pruned on the first
sync and the deleted note returns on every other device. The bound is one-sided on purpose: an upper
bound would reject the write from a device with a fast clock, and a rejected tombstone means the
deletion never propagates at all.


---

## D20 — An attachment delete records its intent before it deletes bytes, and a failure afterwards still answers 200.

**Decided:** the user DELETE path is `begin_note_attachment_delete` (row lock, mark `deleted_at`
and `delete_claimed_at`, return the canonical key) → delete the R2 object →
`finalize_note_attachment_delete` (stamp `object_deleted_at`). If that last call is refused, fails,
times out, or answers something unreadable, the Worker still replies `200 {"deleted": true,
"confirmed": false}`.

**Why:** ordering, not error handling, is what makes this safe. Deleting the object first left
exactly one bad outcome available — a live metadata row pointing at bytes that were gone — and no
amount of checking the finalization result could undo it, because by then the object was already
destroyed. Claiming first inverts which side can be wrong: the attachment is deleted the moment the
claim commits, and every later failure leaves at worst an orphaned object, which is recoverable and
which the cron sweep now finishes on its own.

That is also why a failed confirmation is not an error status. By the time it runs, the metadata
says deleted and the bytes are gone — the attachment really is deleted, and telling the client
otherwise would be the false answer. Two callers act on that status and both would act wrongly:
`gcAttachmentsAfterNoteDelete` would keep retrying a completed delete forever, and
`deleteAllSupabaseCloudData` would raise `CloudWipeIncompleteError`, telling the user their data
survived when it did not. The missing stamp is reported in the body for anyone who wants it, and
the sweeper picks the row up from its unconfirmed claim.

**Why a separate `delete_claimed_at` rather than reusing `purge_claimed_at`:** they grant different
things. `purge_claimed_at` is the sweeper's permission to *remove the metadata row*, and
`purge_orphaned_deleted_attachment` acts on it directly; an attachment deleted from a live note
must keep its row so clients still see the deletion and drop their local copy. Overloading one
column would have let the orphan purge delete metadata it was never meant to touch — the existing
test `an unclaimed attachment cannot be purged` catches exactly that.

**Cost to reverse:** the columns are additive and the RPCs are additive; reverting the Worker to
the old order would compile against the old RPCs, which still exist. What cannot be reverted
cheaply is the deployment order: the schema must ship before the Worker, because a Worker calling
an RPC its database does not have answers 503 rather than guessing.

**Amended after review** — the decision above was enforced in only one of the two directions.
`restore_note` respected the claim; `finalize_note_attachment_put` did not, and its
`ON CONFLICT DO UPDATE SET deleted_at = NULL` revived claimed rows both sequentially and when a
DELETE claim raced a PUT. The invariant is now **terminal for the identity, not just for restore**:
a claimed attachment id can never be finalized live again.

Three deliberate choices in that fix:

- **A CHECK constraint, not just a guard in the finalizer.** `register_note_attachment` still
  carries the same reviving `ON CONFLICT` and is out of reach only because its grants were revoked;
  a constraint means no function, present or future, can produce the forbidden state. The
  constraint deliberately covers only `delete_claimed_at` and `purge_claimed_at` — the two states a
  claim-holder acts on — so that `restore_note` can never be turned into an error by a row it
  would otherwise simply skip. `object_deleted_at` is treated as terminal in the function guards
  instead, defensively.
- **Refused as a value (`reason: 'terminally_deleted'`), not an exception.** By the time
  finalization runs the Worker has written bytes, and it may only delete them again on an answer
  that cannot mean anything else. An exception, a timeout, and an unreachable database are
  indistinguishable to the caller, and one of them means a live attachment still needs those bytes.
- **Not clearing the claim columns during a PUT.** That was the other way to make the conflict go
  away, and it would let one request resurrect an object another request has already been
  authorized to destroy.

**Cost to reverse:** the constraint would have to be dropped before the old finalizer could be
restored, and any database that has run this migration may hold rows the repair pass re-marked as
deleted. Those rows were already inconsistent — their bytes were claimed for destruction — so the
repair is not information that can be recovered by reverting.


---

## D21 — Cross-client formats are pinned by a directory of JSON, not by generated code.

**Decided:** `contracts/` holds canonical JSON fixtures. The Kotlin suite and the TypeScript suite
each read the same files and assert against them. No schema language, no code generation, no
build step.

**Why:** the two P1 findings in [`AUDIT_2026.md`](AUDIT_2026.md) were both drift between two
implementations of one format — a label id typed `Long` on one side and a slug on the other, and
an empty-cloud guard that one client had already got right. Nothing in the repository could have
caught either, because nothing compared the two.

A schema language would express the *shape* and still miss what actually broke: the **defaults**.
`contracts/cloud/note-row-sparse.json` pins what each client falls back to for an absent field,
which is not a type question and is exactly the drift that stays invisible until a note comes back
the wrong colour. A fixture pins the shape, the defaults, and the coercions in one artefact a
maintainer can read.

Code generation was rejected for the reason the brief that prompted this states plainly: a
directory of canonical JSON plus a test on each side is sufficient, and a generation platform is a
second thing to maintain in exchange for guarantees these two clients do not need. The clients are
hand-written on both sides and will stay that way.

**Consequence to remember:** changing a fixture *is* changing the wire format. Both suites must be
updated in the same change, and a field that older data may not carry needs a default that agrees
on both sides — which is the whole point.

**Cost to reverse:** none. Deleting the directory deletes the tests that read it. Nothing in
production depends on it.

---

## D22 — The backup bundle wraps the v3 document verbatim rather than replacing it.

**Decided:** `.nlkbak` is a ZIP whose `manifest.json` carries a field `backup` holding a **v3
backup document, byte-for-byte as the JSON exporter writes it**, alongside an `attachments` index
and `media/<attachmentId>` entries.

**Why:** the alternative — a v4 note format that supersedes v3 — buys nothing and costs three
things. It needs a second note parser, which is a second place for the drift D21 exists to prevent.
It makes the new format a one-way door for anyone on an older build. And it entangles "we can now
carry images" with "we changed how notes are written", which are unrelated changes that would then
have to be reasoned about together forever.

Wrapping gets the opposite of all three. Import hands `backup` to the **unchanged** v3 importer, so
every cap, coercion and validation it already performs applies to a bundle without being restated.
A user with only an older build can rename the file to `.zip`, open it, and lift the JSON out —
which is also why the manifest is pretty-printed. And attachments stay strictly additive: they can
fail, be dropped, or be absent, and the notes still import.

**What this made possible early, and is the reason it was worth doing this way:** before Kotlin
had a ZIP reader, `NoteBackupImporter` could still recover notes from a bundle by recognising the
wrapper via `formatVersion` and unwrapping it. A superseding format would have left those users
with a file their app could say nothing about. Archive I/O has since landed on Android and Desktop
(`BackupBundleTransfer`); the wrapper decision still stands.

**Cost to reverse:** low while `formatVersion` is 4 and nothing has shipped a v5. The wrapper is
one field; a future format that genuinely needs to change how notes are written can raise
`formatVersion` and keep `backup` as the compatibility path.

**Trade accepted:** the manifest repeats note data that a purpose-built format would store once.
Notes are small text; the images beside them are three orders of magnitude larger, and entries are
stored uncompressed anyway. The duplication is not measurable.

---

## D23 — Diagnostics redaction throws instead of scrubbing.

**Decided:** `assertNoSensitiveValues` runs over the *rendered* report and raises if it finds a
token, a JWT, an email, a raw identifier, or a storage-path prefix. It does not remove them.

**Why:** scrubbing makes the symptom disappear and leaves the cause in place. The field that leaked
is still being collected, still being rendered, and the next field added beside it is the one
nobody checks. A throw fails a test in CI, on a report that is small and entirely under this
repository's control, which is an affordable place to be strict.

Checking the rendered text rather than field by field is the other half: a nested object added
later is covered without anyone remembering to extend a list of property paths.

**Related:** sync failures are recorded as a category, never a message. `apply_note_change`'s
conflict error embeds the remote note's **title**, so a report that carried error strings would
carry note content — a test asserts that a conflict over a note called "Divorce paperwork"
produces `conflict` and nothing else.

**Cost to reverse:** trivial, and would be a mistake.

---

## D24 — A picked calendar date is converted to an instant in UTC first, then in the local zone.

**Decided:** `ReminderTime.exactReminder` reads the civil date out of Material3's
`selectedDateMillis` **in UTC**, then hands that year/month/day to
`DateUtils.startOfDay(year, month, day)` and `combineDateAndTime`.

**Why:** `DatePickerState.selectedDateMillis` is midnight **UTC** on the selected civil date — that
is the picker's documented contract, not an accident. Passing it to a local-calendar conversion
reads it as a local instant, and for anyone west of UTC `2026-07-08T00:00Z` is the evening of
July 7 locally. The reminder then lands a day early, for half the world, silently.

Recovering the civil date in UTC is exact precisely because the value is UTC midnight by contract —
no zone is involved, so the arithmetic cannot be wrong. Only after that does the platform decide
where local midnight on that date falls, using the two functions [`F25`](FINDINGS.md) already made
correct for typed search dates.

This is the third time this project has met the same bug (F25, then the web reminder prefill in
[`AUDIT_2026.md`](AUDIT_2026.md) A-3, now this). The rule worth keeping: **a civil date and an
instant are different types, and every conversion between them names a zone.**

**Cost to reverse:** none, and reversing it re-creates a day-boundary error that no test in a
UTC+0 CI runner would ever show.

**Consequence to remember:** the tests run in `Pacific/Kiritimati` (UTC+14) and `Pacific/Niue`
(UTC−11) deliberately. A CI machine on UTC proves nothing about this code.

---

## D25 — Desktop notes-DB encryption uses sqlite-jdbc-crypt; guests encrypt like Android.

**Decided:** Desktop Room encryption uses **`sqlite-jdbc-crypt`** (SQLite3 Multiple Ciphers) with
`cipher=sqlcipher`, behind a custom Room `SQLiteDriver` adapter. The passphrase is 32 random bytes
sealed with DPAPI under dedicated entropy (`com.aus.notelikeus/notes-db-key/v1`), never the session
or attachment entropies. **Guest mode encrypts the same way signed-in accounts do** — matching
Android. Key loss for guests is unrecoverable except via a prior plaintext export; signed-in users
re-sync from the cloud. Default on for Windows; Linux/mac Desktop CI keeps `BundledSQLiteDriver`
(opt out with `notelikeus.desktop.jdbcSqlite=false`).

**Why:** `BundledSQLiteDriver` and `sqlcipher-android` do not give a JVM encrypted SQLite path.
Shipping a second native SQLite is unavoidable; Multiple Ciphers' JDBC jar is the least custom
distribution. Encrypting guests avoids a dual-format trap (plaintext guest DB + encrypted signed-in
DB) that would complicate migration and leak notes on disk for the mode most likely to lack a
cloud copy *until* the user exports — which is already the recovery story.

**Cost to reverse:** high once encrypted files ship; the key manager alone (slice 1) is cheap to
drop. Reversing the guest policy after encryption would require a decrypt-and-rewrite path.

---

## D26 — Small controls grow a hit area, not a box. The swatches are the exception, and why.

**Decided:** A control that has to stay visually small gets a **44px hit area** through the shared
`.tap-target` interaction state (a pseudo-element), and **keeps its visual size**. The mechanism
lives in `globals.css` beside `.filter-chip`, which is where this system already sets `min-h-11`
for the same reason. The colour swatches are deliberately exempt: they stay 28px with an 8px gap,
clearing WCAG 2.5.8's 24px minimum but not 44px.

**Why:** A target-size guideline is about what a finger can hit, not about how large the ink is.
Growing the box is the wrong fix wherever the box's size is load-bearing — the chrome's icon buttons
sit in a 56px bar, and the editor's `+ Add checklist` is a 20px text button that would break the
reading rhythm at 44px. Measured at 390px before the change: one control below the 24px minimum
(`+ Add checklist`, 103×20), 15 controls under 44px on the notes screen and 23 in the editor. After:
every `.tap-target` reports a 44×44 hit area, and a click 8px above the 20px button's box activates
it.

**The swatch exception, stated rather than hidden:** a square expansion would make adjacent 28px
swatches eight pixels apart fight over the same pixels, so the winner would be paint order and taps
would land on whichever swatch happened to paint last. Leaving them at 28px keeps taps predictable
and clears AA. Reaching 44px there is a layout decision — more space between swatches, or a colour
sheet — not a token one, and it is recorded in `UI_UX_AUDIT.md` as open.

**Cost to reverse:** low on web — it is one component class and six call sites.

**Amended — the Android claim in the original text was wrong. This decision was written from a
web-side assumption and never checked against the Compose source; it is now checked.** The Android
client does **not** have the same gap: `Size.touchTarget = 48.dp` exists in `theme/Spacing.kt`, cites
WCAG 2.5.8 in its own comment, and is **applied in eight places** — `NoteColorSwatch` (as the hit area
around a 26dp painted circle, which is this decision's own pattern), `NoteCard`, `ChecklistUI`,
`EditorBottomSheet`, `ThemePicker` and `MainDrawerContent`. Nothing in the Compose UI sets a target
below it. The original text said "the same treatment has not been applied there"; that was untrue.

**Consequence to remember:** `.tap-target` must not be used where a 44px square would overlap a
neighbour's. Measure the gap first — that is exactly why the swatches were left alone.

---

## D27 — `googleid` stays at 1.2.0 and `composeAdaptive` below 1.3, because each needs a newer toolchain than this repo has.

**Decided:** Two Dependabot proposals are held, each for a reason that was reproduced, not assumed:

- **`googleid` >= 1.2.1** (Dependabot's #274).
- **`org.jetbrains.compose.material3.adaptive:*` >= 1.2** (Dependabot's #282, which asked for 1.3.0).

Both are `ignore` entries in `.github/dependabot.yml` with the reason beside them, so the proposals stop
returning every week to be re-diagnosed from a red check.

**Why:**

*`googleid` 1.2.1.* It is compiled with Kotlin **2.4.0** metadata; this build's compiler reports 2.2.0, and a
Kotlin compiler reads metadata at most one minor version ahead of itself (up to 2.3). With the checksums added (so Gradle's dependency verification is
satisfied) it fails at compile time:

```
GoogleSignInHelper.kt:47: Class 'GetGoogleIdOption' was compiled with an incompatible version of Kotlin.
The actual metadata version is 2.4.0, but the compiler version 2.2.0 can read ...
```

The compiler suggests `-Xskip-metadata-version-check`. That was not taken: it silences the check without
making the classes readable, and this is the Google sign-in path, where a miscompile would show up at
runtime, not in CI.

*`composeAdaptive` 1.3.0.* The Android compile succeeds, but **59 of 742** desktop tests fail, every Compose
UI test in the project, with

```
NoSuchFieldError: androidx.compose.ui.platform.PlatformContext does not have member field 'Companion'
```

which is the same signature recorded for the Koin 4.2 hold: the newer library depends on a Compose UI newer
than the Compose Multiplatform 1.8.x this app is built on, and the two disagree at runtime. Verified on
2026-10-10 by bumping it and running `:composeApp:desktopTest`.

*`composeAdaptive` 1.2.0 is held too, and this record first said it was not.* That was wrong. The first check
was that 1.2.0 builds and all 742 desktop tests pass, and it does. But those are the checks D18 says cannot
catch this hazard. D18's own check is to resolve `desktopRuntimeClasspath` and confirm the Compose libraries
agree. Resolved side by side:

| desktop classpath | adaptive 1.1.2 (`main`) | adaptive 1.2.0 |
|---|---|---|
| `ui`, `foundation`, `animation` | 1.8.2 | **1.9.0** |
| `material3`, `material`, `ripple` | 1.8.2 | 1.8.2 |

So 1.2.0 splits the desktop UI stack across two Compose minor versions, with the core at 1.9.0 and Material
still on 1.8.2. It also pulls `lifecycle` 2.9.4 and `window` 1.4.0. Nothing in CI would catch that, so it is
held with the rest. (The first version of this entry and its `dependabot.yml` comment let 1.2.0 through;
corrected the same day, before Dependabot proposed it.)

**Cost to reverse:** low to remove, high to satisfy. Deleting the two entries is a one-line change each; the
real cost is the toolchain move they wait for. Both come out when Kotlin and Compose Multiplatform move off
2.1/1.8.x, which is the same trigger as D18's lifecycle entry and the Koin one.

---

## D28 — `navigation-compose` stays on 2.9.x, because 2.10 moves the whole desktop Compose stack, skiko included.

**Decided:** Dependabot's #298 (`navigation-compose` 2.9.0-beta03 to 2.10.0-rc01) is not taken, and
`org.jetbrains.androidx.navigation:*` **>= 2.10** is an `ignore` entry in `.github/dependabot.yml`. Patches
on the 2.9.x line still come through.

**Why:** `libs.versions.toml` already says the Compose-related versions "must stay on the same Compose
Multiplatform line… bump together or not at all", and `dependabot.yml` already holds `lifecycle` >= 2.10
for the same reason. Navigation 2.10 depends on that lifecycle line. Resolving `desktopRuntimeClasspath`
side by side on 2026-10-10, as D18 prescribes:

| desktop classpath | navigation 2.9.0-beta03 (`main`) | navigation 2.10.0-rc01 |
|---|---|---|
| `lifecycle-*-compose` | 2.9.6 | **2.11.0** |
| Compose `ui`, `foundation`, `animation`, `runtime` | 1.8.2 (runtime 1.9.3) | **1.11.0** |
| `skiko-awt` | 0.9.4.2 | **0.144.6** |
| `material3` | 1.8.2 | 1.8.2 |

The skiko row is the one that matters. The catalog records that a skiko which does not match the CMP plugin's
native binary kills the packaged desktop app at startup with `UnsatisfiedLinkError(RenderNodeContext_nMake)`.
It is also a release candidate, not a stable release. This was verified by resolving the classpath; I did not
run the packaged desktop app.

**Cost to reverse:** low to remove, high to satisfy: the same toolchain move as D18, D27 and the Koin hold.
It comes out with them when Compose Multiplatform moves off 1.8.x.

---

## D29 — Sign-in is by emailed one-time code. Google sign-in is removed.

**Decided:** Every client signs in with a Supabase Auth email one-time code: the user types an email
address, Supabase emails a 6-digit code, the user types it in. On Android and desktop that is
`POST /auth/v1/otp` with `create_user: true` (so the first sign-in creates the account; there is no
separate sign-up) and then `POST /auth/v1/verify` with `type: email`. Google sign-in is gone from every
client and the Google provider is off in `supabase/config.toml`. The debug-only email/password test
login stays, because the tests and local development use it.

With Google went everything that only existed for it: Credential Manager, `googleid` and
`play-services-base` on Android (and `ForegroundActivityTracker`, which only lent Credential Manager an
Activity), the desktop loopback OAuth flow with its client secret, the `generateDesktopSecrets` build
step, the `jdk.httpserver` module in the jlink image, and D27's `googleid` hold. `isGoogleAccount` was
renamed `isSignedIn`, which is what it always meant: "there is a Supabase session".

**Why:** one sign-in path on three platforms instead of three. Google sign-in needed a different
mechanism on each (Credential Manager, a desktop loopback redirect with a shipped client secret,
`signInWithOAuth` on the web), each with its own failure modes — no Play Services, a cancelled sheet,
`Bad ID token` from a nonce mismatch, a missing JDK module that killed the packaged desktop app — and a
dependency (`googleid`) that was already blocking a toolchain-bound upgrade. An email code needs nothing
from the platform but a text field, and keeps the app free of third-party identity SDKs.

**Consequences to remember:**

- An account is an email address. GoTrue looks the user up by email, so someone who signed in with
  Google before gets the same Supabase user, and the same notes, back by entering that Google
  account's address. Worth checking once against the hosted project before relying on it.
- The hosted project must have custom SMTP and a raised `email_sent` rate limit: every sign-in is an
  email, and the built-in sender allows only a handful an hour. Its Magic Link and Confirm signup
  templates must send `{{ .Token }}`, not a link (local copies in `supabase/templates/`).
- The code length is fixed at 6 in the clients (`EMAIL_CODE_LENGTH`), matching `otp_length`; change
  both together.

**Cost to reverse:** medium. The removed code is in git history, but bringing Google back means
re-adding the per-platform helpers, the desktop client secret and the Android dependencies.

## D30 — Turnstile CAPTCHA guards the sign-in code email. Native apps get the token from a hosted page.

**Decided:** Every `POST /auth/v1/otp` carries a Cloudflare Turnstile token, and the hosted project
refuses one without it (`security_captcha_enabled`, provider `turnstile`). That lets the project-wide
email limit go above 30 an hour, which anyone could otherwise spend on random addresses to lock every
user out (audit S-02).

- **Web:** the sign-in screen renders Turnstile (`TurnstileWidget`) when the build has
  `VITE_TURNSTILE_SITE_KEY`, and passes the token to `signInWithOtp` as `captchaToken`. A token is
  single-use, so the widget runs a fresh check after every request, resends included. The CSP allows
  `https://challenges.cloudflare.com` for `script-src` and `frame-src` only.
- **Android and desktop** have no Turnstile SDK. Both open the web app's challenge page,
  `web/captcha.html` (a second Vite entry, so it gets the same site key), set by
  `NOTELIKEUS_CAPTCHA_PAGE_URL`. The page sends the token back and the app puts it in the `/otp` body
  as `gotrue_meta_security.captcha_token`:
  - Android: `CaptchaActivity` shows the page in a WebView with `?return=app&state=…`. The page
    navigates to `notelikeus-captcha://token?state=…&token=…`. The top frame cannot leave the page's
    origin, only Turnstile may load in a subframe, and JavaScript is on only while the top frame is
    the page's origin (`CaptchaNavigationPolicy`).
  - Desktop: `LoopbackCaptchaTokenProvider` listens on `127.0.0.1` on a port the OS picks, opens the
    page in the system browser with `?port=…&state=…`, and takes one request to `/`. The state must
    match, and it gives up after 5 minutes. This brings `jdk.httpserver` back into the jlink image
    (D29 removed it), and Desktop CI checks it is in the runtime.
  - The page builds the return address from a fixed host (`127.0.0.1`, a port from 1024 to 65535) or
    the fixed scheme. Nothing taken from the query names a host, so the page is not an open redirect.
- **Local stack:** `[auth.captcha]` stays off in `supabase/config.toml`. A build without the site key
  or the page URL sends no token, so tests, e2e and debug builds are unchanged. Release builds
  (`verifyReleaseBackendConfig`) refuse to build without the page URL.
- **Switching it on** is an explicit `enable_captcha` input on the Supabase Auth Config workflow,
  default off. It also needs the `TURNSTILE_SECRET_KEY` secret and custom SMTP. It raises
  `rate_limit_email_sent` to `email_limit_per_hour` (default 100). A run without it leaves the
  hosted CAPTCHA setting and email limit as they are (audit T-02).

**Why not a Worker that fronts `/otp`:** desktop still could not produce a Turnstile token for the
Worker to check. The endpoint would either skip CAPTCHA for desktop, an unguarded side door to the
same email budget, or need the `service_role` key in a public endpoint to get past GoTrue's own check.
With the hosted page, all three clients pass the same check that GoTrue verifies itself, and the
Worker does not change.

**Consequences to remember:**

- Turning CAPTCHA on stops code requests from every installed Android and desktop build older than
  this decision. Ship web, Android and desktop with CAPTCHA first, then tick `enable_captcha`.
- Native sign-in now depends on the web app being up: the challenge page is served from Pages.
- The Turnstile site's allowed hostnames must include the Pages host (and `localhost` only if the
  page is tested locally). The site key is public; the secret lives only in the
  `TURNSTILE_SECRET_KEY` GitHub secret and the hosted auth config.
- An unticked rerun of the workflow leaves the CAPTCHA setting alone but resets the email limit to
  30. Tick `enable_captcha` on every run after the switch-over.

**Cost to reverse:** low. Turn CAPTCHA off in the dashboard (Authentication > Attack Protection).
The clients keep working: GoTrue ignores a token it does not ask for, and a build without the site key
or page URL sends none.

## D31 — Clients move to Supabase's publishable key, so the legacy JWT keys can be switched off.

**Decided:** every client and every check accepts a publishable key (`sb_publishable_…`) as well
as the legacy anon JWT (`eyJ…`) in the existing `VITE_SUPABASE_ANON_KEY` /
`NOTELIKEUS_SUPABASE_ANON_KEY` slot. Once installs carry the publishable key, the owner disables the
project's legacy API keys. That is the only way to kill the legacy `service_role` JWT, which was
briefly exposed on 2026-09-04: Supabase cannot revoke it alone. Disabling legacy keys, or rotating
the legacy JWT secret, also kills the legacy anon key that installed apps still send.

- **Accepted as a client key:** `sb_publishable_` followed by at least one character, or a value
  starting `eyJ`. **Refused:** any other `sb_…` value (secret API keys) and a legacy JWT whose
  payload claims `role: service_role`. The same rule is in `isBrowserSafeSupabaseKey` (web),
  `clientKeyProblem` in `composeApp/build.gradle.kts` (`verifyReleaseBackendConfig`),
  `clientKeyProblem` in `scripts/ops/write-kotlin-staging-properties.mjs` (also used by
  `deploy-staging-pages.mjs`), and the key check in `attachments-worker.yml`. The JWT payload is
  read, never verified: the check only stops a backend secret from being shipped by mistake.
- **Headers:** a publishable key is not a JWT. Supabase wants it in `apikey` only, never in
  `Authorization: Bearer`. The Kotlin auth calls (`supabaseAuthPost`, which carry no user session)
  send `Authorization: Bearer <key>` only for the legacy JWT (`clientKeyBearer`). RPC calls and the
  Worker always send the user's own access token as the bearer and the client key as `apikey`, so
  they need no change. supabase-js 2.117 handles both key kinds itself.
- **Not affected:** Realtime (the web subscribes after sign-in, with the user's token; Supabase's
  24-hour limit applies only to connections with no user), Storage (attachments live in R2 behind
  the Worker, not Supabase Storage), the CSP (it lists hosts, not keys), and the Worker's
  `auth.ts`, which forwards `SUPABASE_ANON_KEY` as `apikey` next to the caller's bearer. The
  Worker's cron already uses an `sb_secret_` key (2026-10-21).
- **Names stay.** The GitHub secret, the Vite variable, the Gradle property and the Worker secret
  keep their `ANON_KEY` names. Renaming them would touch five workflows and every developer's
  `local.properties` without changing what any of them holds.
- **`setup-staging.sh`** now prefers the project's publishable key from the Management API and
  falls back to the legacy anon JWT, so a rerun after step 1 below writes the publishable key into
  `web/.env.staging` and the Worker secret.
- **Local stack:** the `supabase start` demo anon JWT stays the default for dev, tests and e2e.
  Disabling legacy keys on the hosted project does not touch it.

**Rollout (owner steps).** Staging and production are the same project, `ddxmubeaeeomureolvbu`, so
each step is live for real users. Steps 1 to 4 change nothing for installed apps: legacy and new
keys work side by side until step 6. Times are German local time; summer time ends on 25 October
2026, so after that it is CET (UTC+1).

1. **Create the publishable key.** Supabase dashboard → Project Settings → API Keys → create a
   publishable key (the project may already show a `default` one). Copy it. It is public, like the
   anon key.
2. **Swap the secret.** In GitHub → Settings → Secrets and variables → Actions, set
   `VITE_SUPABASE_ANON_KEY` to the `sb_publishable_…` value, and `STAGING_VITE_SUPABASE_ANON_KEY` too
   if it exists. Update your own `web/.env.staging` and `local.properties`
   (`npm run kotlin:staging-properties`).
3. **Web and Worker.** Production Pages deploys only when Web CI passes on a push to `main`,
   for the tip commit; a manual Cloudflare Pages CI run builds a preview only. So rerun the latest
   Web CI push run on `main` (or push a `web/` change) and approve the `production` deployment.
   Then dispatch Attachments Worker CI with the inputs of its last deploy (2026-10-21:
   `notelikeus-attachments`, bucket `notelikeus-attachments-dev`, 600 per 60 s) and approve it, so
   its `SUPABASE_ANON_KEY` secret is the new key. Check the live bundle's `client-*.js` no longer
   holds an `eyJ…` key.
   **Before dispatching:** the run also re-uploads `SUPABASE_SERVICE_ROLE_KEY` from the GitHub
   secret of that name, overwriting any key set with `wrangler secret put`. Make sure the GitHub
   secret holds the Worker's `sb_secret_` key first. On 2026-10-21 it did not, and the dispatch put
   the older key back until the owner set both again. Check: sign in on the web, open a note with an attachment, and in devtools
   the requests to `*.supabase.co` carry `apikey: sb_publishable_…`.
4. **Ship a release.** Tag the next release (`v*`) with this change in it, and dispatch Desktop CI
   with that tag for the MSI. The AAB and MSI builds read the swapped secret, and `verifyReleaseBackendConfig` accepts it. Check on one
   device each: sign in with an emailed code, then edit a note on one client and watch it sync to
   another.
5. **Wait for adoption.** As with CAPTCHA (D30), the switch-off is what strands old installs, so
   it waits for them. It is harsher this time: old installs stop *syncing* entirely, not only stop
   requesting codes. Wait until the Play Console shows nearly all active installs on the new release
   (and desktop users have had the MSI), and at least 14 days after it reached Play production. In
   Supabase's Logs Explorer the API gateway logs show which key each request carried; wait until
   legacy-key requests have dropped to a trickle. Web tabs pick up the new bundle on their next load.
6. **Disable legacy keys.** Dashboard → Project Settings → API Keys → Legacy API keys → disable.
   Pick a weekday morning, for example 10:00 CET, and watch the logs and the clients for an hour.
   The exposed `service_role` JWT, and the legacy anon key, stop working from that moment.
   Disabling is reversible: if something important breaks, re-enable, fix it, and try again. Record
   the date here and in the audit.
7. **Optional, later:** to make it permanent rather than a switch, move the project to JWT signing
   keys and revoke the legacy JWT secret. That also ends every session signed with the old secret,
   so every user signs in again once. Do it only after step 6 has held for a while.

**Consequences to remember:**

- Do not reject the legacy anon JWT in code until step 6 is done: until then, a rebuild without
  the new secret would otherwise fail.
- After step 6, a build that still carries an `eyJ…` key builds but cannot sync. Removing the
  `eyJ` branch from the checks is then a small follow-up.
- Re-enabling legacy keys also revives the exposed `service_role` JWT. Treat step 6 as done only
  while they stay off.

**Cost to reverse:** low until step 6: set the secret back to the anon JWT and redeploy; the code
accepts both. After step 6, re-enabling legacy keys in the dashboard restores old installs at once,
at the price of the `service_role` exposure coming back.

---

## D32 — Compose Multiplatform moves to 1.12.2 in one jump, and the version check becomes a build task.

**Decided:** `compose-multiplatform` goes from 1.8.2 to 1.12.2 together with the libraries its
release notes pair with it: Material3 `1.12.0-alpha03`, adaptive 1.3.0, lifecycle 2.11.0, navigation
2.10.0. Koin goes to 4.2.2. Kotlin moved to 2.4.21 first, on its own. The Dependabot holds from D16,
D18, D27 and D28 are removed, and `:composeApp:verifyComposeLine` replaces them.

**Why one jump.** Every hold recorded the same failure: a library asking for a newer Compose than
the plugin ships wins conflict resolution for the modules it names, and the desktop stack splits.
The held libraries ask for Compose 1.9.3 (lifecycle 2.11.0), 1.10.0 (adaptive 1.3.0), 1.10.2
(Koin 4.2.2) and 1.11.0 (navigation 2.10.0). A plugin at 1.12.2 is newer than all of them, so the
plugin's version wins everywhere. Stopping at 1.9 or 1.10 on the way would have recreated the split
at each step.

Resolved `desktopRuntimeClasspath` after the move: runtime, ui, foundation, animation and desktop
all at 1.12.2, skiko at 0.150.2 only, and no `ui-text-jvmstubs`.

**Material3 is an alpha.** JetBrains versions Material3 separately since 1.9, and its only stable
release is 1.9.0, built against Compose 1.9.1. The version paired with 1.12.2 is
`1.12.0-alpha03`, and it is what `compose.material3` resolves to. Taken because matching versions is
the point of the move, and D16's worry was exactly a Material3 built against an older core. The
cost is an alpha-labelled library in a release build.

**The check is a task now.** D18 ends on "the only test that would have caught it was running the
artifact", and its check — resolve the classpath and compare — was run by hand each time.
`verifyComposeLine` does it on every `desktopTest`: it fails if any runtime, ui, foundation,
animation or desktop module is not on the plugin's version, or if two skiko versions resolve. It was
tried against a deliberately split stack (plugin put back to 1.8.2 with the new libraries) and
failed, listing the modules.

**What was verified, and what was not.** No production source changed. Locally on Windows: 1003
desktop tests, 776 shared Android unit tests and 27 app unit tests pass, both Android builds and
the desktop app image build, and detekt passes. One test needed a change: `DrawerCollapseChevronTest`
reads the chevron from a captured image by brightness, and the capture now carries alpha — glyph and
backdrop are the same colour at different opacity — so it found no glyph. It compares opacity too
now. Not done here: launching the packaged app (CI's `package` job does) and a hand pass over the
Material3 surfaces on a device and on Windows.

**Cost to reverse:** one catalog change back, plus restoring the holds from this file's history.

**Update (2026-12-20, audit ARCH-05).** Dependabot commit `a999e15b` (2026-12-14, PR #598) bumped
only `compose-multiplatform` from 1.12.2 to 1.13.0, alongside the `compileSdkMinor = 1` change and
new verification-metadata pins. It left `composeMaterial3` at `1.12.0-alpha03` and `composeAdaptive`
at `1.3.0`. Two claims above are wrong against the resolved graph:

- `compose.material3` does not resolve to the catalog's `composeMaterial3` value. The Compose Gradle
  plugin 1.13.0 hardcodes `org.jetbrains.compose.material3:material3:1.9.0` (the 1.12.2 plugin did
  the same). The effective `1.12.0-alpha03` comes from the explicit
  `libs.compose.material3.windowSizeClass` pin, whose constraint lifts `material3` to
  `1.12.0-alpha03`.
- The CMP 1.13.0 release notes pair Material3 **1.13.0** (Jetpack Material3 1.5.0) and Material3
  Adaptive **1.4.0-alpha01**, not `1.12.0-alpha03` / `1.3.0`. Lifecycle 2.11.0 and Navigation
  2.10.0 do match the 1.13.0 notes.

Evidence on this branch (Linux, JDK 21, offline):
`./gradlew --offline :composeApp:dependencies --configuration desktopRuntimeClasspath` resolves
Compose runtime/ui/foundation/animation/desktop 1.13.0, material3 1.12.0-alpha03 (requested as
1.9.0 from the plugin, lifted by window-size-class), adaptive 1.3.0, lifecycle 2.11.0, navigation
2.10.0, skiko 0.156.1 only, and no `ui-text-jvmstubs`; `:composeApp:verifyComposeLine` passes. The
current graph is internally consistent, but it is not the 1.13.0 release-notes pair.

No dependency version changed in the Phase 2 audit pass: the 1.13.0 Material3/adaptive artifacts
are not in the offline cache and have no checksums in `gradle/verification-metadata.xml`. The
catalog and `.github/dependabot.yml` comments now state the observed resolution and the pending
move. Follow-up: bump `composeMaterial3` to 1.13.0 and `composeAdaptive` to 1.4.0-alpha01 together
with `compose-multiplatform` (and regenerate the matching verification-metadata pins), then rerun
the resolved graph, `verifyComposeLine`, and the desktop and Android test matrices.

## Proposed — Place attachments between paragraphs without changing the note body format

The first version places a picture between text blocks. The Markdown body stays a string, and the
existing attachment IDs, Worker upload, and note commit remain the source of membership. Store the
position separately from both the image bytes and Markdown. A placement names the owning note and
an existing attachment ID, carries the SHA-256 of the exact UTF-8 body, and records a Unicode scalar
offset at a block boundary and an ordinal for pictures at that boundary. Use attachment ID to break
ordinal ties deterministically. A checklist keeps the attachment strip until it has an explicit placement
model of its own.

**Editing and older clients.** An editor resolves each valid placement to a local document position,
maps that position through insertions and deletions, then writes a new offset and digest in the same
save as the new body. Deleting a placement returns the picture to the attachment strip. The existing
Remove image action remains the operation that deletes an attachment. Validate boundaries against
the serialized Markdown, including fenced code, CRLF, and non-BMP text. When a reader lacks placement
support or finds a digest mismatch, missing attachment, or invalid boundary, it shows the image in
the strip. An older client can keep editing the body and managing attachments. A text change from
that client makes incompatible placements fall back to the strip, while a metadata-only edit leaves
the body digest valid. Avoid inserting Markdown image URLs or private object keys into the body.

**Sync and rollout.** Add an owner-scoped placement store and a versioned mutation with an explicit
capability. Commit new placements with the same note revision check and attachment commitment
transaction used for the body. An omitted placement payload preserves prior metadata. An explicit
empty list clears it. Validate that every referenced attachment belongs to the note and is being
committed in that transaction or was already committed. Attachment removal and account deletion
remove their placement rows with the existing owner and note checks. Include placements in the
encrypted local state and pending edit so retries preserve one logical result. Roll out reading and
fallback first, then enable placement editing once the server and all three maintained readers have
fixture coverage. On a conflict copy, remap both the note and copied attachment IDs and retain only
placements matching the copied body. Existing clients continue to sync through their current RPCs.

**Backup compatibility.** Keep v3 notes-only JSON unchanged. Put optional placement metadata in the
v4 attachment entries. Older web, Rust, and Kotlin readers can keep using the attachment fields they
already read. Verify that with the oldest supported builds before writing the field. During import,
apply placements only after the body and image pass validation and their IDs have been remapped.
Show skipped images or placements in the result, and keep the rest of the note usable. Add shared
fixtures for repeated import, old-client saves, offline edits, lost upload replies, concurrent text
and placement changes, and complete versus partial backups. Include Unicode offsets, duplicate
positions, paragraph deletion, a missing image, and a client without the new capability.

The shared `contracts/backup/v4-positioned-image.nlkbak` fixture exercises the additive field on
the current web, Kotlin, and Rust readers. Its body has an emoji before the anchor to distinguish
Unicode scalar offsets from UTF-16 code units and UTF-8 byte offsets.

The web guest editor now supports placing and removing image positions between text blocks. It
stores the position and body digest in the encrypted note payload and carries valid positions
through complete v4 backup export and guest import. If an edit removes the boundary, the image
returns to the strip and undo can recover its position. Signed-in web imports currently restore
the image into the strip. Android and Windows store matching positions from v4 imports and carry
them through v4 re-export with newly assigned IDs. Windows shows positioned pictures in Read mode.
Guest users place pictures from the attachment strip in Edit mode using the text cursor, and can
move them back to the strip from Read mode. The Markdown source input stays intact. When a text
edit removes an anchor, its image returns to the strip. Android uses the same Read and Edit flow
for text notes. Its reader uses the existing Markdown rendering and attachment viewer.

Signed-in placement sync is implemented via `20261124000000_attachment_placements.sql`:
`note_attachments.placement` stores optional JSONB placement metadata, `get_sync_generation`
advertises `attachment_placements: true`, `list_user_attachments` returns each committed row's
`placement`, and `apply_note_change_with_placements` commits note changes, attachment promotion,
and validated placements in a single transaction. Web, Rust, and Kotlin call
`apply_note_change_with_placements` when committing notes with uploaded (`r2:`) attachments and
fall back to `apply_note_change` on `PGRST202` against older servers; older clients continue
calling `apply_note_change` without disruption.

---

## D33 — The legacy Kotlin/Compose Windows desktop app is frozen, and Phase 4 did not remove it

**Decided:** keep the legacy Compose Desktop target frozen and unsupported (ARCH-01); the native
Rust client is the supported Windows app. Phase 4 did not remove the target, its tests or its CI
checks. The current Compose/Material3 pairing remains recorded as a known mismatch (ARCH-05,
decision D27/D32) and no dependency silent bump was made.

**Why:** removing the target requires a coordinated required-check/branch-protection change and a
test-relocation plan; it is owner-gated. The Phase 4 prompt did not authorize legacy desktop removal
or release-policy changes.

**Cost to reverse:** low for the freeze itself (re-enable builds) and moderate for a later removal PR
(required checks + test relocation); Phase 4's decision is to keep the status quo until the owner
authorizes removal explicitly.

---

## D34 — The notes grid reserves a FAB-safe right gutter instead of moving the New note button

**Decided:** in the Rust/Slint notes view, keep the 56×56 FAB at its existing bottom-right position
and reserve an 88 px right gutter (112 px combined horizontal inset in the column-count/column-width
math, including list density; bottom padding 24 px in notes, 88 px in Archive/Trash). Archive/Trash
keep their old geometry. D-12 was reproduced at 640×480 (cards 264..616 under the FAB 556..612) and
fixed so every card ends 4 px left of the FAB at 640×480, 1024×768, 1280×720 and 1920×1080, with a
new headless `fab_geometry` regression test. The alternative (moving the FAB) was rejected because
it would diverge from the web/Android FAB placement and the mobile layout.

**Why:** the FAB covered the right-hand timestamp/pin row at the minimum window; a gutter keeps all
controls unchanged while guaranteeing no overlap at every scroll position. The cost is slightly
narrower card columns at narrow widths (e.g. 352→288 px at 640×480). Headless Linux geometry is a
regression proof, not a Windows visual/DPI qualification: a real Windows visual pass at
100/125/150% DPI remains required before a Windows release claim.

**Cost to reverse:** one-file Slint revert; the D-12 overlap returns, so reverting requires an
alternative FAB placement and a new visual review.

---

## D35 — Wrangler and the Rust toolchain are pinned exactly, and release gates must prove their own platforms

**Decided:** Wrangler is pinned to `4.173.1` in root `package.json`/`package-lock.json`, passed as
`wranglerVersion` to every `wrangler-action` use, and every CLI invocation uses
`npx --no-install` after `npm ci`. Rust pins `1.100.0` in `rust-toolchain.toml`; every Rust job
installs the active toolchain; the Rust `release` job `needs: [changes, test, audit]`, requires both
results to be `success`, and checks out `refs/tags/<release_tag>`. Rust attestation covers the zip,
`.sha256` and `.cdx.json`; Android tag releases generate/attest `.sha256` sidecars; app live tests
run in `native-live` with a strict guard. Android CycloneDX SBOM, approval environments, tag
protection and hosted attestation prerequisites remain owner-gated proposals.

**Why:** floating tools and a publish-while-red gate made release artifacts non-reproducible; the
pinned versions are the ones exercised in Phase 3/4. No hosted run was performed in Phase 4, so the
first PR/tag/dispatch must verify the hosted paths (documented as residual).

**Cost to reverse:** revert `81871b40`; Wrangler/toolchain pins, invariants and gate conditions
revert together. Future bumps are reviewed changes with lock/invariant updates.

---

## D36 — Deleted-account cleanup on the web sign-in gate is inline and Retryable, with one success toast

**Decided:** the mandatory sign-in gate mounts `ToastHost` and receives the cleanup hook state; while
pending/running it shows an inline `role=status` notice with a disabled-while-busy Retry; on failure
it shows the exact failure copy in a `role=alert` with an enabled Retry inside the focus trap; a
successful retry shows the success toast exactly once (the gate sweep suppresses its duplicate
toast while direct callers keep it). Owner-scoped IDB clearing, shared-session guard and the QA3-01
account-switch hint restore are unchanged.

**Why:** reloading after an interrupted deleted-account cleanup previously cleared data silently
with no Retry, and the two toast sources could duplicate. Inline+Retry is visible on the gate without
relying on a transient toast; success remains transient (4 s), failure is persistent.

**Cost to reverse:** revert `cd94c160`; the QA3-03/G-P3-03 UX regression returns. Other-tab in-flight
writes during cleanup remain unfenced (pre-existing residual, not changed).
