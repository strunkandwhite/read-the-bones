# Remove In-App Drafting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Delete in-app drafting and reshape what remains so the app reads as if sheet drafts were the only kind it ever had.

**Architecture:** Delete from the outside in: first move surviving e2e coverage off in-app fixtures, then remove creation and cron, picking, match editing, and seat identity. Only then, with one kind of draft left, collapse the structures that existed to hold two: `liveStore` + `live/*` become a synchronous `deckStore`, and draft polling becomes one function.

**Tech Stack:** Next.js 16, React 19, Zustand 5, Turso/libSQL, Vitest, Playwright, knip.

**Spec:** `docs/superpowers/specs/2026-12-17-remove-in-app-drafting-design.md`

## Global Constraints

- Branch `remove-in-app-drafting`. Never push, deploy, or touch `master`. The tag `in-app-drafting-final` marks the last version with the feature.
- **Never touch the production database.** Local config points at it. Do not run `pnpm dev`, `db:migrate`, `sync`, `draft:*`, `decklists*`, `scryfall:backfill`, `stats:validate`, `redact:*`, `turso`, or read any `.env*`. `pnpm precommit` is safe: e2e builds with `E2E_TEST=1` fixtures.
- No database migration. Leave `schema.sql` and `migrate.ts` statements unchanged.
- These localStorage keys and formats must not change: `localDeckState:<draft>:<seat>`, `localFloats:<draft>:<seat>`, `activeDraft`, `selectedSeats`, `hideTaken`, `deckBuilderOpen`.
- The four old drafts must stay viewable with player names from `seat_tokens.display_name`.
- Every task ends with `pnpm precommit` fully passing, then one commit.
- **No leftovers.** Removing a thing includes its props, types, exports, imports, comments, test fixtures, mocks and now-single-valued parameters. `knip` treats all of `src/app/**` and `scripts/*.ts` as entry points and `queries/index.ts` uses `export *`, so it misses unused exports there: grep every removed name yourself and confirm zero hits outside `docs/`.
- Delete a test only when the behavior it checks is gone. If the behavior survives, port the test. Never weaken an assertion to make it pass. List every deleted test with surviving-looking subject matter in the report.
- Comments describe the code as it is, never what it used to be or that something was removed. No "no longer", "formerly", "previously".
- `todo.md`, `data/` and `cache/` are the user's untracked files: do not edit them.
- Use `git -C /Users/arpanet/code/read-the-bones` for every git command; never combine `cd` and `git`. Commit messages say why, in 1-2 sentences, ending with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Do not write helper scripts; use ordinary one-line commands.

## Review Focus

1. **Season peek, then "Add to Deck Builder" from a card opened behind it:** must not write to the peeked seat's stored cards. Test in Task 6.
2. **localStorage full or blocked:** the edit stays on screen, nothing throws, and "Saved" does not appear. Test in Task 6.
3. **A stored arrangement opened while card details are still loading, or before the board arrives:** kept intact, never filled with another seat's picks. Tests in Task 6.
4. **A slow poll response landing after a newer one, or after a draft switch:** discarded. Tests in Task 7.
5. **An old in-app draft (no sheet, has `display_name`s):** names appear on the board, and its deck can be arranged and survives a reload. Tests in Task 5.

## Target File Structure

```
src/app/stores/
  draftStore.ts               selection, polling, board, standings
  cardStore.ts                unchanged apart from comments
  deckStore.ts                NEW (replaces liveStore.ts): deck on screen, added cards, view mode
  deckStorage.ts              NEW (replaces live/localDeck.ts): localStorage reads/writes only
  selectors.ts  hydration.ts
src/app/stores/live/, wiring.ts, computeMyDeckCardNames.ts     GONE
src/core/db/queries/seatNames.ts   NEW (replaces seatTokens.ts): getSeatDisplayNames only
```

---

### Task 1: Move surviving e2e coverage onto sheet drafts

Nothing in `src/` changes. Afterwards every e2e test of surviving behavior runs signed out, so later tasks can delete in-app tests without losing coverage.

**Files:**
- Create: `e2e/helpers/selection.ts`, `e2e/flows/draft-board.spec.ts`
- Modify: `e2e/flows/{deck-builder,match-matrix,mobile,season,spectator,live-draft}.spec.ts`, `e2e/helpers/mock-api.ts`

**Interfaces:**
- Produces: `rememberSelection(page: Page, opts: { draftId: string; seat: number }): Promise<void>`, an init script that sets `activeDraft` and merges the seat into `selectedSeats`, only when `activeDraft` is not already set (so a reload or an in-test switch is kept).

- [ ] **Step 1:** Add `rememberSelection`.
- [ ] **Step 2:** Port these to the `sheet-draft` scenario with `rememberSelection(page, { draftId: "gamma", seat: 3 })` in place of `authenticateAs`:
  - `deck-builder.spec.ts`: every test except "promote floated card to queued" and "queued card shows as queued in deck builder". Seed saved state through `localDeckState:gamma:3` (from `deck-state.json`) and added cards through `localFloats:gamma:3` instead of the API fixtures. "save persistence" asserts that an edit is in `localDeckState:gamma:3` and on screen after `page.reload()`.
  - `match-matrix.spec.ts`: "matrix renders in playing phase", "match results display with correct colors", "OMW% and OGW% columns visible in standings".
  - `mobile.spec.ts`: "card table renders and scrolls", "the card modal fits the viewport…". Add "the Add to Deck Builder button is reachable and tappable", mirroring the hold-to-pick trial click.
  - `season.spec.ts`: all.
  - `spectator.spec.ts`: switch to `sheet-draft` and drop its `deck-state` route mock.
- [ ] **Step 3:** Move "draft board opens and closes" and "board updates on poll" from `live-draft.spec.ts` to `draft-board.spec.ts`, signed out. In the board-update test keep every assertion about picks appearing on the board.
- [ ] **Step 4:** Leave purely in-app tests signed in and in place; put the in-app ones from `match-matrix` and `deck-builder` into `live-draft.spec.ts` so each remaining spec file is either wholly in-app or wholly not. Exception: the hold-to-pick test needs the phone project, so it stays in `mobile.spec.ts` in its own signed-in `describe` until Task 3 deletes it.
- [ ] **Step 5:** Run `pnpm precommit`. Confirm `grep -rl authenticateAs e2e/flows` lists only `live-draft.spec.ts` and `mobile.spec.ts`. Commit.

---

### Task 2: Remove draft creation, the cron nudge and in-app admin commands

**Files:**
- Delete: `scripts/draft-create-live.ts`, `scripts/draft-start.ts`, `src/core/cubecobra.ts` (+ test)
- Modify: `package.json` (`draft:create-live`, `draft:start`), `scripts/draft-admin.ts`, `src/app/api/sync/route.ts` (+ test), `src/core/db/sync/lock.ts` (+ test), `src/core/db/queries/seatTokens.ts` (+ test), `src/core/db/sync/incremental.ts`

- [ ] **Step 1:** In `sync/route.test.ts`, delete the heartbeat tests and make the surviving response assertions exact (`toEqual`) with no `autoPicked` key. One heartbeat test is the only one that reaches the lock-held branch: port it as an exact `{ status: "in_progress" }` test. Run them; expect FAIL on the extra key.
- [ ] **Step 2:** Remove `runAutoPickHeartbeat`, `autoPicked` in every response, `getLiveDraftingDrafts`, and any resulting unused import. Run; expect PASS.
- [ ] **Step 3:** Cut `draft-admin.ts` to `set-phase`, `add-ban`, `remove-ban`. `set-phase` no longer resumes auto-pick. Update the header comment and `USAGE`. `addBan` and `removeBan` share their load/parse/save of `banned_cards`: factor it into one helper.
- [ ] **Step 4:** Delete the scripts and `cubecobra`, then `generateToken`, `generateSeatTokens`, `getSeatTokens`, `regenerateToken` and their tests.
- [ ] **Step 5:** In `writeDraftShape`, drop `AND in_app = 0` (only sheet drafts reach it) and combine the two positive-value updates only if it stays as clear. Correct `lock.ts` comments that contrast sheet and in-app drafts. Keep `sheet_id IS NOT NULL` filters.
- [ ] **Step 6:** `pnpm precommit`; commit.

---

### Task 3: Remove picking, queue and auto-pick

**Files:**
- Delete: `src/app/api/drafts/[id]/{pick,queue}/`, `src/core/processPick.ts` (+ 6 tests), `src/core/pickSource.ts`, `src/core/db/queries/pickQueue.ts` (+ test), `src/app/components/HoldToPickButton.tsx` (+ test), `src/app/hooks/useHoldToConfirm.ts` (+ test), `src/app/components/draft-board/{QueuePanel,PickAutocomplete}.tsx` (+ tests), `e2e/fixtures/{live-queue,live-available}.json`
- Modify: `stores/live/{picking,queueFloat,auth,deckSave}.ts`, `stores/{liveStore,draftStore,selectors,computeMyDeckCardNames,wiring}.ts`, `core/cardStatus.ts`, `components/{PageClient,CardStatsModal,CardStatusIcon,CardNameCell,CardTable,HowItWorks}.tsx`, `stores/cardStore.ts`, `api/_lib/withApiErrors.ts`, `components/draft-board/{DraftBoardModal,DraftBoardMatrix,DraftBoardCell,StandingsSection}.tsx`, `components/deck-builder/{DeckBuilderPanel,DeckZone,DeckColumn,DeckCard}.tsx`, `api/drafts/[id]/{live,seat-settings}/route.ts`, `core/db/queries/{cards,helpers,picks,seatTokens,index}.ts`, `core/errors.ts`, and their tests; `e2e/flows/live-draft.spec.ts`; `e2e/helpers/mock-api.ts`

**Interfaces:**
- Produces: `CardStatus = "picked" | "floated" | "none" | "taken"`. `CardStatusResult` goes: `getCardStatus` and `useCardStatus` return a `CardStatus`, `useCardStatuses` a `Map<string, CardStatus>`.
- Produces: `computeMyDeckCardNames({ picks, showFloats, floatedCards }: { picks: string[]; showFloats: boolean; floatedCards: string[] }): string[]`. `picks` keeps its duplicates (multi-copy cards); each float appears once and never if already picked. `showFloats` goes in Task 6.

- [ ] **Step 1:** Rewrite `computeMyDeckCardNames.test.ts` to the new signature, covering: duplicate picks kept; float already picked is dropped; duplicate float appears once; `showFloats: false` returns picks only. Expect FAIL.
- [ ] **Step 2:** Implement it, then remove from the stores: `queue`, `queuedCardCounts`, `queueLoading`, `queueError`, `autoPick`, `isMyTurn`, `pickError`, all queue and pick actions, `recomputePicking`, and the `nextSeat` and `queue` subscriptions. Delete `picking.ts`'s pick half; the match half stays until Task 4. In `applyPollResults`, keep the order of `me` and `setState` but drop the comment paragraph about auto-pick.
- [ ] **Step 3:** Remove the UI: the queue section, pick cells, `pickError` banner, "Your Pick!" state, queued icon and deck-card styling, queue toggle, `DraftProgress`'s `isMyPick` branch. `DraftBoardCell` becomes stateless, taking only `cardName`, `colorIdentity`, `isActive`, `isMyColumn`, `isRedacted`, `pickN`, `latestPickN`. In `CardStatsModal`, replace `ActionButtons` with one button: Add when the status is `none`, Remove when `floated`, nothing otherwise. (A card the seat already picked cannot be added again, even if copies remain: the float is deduplicated against picks.) In `HowItWorks`, delete the picking, auto-pick, queue, reordering, pause and grouping paragraphs; Task 5 rewrites the rest.
- [ ] **Step 4:** Remove the server side, including `resolveCardIds`, `getRemainingCopies`, `updateAutoPick`, `getAllSeatSettings`, `getSeatSettings`, `queue`/`autoPick` in `/live`'s `me`, and their part of the per-seat change marker. Remove `ConflictError`, `ValidationError` and `cardStore.availableCardNames` (only `PickAutocomplete` read it), and correct the `withApiErrors.ts` comment that names the errors. `processPick.provenance.test.ts` has a "sheet-sourced picks" test of `batchInsertPicks`: move it beside the batch code. Rewrite the "three mechanisms" comment in `queries/cards.ts` to describe only what exists; `card-cache.ts` and `incremental.ts` refer to it. `resolveCardId` stays until Task 5.
- [ ] **Step 5:** Delete the queue and pick tests from `live-draft.spec.ts`, the hold-to-pick test from `mobile.spec.ts`, "queue and pick buttons never appear in local mode", every "Your Pick!" selector, and the `pick`, `queue` and `available` mocks.
- [ ] **Step 6:** `grep -rniE "queue|auto.?pick|isMyTurn|handlePick" src scripts e2e`: remaining hits must be dormant SQL schema, migration history, `resetDraft`, the table list in `deleteDraft.ts`, or unrelated words. `pnpm precommit`; commit.

---

### Task 4: Make match results display-only

**Files:**
- Delete: `src/app/api/drafts/[id]/match/`, `src/core/match-validation.ts` (test in `src/core/__tests__/`), `src/app/stores/live/picking.ts`
- Modify: `components/draft-board/{MatchMatrix,StandingsSection,StandingsTable,DraftBoardModal}.tsx`, `components/season/SeasonPodSection.tsx`, `stores/{draftStore,liveStore}.ts`, `core/db/queries/{matches,winStats}.ts`, and their tests

**Interfaces:**
- Produces: `MatchMatrix({ matches, numSeats, seatNames, standings?, onSeatClick?, redactedSeats? })`; `StandingsTable({ standings, seatNames })`; `StandingsSection({ board, status })`.

- [ ] **Step 1:** Update the component tests to the new props, keeping all rendering, win/loss color, record-column, seat-click and redacted-seat assertions. Expect typecheck or test FAIL.
- [ ] **Step 2:** Make `MatchMatrix` stateless and reduce its result cell to one branch for a played pairing and one for an unplayed one. Drop `mySeat`, `phase` and the row highlight from all three components.
- [ ] **Step 3:** In `StandingsSection`, replace the two fetch effects with one keyed on `status?.matchCount`. Add a test that mounting fetches standings once, and that a changed `matchCount` fetches again.
- [ ] **Step 4:** Remove `pendingMatch`, `PendingMatchMutation`, `mergePendingMatch` and its helpers, `reportMatch`, `deleteMatch`, `reportMatchResult`, `deleteMatchResult`. `fetchStandings` stores `data.matches` as received, and must ignore a response that arrives after the active draft changed: add that test.
- [ ] **Step 5:** Rewrite the `match_events` paragraph of the `winStats.ts` cache comment: the aggregate covers the old drafts, whose `matches_hash` is NULL. Do not change the query. Correct the `cardStore.ts` comment naming `reportMatchResult`.
- [ ] **Step 6:** Delete the match-editing e2e tests. `pnpm precommit`; commit.

---

### Task 5: Remove seat identity and server-saved decks

After this task there is one kind of draft. The deck code still has its old shape; Task 6 fixes that.

**Files:**
- Delete: `src/app/api/drafts/[id]/{me,float,seat-settings,deck-state}/`, `src/core/tokenAuth.ts`, `src/core/db/queries/floatedCards.ts`, `src/core/db/queries/seatTokens.ts`, `src/app/stores/live/auth.ts`, `src/app/components/draft-board/InlineEditableName.tsx` (each + tests), `e2e/flows/live-draft.spec.ts`, `e2e/helpers/auth.ts`, `e2e/fixtures/{live-me,live-floats}.json`
- Create: `src/core/db/queries/seatNames.ts` (+ test, ported from `seatTokens.test.ts`)
- Modify: `stores/{liveStore,draftStore,selectors}.ts`, `stores/live/{deckSave,queueFloat,localDeck}.ts`, `components/{PageClient,Settings,CardStatsModal,HowItWorks}.tsx`, `components/draft-board/{DraftBoardModal,DraftBoardMatrix,DraftBoardCell}.tsx`, `components/deck-builder/DeckBuilderPanel.tsx`, `api/drafts/[id]/live/route.ts`, `core/db/queries/{decks,cards,picks,index}.ts`, `core/errors.ts`, `core/db/ingest/db-helpers.ts`, and their tests; `e2e/helpers/mock-api.ts`

**Interfaces:**
- Produces: `getSeatDisplayNames(client: Client, draftId: string): Promise<Record<string, string>>` from `seatNames.ts`, unchanged behavior.
- `/live` response: today's fields minus `me` and `isSheetDraft`. `getLiveStateSig(client, draftId)` loses `seat`.
- e2e `Scenario` becomes `"browse" | "draft" | "shared-deck"`; `sheet-draft`, `spectator`, `deck-builder` and `live-draft` become `draft`.

- [ ] **Step 1: Failing tests.**
  - `/live` route: a draft with `sheet_id` NULL and `display_name`s returns those names in `seatNames`, and the body has neither `me` nor `isSheetDraft`.
  - `deckLoadOrdering.test.ts`: for a board without `isSheetDraft`, an arrangement in `localDeckState:d1:3` survives a reload, and an edit is stored there.
  - `PageClient.test.tsx`: at phone width with a seat selected, the Deck Builder button filters the table to that seat's picks and added cards; pressing again restores it; with no seat selected nothing is filtered.
- [ ] **Step 2:** Delete token and server-deck code: `seatToken`, `mySeat`, `displayName`, `hydrateToken`, `fetchMySeat`, `registerSeatTokenProvider`, `registerApplyMeData`, `applyMeFromPoll`, `patchSeatName`, `isViewingUnownedSeat`, `makeSyncDeckOwner`, the server branches of load and save with their retry and in-flight state, `getWipDeck`, `upsertWipDeck`, `resolveCardId`, `AuthError` (and its mention in `withApiErrors.ts`).
- [ ] **Step 3:** Delete `isSheetDraft` from board, route and selectors, and `DraftMeta.sheetId`, which nothing else reads. Keep `src/app/drafts/[id]/page.tsx`: it is a working deep link to any draft. "Local deck mode" becomes simply "a seat is selected".
- [ ] **Step 4:** `DraftBoardMatrix` renders the seat name as text and loses `mySeat`; `DraftBoardCell` loses `isMyColumn`. Remove the `.pencil-icon` CSS. Gate the phone filter on `selectedSeat !== null`.
- [ ] **Step 5:** `resetDraft` stops touching `seat_tokens` and `floated_cards`. `deleteDraft` keeps both in its table list, since old drafts have rows there.
- [ ] **Step 6:** Rewrite `HowItWorks` for someone following a draft: what the app is; the three views; that drafting happens in the Google Sheet and picks appear here within about a minute; Pick Score (keep its paragraph verbatim); choosing a draft and seat in Settings; "Add to Deck Builder" for cards you hope to get, saved only in this browser; the season view. Drop seat links, picking, auto-pick, queue, reordering, pause/flow-through, grouping and privacy of queues.
- [ ] **Step 7:** In `deckLoadOrdering.test.ts`, drop the token cases and the `sheet` switch; keep every season, peek, shared-deck and slow-response case for the one remaining mode. Merge `sheet-draft-deck-builder.spec.ts` into `deck-builder.spec.ts`, rename `spectator.spec.ts` to `seat-view.spec.ts`, and drop any exact duplicate between them.
- [ ] **Step 8:** `grep -rniE "token|isAuthed|mySeat|isSheetDraft|live.?draft|in.?app|spectator" src scripts e2e` and clear leftovers (dormant schema and migration history excepted; `LiveDraftStatus` is handled in Task 7). `pnpm precommit`; commit.

---

### Task 6: Replace liveStore with a synchronous deckStore

The main payoff. Write this as a fresh module from the spec's deck section, not as an edit of `deckSave.ts`.

**Files:**
- Create: `src/app/stores/deckStore.ts`, `deckStore.test.ts`, `deckStorage.ts`, `deckStorage.test.ts`
- Delete: `src/app/stores/{liveStore,wiring,computeMyDeckCardNames}.ts` and their tests, `src/app/stores/live/`
- Modify: `stores/selectors.ts`, `stores/deckLoadOrdering.test.ts`, `hooks/{useModalManagement,useSharedDeckLoader,useSeasonView}.ts`, `components/PageClient.tsx`, `core/deckBuilder.ts` (+ test), `core/types.ts`, every `useLiveStore` importer

**Interfaces:**

```ts
// deckStorage.ts — pure storage, imports no store
loadFloats(draftId: string, seat: number): string[]
saveFloats(draftId: string, seat: number, floats: string[]): boolean
loadDeck(draftId: string, seat: number): DeckState | null   // still migrates, still forces identity from the key
saveDeck(state: DeckState): boolean                          // false if it has no draftId or the write failed

// deckStore.ts
type DeckView = "own" | "peek" | "shared";
interface DeckStoreState {
  deckState: DeckState;
  deckView: DeckView;
  floatedCards: string[];
  deckSaveStatus: "idle" | "saved";
  editDeck(action: DeckAction): void;              // user edits only
  addFloat(cardName: string): void;
  removeFloat(cardName: string): void;
  enterSharedView(snapshot: DeckState): void;
  peekSeat(draftId: string, seat: number): void;
  showOwnDeck(draftId: string | null, seat: number | null): void;   // closes a peek or a shared deck
  shareDeck(): Promise<string>;
}
export const useDeckStore;
export function isDeckOnScreen(): boolean;

// also deckStore.ts: pure. Added cards still worth showing: each once, not among picks, not in taken.
// Used by syncDeck, useMyDeckCardNames and DeckBuilderPanel; the seat's cards are [...picks, ...visibleFloats].
export function visibleFloats(floatedCards: string[], picks: string[], taken: Set<string> | undefined): string[]

// selectors.ts
useCanEditDeck(): boolean      // deckView === "own" && a seat is selected
```

**Behavior (module-private helpers; order matters):**

```ts
// The deck describes the seat on screen and the board has arrived.
isDeckOnScreen: board !== null && deckState.draftId === activeDraft && deckState.seat === selectedSeat

function loadOwnDeck() {
  // no draft or seat → own view, empty deck with draftId "", no floats
  // otherwise one set(): deckView "own", deckSaveStatus "idle",
  //   floatedCards: loadFloats(..), deckState: loadDeck(..) ?? createEmptyDeckState(..)
  // then syncDeck()
}

function syncDeck() {
  // 1. return if not shared view and !isDeckOnScreen()
  // 2. wanted = shared ? the snapshot's cards : [...picks, ...visibleFloats(floatedCards, picks, taken)], where
  //    picks = seatCardList ?? [] and taken = isLoading ? undefined : takenCardNamesSet, because while
  //    cards load, copy counts may still be another draft's
  //    return if isAwaitingCardDetails([...the deck's current cards, ...wanted])
  // 3. apply MIGRATE_ROWS; then, unless shared, REBUILD with wanted
  // Applies through deckReducer + one set() only if the result changed. Never writes to storage.
}
```

- `editDeck` applies the action and, only in `own` view, calls `saveDeck`; `saved` flashes for 2s only when it returns true. In `peek` and `shared` it changes the screen only.
- `addFloat`/`removeFloat` do nothing unless `own` view with a seat selected; otherwise `set`, `saveFloats`, `syncDeck()`. Adding a card already in the list changes nothing.
- `enterSharedView`: `setActiveDraft`, `setSelectedSeat`, then one `set` of `shared`, the snapshot and no floats, then `syncDeck()`. `peekSeat`: `setViewTarget`, then the same with `peek` and an empty deck for that seat. `showOwnDeck`: `setViewTarget`, then `loadOwnDeck()` explicitly, since an unchanged selection fires no subscription. The selection subscription briefly loading the viewer's own deck first is harmless because loading never writes. There is no "entering" flag.
- Exactly four subscriptions: `activeDraft|selectedSeat` → `loadOwnDeck`; `seatCardList`, `scryfallDataMap`, and `isLoading` becoming false → `syncDeck`. (The board arriving always replaces `seatCardList` when a seat is selected.) No self-subscriptions, no debounce. List them in one comment above the subscriptions, which replaces `wiring.ts`. `deckStore` must import `cardStore` so `cardStore`'s subscriptions register first and `seatCardList` is already current when a seat change reaches `loadOwnDeck`.

- [ ] **Step 1: Write `deckStorage.test.ts`** by porting `localDeck.test.ts`, plus: `saveDeck` and `saveFloats` return false when `setItem` throws.
- [ ] **Step 2: Write `deckStore.test.ts`.** Port every surviving local-mode, reconcile, dispatch, shared, peek, row-migration, share and sync test from `liveStore.test.ts`, and add:

```ts
it("saves an edit immediately under the deck's own draft and seat")
it("does not write to storage when picks or row splits change the deck")        // seed an arrangement, load, sync; stored JSON is byte-identical
it("keeps a stored arrangement when the seat changes within a draft")           // arrange seats 3 and 4, switch 3→4→3, both intact on screen and in storage
it("does not strip a stored arrangement before the board arrives")
it("ignores addFloat and removeFloat while peeking, leaving that seat's stored cards alone")
it("ignores addFloat while viewing a shared deck, leaving stored cards alone")
it("restores the viewer's deck and added cards after peeking at their own seat")
it("shows the selected seat's own deck after changing seat in a shared view")
it("does not report Saved, or throw, when storage is full")
it("never writes added cards to storage when they are picked or taken: they leave the screen, and return if the pick is undone")
it("keeps showing an added card until card data has loaded, then hides it if fully taken")
it("closing a shared deck shows the selected seat's own deck and lets cards be added again")
it("splits the rows of an old shared snapshot once card details are known")
it("shows a peeked seat's picks as soon as peekSeat returns, when its board and cards are loaded")
```

These existing tests change on purpose; every other ported assertion keeps its strength:

| Existing behavior | New expectation |
|---|---|
| "persists the migration once for a pre-split deck" | the split shows on screen and storage is untouched until the user edits |
| hydrate/rebuild save cases ("first rebuild is ignored", later ones save) | a rebuild never saves; a user edit always does |
| debounced, in-flight and "Saving" states | an edit is in storage when `editDeck` returns |
| changing seat leaves the shared snapshot up | the new seat's own deck shows |
| nothing syncs while the builder is closed | syncing does not depend on the builder |
| `reconcileLocalFloats` removes picked and taken cards from storage | they are hidden on screen; storage changes only when the viewer adds or removes a card |

**Naming rule:** "float" stays the word in code for a card the viewer has added but the seat has not drafted (the `localFloats:` key fixes it in storage); define it once, on `floatedCards`. On-screen text says "Add to Deck Builder" / "Remove from Deck Builder" and never "float": update the status icon title, the deck zone count ("N added") and tooltips.

- [ ] **Step 3:** Run both; expect FAIL (modules missing). Implement both modules; expect PASS.
- [ ] **Step 4:** Point all importers at `deckStore` and rename `dispatchDeck` uses to `editDeck`. `DeckBuilderPanel` is read-only when `deckView === "peek"` and loses its "Saving" state. `CardStatsModal` offers its button when `useCanEditDeck()`. `useSharedDeckLoader` also takes `deckBuilderModalOpen` and, when the builder closes in `shared` view, calls `showOwnDeck` with the current selection, as `useSeatPeek` does with the remembered one. `useSharedDeckLoader` passes just the snapshot. Delete `deckBuilderActive` everywhere: syncing is cheap, returns the same object when nothing changed, and never saves, so nothing needs to know whether the panel is open.
- [ ] **Step 5:** In `selectors.ts`, put the status rules in one pure function used by both `useCardStatus` and `useCardStatuses`, which share one hook for their inputs. Delete the non-reactive twins (`getCardStatus`, `getMyDeckCardNames`) unless production code calls them; test through the pure function. The order becomes picked, taken, floated, none: stored added cards can now include picked and taken ones, and this shows what the old order showed after they were deleted. `getIsDeckLoading` is: not shared, and (not `isDeckOnScreen()`, or the deck is empty while card details are awaited).
- [ ] **Step 6:** Remove `INIT_FROM_SNAPSHOT` from `DeckAction` and the reducer, and correct the `DeckState` doc comment in `core/types.ts`. `useModalManagement` then needs no wrapper around `setDeckBuilderModalOpen`.
- [ ] **Step 7:** Update `deckLoadOrdering.test.ts` to the new API with every scenario kept and no assertion weakened. Delete `liveStore*`, `live/`, `wiring.ts` and its import.
- [ ] **Step 8:** `grep -rnE "liveStore|LiveStore|localDeckMode|viewingSharedDeck|isPeekingSeat|deckReady|deckBuilderActive|DeckBuilderActive|floatedCardsSet|floatedCardsKey|stores/wiring" src e2e` returns nothing. `pnpm precommit`; commit.

---

### Task 7: One polling path

**Files:**
- Modify: `src/app/stores/draftStore.ts` (+ test), `src/app/api/drafts/[id]/live/route.ts` (+ test), `src/core/db/queries/picks.ts`, `drafts.ts` (+ tests), `components/draft-board/{DraftBoardModal,StandingsSection}.tsx`, `components/CardTable.tsx`, `stores/cardStore.ts`, test fixtures naming removed fields

**Interfaces:**
- `LiveDraftStatus` is renamed `DraftStatus { latestPickN: number; nextSeat: number | null; matchCount: number }` and the store field `liveDraftStatus` becomes `draftStatus`.
- `getLiveStateSig(client, draftId): Promise<{ latestPickN: number; sig: string }>` with `sig = \`${phase}|${matchCount}\``.

- [ ] **Step 1: Failing tests.**
  - Route: the body has no `recentPicks` or `totalMatches`; two polls with the same `since`/`sig` short-circuit; a new match or phase does not.
  - Store: of two overlapping polls, the one that started first is ignored if it finishes last; a response for a draft just left is ignored; becoming visible polls at once and restarts the interval; hiding stops it; an `unchanged` response leaves `board` and `draftStatus` references untouched; any successful response, including `unchanged`, clears `pollFailed`.
- [ ] **Step 2:** Replace `refreshNow`, `doFetch`, `fetchGeneration` and `appliedGeneration` with one module-private `poll()` that takes a sequence number at start and applies only if it is newer than the last applied. Precisely: a response older than the last applied one changes nothing, `pollFailed` included; `unchanged` and failed responses count as applied; the check that the draft is still active stays alongside the sequence check. Also remove `fetchCardData`'s `includeDraftStats` option, which no caller passes as false. Remove `pickVersion`, `pollCount`, `prevPickN`, `recentPicks`, `totalMatches` (verify no production reader first), and `getRecentPicks`.
- [ ] **Step 3:** `getLiveStateSig` drops its seat-names query. Delete `getDraftPhase` and `getLatestPickNumber` if nothing in production calls them. Keep the note that opt-outs are not part of the signature.
- [ ] **Step 4:** Make `fetchPollData`/`applyPollResults` typed: one response type for `/live` instead of per-field casts from `Record<string, unknown>`.
- [ ] **Step 5:** Rename the `*.liveDraft.test.ts` query tests to match what they cover, merging into the existing `picks`/`drafts`/`cards` test file where there is one.
- [ ] **Step 6:** `pnpm precommit`; commit.

---

### Task 8: Docs and final sweep

**Files:**
- Delete: `docs/live-draft-e2e-feedback.md`, `docs/live-draft-e2e-test-plan.md`
- Modify: `CLAUDE.md`, `README.md`, `src/core/db/schema.ts`, `src/core/db/queries/index.ts`, anything the sweep finds

- [ ] **Step 1:** `CLAUDE.md`: update the structure tree, commands, API tables, sync/cron text, Key Features, testing and pick-provenance notes to the code as it now is. Remove live-draft sections. Keep the operational hazards. Add one short section naming what is dormant: tables `floated_cards`; columns `seat_tokens.token`/`auto_pick`/`queue_json`, `drafts.in_app`, `match_events.reported_by_seat`; `decks` rows with `kind = 'wip'`; that `seat_tokens.display_name` is still read; that `pick_events.source` values other than `sheet` are historical; and that tag `in-app-drafting-final` has the old code. List this spec and plan. Leave the links to older specs and plans.
- [ ] **Step 2:** `README.md`: the same, for its feature list, live-draft section and routes.
- [ ] **Step 3:** `schema.ts`: delete `PickQueueEntry`; reduce `SeatToken` to what is read, or delete it if unused.
- [ ] **Step 4: Sweep.** Look for what per-task greps miss: props always passed the same value, parameters with one caller and one value, types with one member, exported names used only in their own file, comments contrasting two kinds of draft, e2e helpers and fixtures nothing imports, test-only exports. Fix each or justify it in the report.
- [ ] **Step 5:** `pnpm precommit`; commit. Report `git diff --stat in-app-drafting-final..HEAD` totals split into production, tests and docs.
