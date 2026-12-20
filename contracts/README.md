# Cross-client contracts

Canonical JSON fixtures that both the Kotlin clients (Android / Windows) and the TypeScript
web client parse and produce. They exist because the two implementations are separate code
bases talking to one Supabase schema and one backup file format, so a field renamed,
defaulted, coerced or serialized differently on one side is invisible until it corrupts the
other side's data.

There is no code generation here on purpose. A directory of canonical JSON plus a test on each
side that reads it is enough to make drift a failing test rather than a support ticket.

## Layout

| Path | What it pins |
|---|---|
| `backup/v3-kotlin-export.json` | A v3 backup exactly as `NoteBackupExporter` writes it |
| `backup/v3-web-export.json` | A v3 backup exactly as `exportNotesBackup` writes it |
| `backup/v3-expected-notes.json` | The notes both importers must produce from **either** file |
| `backup/v4-bundle-manifest.json` | The `manifest.json` inside a `.nlkbak` bundle (see below) |
| `backup/v4-positioned-image.nlkbak` | A v4 note and image with proposed optional `placement` metadata. Existing readers must still read the note and image. |
| `backup/v4-duplicate-entry-bundle.nlkbak` | `v4-web-bundle.nlkbak` with its image entry repeated under the same name; both readers must refuse it |
| `backup/import-limits.json` | Soft caps both importers must enforce (depth, notes, labels, field sizes) |
| `cloud/note-rpc-args.json` | The `apply_note_change` argument object every client sends, `p_attachment_ids` and `p_wipe_generation` included; `restore_note` takes the 14 note fields plus `p_wipe_generation`, without `p_attachment_ids` |
| `cloud/note-row.json` | A note row as `pull_changes` / `fetch_full_snapshot` return it, and the normal-form note both cloud mappers must produce from it (`row` and `expected` in one file) |
| `cloud/tombstone-row.json` | A tombstone row and the deleted-at map it must produce |
| `query/parser-vectors.json` | What each search-box operator string parses to (`label:` `color:` `is:` `has:` `before:` `after:` `in:`), under a pinned clock |
| `design/theme-colors.json` | The chrome colours of every theme (background, surfaces, text roles, outline) and the light accent tints |
| `design/note-colors.json` | The note colour palette: each entry's index, `color:` keyword, English name and light/dark ARGB, and that a missing `color` reads as no colour (`0`) |
| `sync/inbound-resolution.json` | Kotlin download rules: what an inbound cloud version may do to the local row — accept, keep the local row, or keep the local edit as a conflicted copy. Web reaches the same end states through pending-push markers (`offlineEditDurability.test.ts`) |
| `sync/scenarios.json` | End states **every** sync engine must reach: one synced note, an offline change on the device (edit, delete, create, nothing), a change made elsewhere (edit, delete, a flag, nothing), then a sync. Flags (pin, archive, colour) are printed only when set, and the flag cases pin SDI-03: a flag changed on one device and anything else changed on another both survive, with no copy. Lists the notes on the device and in the cloud afterwards. Web and Rust run each case download-first and upload-first and must agree both ways; reintroducing AUD-I01 fails the download-first run of "an offline edit of a note deleted elsewhere survives as a copy" |

## The normal form

`*-expected*.json` files are written in a **client-neutral normal form** so one file can be
asserted against a Kotlin `Note` and a TypeScript `Note` without either side's local-only
fields leaking in:

- Local row ids (`Note.id` on Kotlin, `Note.id`/`localId` on web, checklist and label ids) are
  **excluded**. They are assigned locally and would never match across clients.
- `labels` is a list of names, sorted.
- `checklist` is a list of `{ text, isChecked, position }`, ordered by `position`.
- Absent optional values are written as JSON `null`, never omitted.

## Consumers

| Side | Test |
|---|---|
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/contract/CrossClientContractTest.kt` |
| TypeScript | `web/src/lib/contract/crossClientContract.test.ts` |
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/contract/InboundResolutionContractTest.kt` (sync rules) |
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/contract/ThemeTokensContractTest.kt` (theme colours) |
| TypeScript | `web/src/styles/themeTokens.test.ts` (theme colours) |
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/contract/NoteColorsContractTest.kt` (note colours, with `strings.xml`) |
| TypeScript | `web/src/theme/noteColors.contract.test.ts` (note colours, and the missing-colour fallback in each mapper) |
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/contract/QueryParserContractTest.kt` (search operators) |
| TypeScript | `web/src/lib/query/noteQueryParser.contract.test.ts` (search operators) |
| Kotlin | `composeApp/src/commonTest/kotlin/com/aus/notelikeus/data/sync/SyncScenariosContractTest.kt` (sync end states, against a cloud fake that enforces revisions) |
| TypeScript | `web/src/lib/contract/syncScenarios.contract.test.ts` (sync end states, through the app's own sync code over a fake RPC server) |
| Rust | `desktop-rust/crates/notelikeus-core/tests/sync_scenarios.rs` (sync end states) |
| Rust | `desktop-rust/crates/notelikeus-core/tests/contracts.rs` (cloud rows, RPC arguments, tombstones, inbound rules, digests, owner tags) |

All of them resolve this directory by walking up from the working directory, so they run from the
repository root or from inside a module. The Kotlin test tasks declare `contracts/` as an input,
so changing a fixture reruns them.

The fixtures pin what each client *sends*; they cannot say whether the database accepts it.
PostgREST matches an RPC by its set of argument names, so that is checked separately, against
`supabase/migrations`, by `RpcSignatureContractTest.kt` (Kotlin, `composeApp/src/desktopTest`) and
`web/src/lib/contract/rpcSignatureContract.test.ts`.

## Changing a fixture

Changing a fixture is changing the wire format. Both tests must be updated in the same change,
and a field that older data may not carry needs a default that agrees on both sides — see
`docs/DECISIONS.md` D21.
