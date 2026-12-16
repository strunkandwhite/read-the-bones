# Season View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One linkable view showing every pod in a season: records on a phone, full match grids on desktop, and click a player to build their deck.

**Architecture:** A cached `GET /api/seasons/[date]` returns every pod sharing a draft date. A `SeasonModal` inside the existing single page renders it, with the `?season=` URL parameter as the only open/closed state. Clicking a player temporarily selects that pod and seat without persisting it, and opens the existing deck builder. The builder's load/save path is made seat-aware first, so viewing another seat can never overwrite the viewer's own deck.

**Tech Stack:** Next.js App Router, React, Zustand, Turso/libSQL, Vitest + Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-16-season-view-design.md`

## Global Constraints

- Season = every draft sharing a `draft_date`. Nothing new is stored; no migration.
- No champ pod, cross-pod ranking, submitted decklists, or result editing.
- Phone is under 640px (Tailwind `sm`): records only, no grid, players not tappable.
- Seats without a display name read `Seat N`. Opted-out seats show a record and are not clickable.
- Never return seat tokens from the API.
- `pnpm precommit` must pass (typecheck, zero-warning lint, knip, unit, e2e). knip fails on unused exports, so each export lands with its consumer or a test.
- Use `git -C <repo>`; commit messages say why.

## Review Focus

1. Signed in to seat 3, viewing seat 4: seat 3's basics and arrangement must not appear, and nothing is PUT. (Task 1)
2. The viewer's own deck request is still in flight when another seat is selected: the late response is discarded. (Task 1)
3. Arriving by a shared-deck link, then clicking the same pod and seat: the shared snapshot must not be saved over the local deck. (Task 1)
4. Switching seasons quickly: the slower, older response must not replace the newer one. (Task 3)
5. Escape with the builder open over the season view closes only the builder. (Task 4)

---

### Task 1: Make the deck builder safe for viewing other seats

**Files:**
- Modify: `src/app/stores/draftStore.ts`, `src/app/stores/live/deckSave.ts`, `src/app/stores/liveStore.ts`, `src/app/stores/wiring.ts` (comment), `src/app/components/deck-builder/DeckBuilderPanel.tsx`
- Test: `src/app/stores/draftStore.test.ts`, `src/app/stores/liveStore.test.ts`

**Interfaces:**
- Produces, draftStore: `setViewTarget(draftId: string | null, seat: number | null): void` sets `activeDraft` and `selectedSeat` in one `set` and never touches localStorage.
- Produces, liveStore: `peekSeat(draftId: string | null, seat: number | null): void`.

**Rules to implement:**
- *Save guard* (`flushDeckSave`): with a token and a known `mySeat`, if `deckState.seat !== mySeat`, clear `deckDirty` and return without a request.
- *Load* (`fetchDeckState`): with a token, when `mySeat` and `selectedSeat` are both known and differ, initialise `createEmptyDeckState(activeDraft, selectedSeat)` without a request. Without a token, do the same when the board has arrived, is not a sheet draft, and a seat is selected. Before the board arrives leave the identity empty: a sheet draft's stored local deck could otherwise be overwritten.
- *Own-deck response*: after the await, discard it if the active draft changed or another seat is now being viewed. Identify the snapshot as `mySeat ?? snapshot.seat`, never `selectedSeat`.
- *Re-sync*: a new `makeSyncDeckOwner` subscription on activeDraft, board kind, selectedSeat and mySeat. When the loaded deck's identity is not the viewed seat, flush any pending save, then `fetchDeckState()`. No-op in shared view and local mode.
- A `deckReady` subscription calls `debouncedSyncDeckWithPicks()` when it becomes true.
- `peekSeat`: flush any pending save; if in shared view, reset the save state, deck and `viewingSharedDeck`; call `setViewTarget`; then run the local and owner syncs.
- The panel header names `selectedSeat ?? state.seat`.

- [ ] **Step 1: Write failing tests**
  - draftStore: `setViewTarget("draft-2", 4)` sets both fields; localStorage `activeDraft` and `selectedSeats` are unchanged.
  - liveStore, `describe("viewing another seat")`, non-sheet board, token for seat 3 whose stored deck has `basicLands.Island = 8`:
    - viewing seat 4 → `deckState` is `{draftId, seat: 4}`, `basicLands.Island === 0`, no deck-state GET.
    - editing while viewing seat 4, then 2s → zero deck-state PUTs.
    - own GET in flight, switch to seat 4, GET resolves → `deckState.seat === 4`, Island 0.
    - an unsaved edit on seat 3, switch to seat 4 → exactly one PUT, body `seat: 3` with the edit.
    - switch back to seat 3 → own deck reloaded (Island 8).
    - no token, seat 1 then seat 2 → identity follows the seat and seat 1's basics do not carry over.
  - liveStore, `describe("peekSeat")`, sheet draft: in shared view of `sheet-1` seat 3 with a stored local deck, `peekSeat("sheet-1", 3)` → `viewingSharedDeck` false, the stored local deck is loaded, and localStorage is unchanged after 2s.
- [ ] **Step 2:** `pnpm vitest run src/app/stores` → the new tests fail.
- [ ] **Step 3:** Implement the rules above.
- [ ] **Step 4:** `pnpm vitest run src/app` and `pnpm typecheck` → pass.
- [ ] **Step 5:** Commit.

### Task 2: Season query and route

**Files:**
- Modify: `src/core/db/queries/matches.ts` (receives the standings types and computation), `src/core/db/queries/picks.ts`, `src/core/db/queries/index.ts`
- Create: `src/core/db/queries/seasons.ts`, `src/app/api/seasons/[date]/route.ts`
- Test: `src/core/db/queries/seasons.test.ts`, `src/app/api/seasons/[date]/route.test.ts`

**Interfaces:**
- `computeStandings(rows: Array<Record<string, unknown>>, numSeats?: number): StandingsResult` in `matches.ts`: the whole body of `getStandings` after its query. `StandingsEntry`, `MatchRecord` and `StandingsResult` move with it.
- `getSeason(client: Client, date: string): Promise<SeasonResult | null>`, where `date` is `YYYY-MM-DD` or `"latest"`, and null means no such season.

```ts
export interface SeasonPod {
  draftId: string;
  name: string;
  phase: string;
  numSeats: number;
  totalMatches: number; // n(n-1)/2
  seatNames: Record<string, string>;
  redactedSeats: number[];
  standings: StandingsEntry[];
  matches: MatchRecord[];
}
export interface SeasonResult {
  date: string;
  dates: string[]; // newest first
  pods: SeasonPod[]; // by name
}
```

- [ ] **Step 1: Write failing tests.** Use a real in-memory libSQL client if the repo's tests already do, otherwise mocked `execute`.
  - Two pods on one date and one on another: only that date's pods, by name, each with only its own matches, names and opt-outs.
  - `"latest"` resolves to the newest date; `dates` is newest first; an unknown date gives null.
  - A pod with no matches lists every seat at 0-0.
  - Five `execute` calls regardless of pod count.
  - Route: 200 with `Cache-Control: public, s-maxage=60, stale-while-revalidate=60`; null gives 404; a throw gives 500.
- [ ] **Step 2:** Run them → fail.
- [ ] **Step 3:** Implement: the dates query first, then drafts, matches, opt-outs and seat names in one `Promise.all`, each filtered by `draft_date` (join or subquery). The route uses `withApiErrors` and `NotFoundError`.
- [ ] **Step 4:** Run the new tests plus `src/core/db` → pass, with the existing `getStandings` tests unchanged.
- [ ] **Step 5:** Commit.

### Task 3: Season view component

**Files:**
- Modify: `src/app/components/draft-board/MatchMatrix.tsx`
- Create: `src/app/hooks/useSeason.ts`, `src/app/components/season/SeasonModal.tsx`, `src/app/components/season/SeasonPodSection.tsx`
- Test: `MatchMatrix.test.tsx`, `src/app/hooks/useSeason.test.ts`, `src/app/components/season/SeasonModal.test.tsx`

**Interfaces:**
- `MatchMatrix`: the four edit callbacks become optional. New optional props: `standings?: Array<{seat; matchWins; matchLosses}>` adds a `W-L` column after the player; `onSeatClick?: (seat: number) => void` makes row names buttons, except seats in `redactedSeats?: number[]`.
- `useSeason(date: string): { season: SeasonResult | null; error: "not-found" | "failed" | null }` fetches on mount, on date change, every 60s, and when the tab becomes visible. It skips the interval fetch while hidden and ignores superseded responses. A failed refresh keeps `season`.
- `SeasonModal({ date, escapeDisabled, onDateChange, onSeatClick, onClose })`, with `onSeatClick(draftId: string, seat: number)`.

- [ ] **Step 1: Write failing tests**
  - MatchMatrix: W-L shows `2-1` for the right row; clicking a name calls `onSeatClick(seat)`; a redacted seat is not a button; existing tests unchanged.
  - useSeason: switching date A→B with A resolving last leaves B; a failed refresh keeps the data; 404 gives `not-found`.
  - SeasonModal: pods render with `37 of 45 played`; a `drafting` pod with no matches says `Still drafting` and has no grid; `setup` says `Not started`; the phone list is in standings order; the picker calls `onDateChange`; Escape calls `onClose` unless `escapeDisabled`.
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement, styled like `DraftBoardModal`. The grid is wrapped in `hidden sm:block` and the records list in `sm:hidden`.
- [ ] **Step 4:** Run → pass.
- [ ] **Step 5:** Commit together with Task 4 if knip needs the consumer.

### Task 4: Wire it into the page

**Files:**
- Create: `src/app/hooks/useSeasonView.ts`
- Modify: `PageClient.tsx`, `Settings.tsx`, `draft-board/DraftBoardModal.tsx`, `hooks/useModalManagement.ts`
- Test: `src/app/hooks/useModalManagement.test.ts`, `e2e/flows/season.spec.ts`, `e2e/flows/mobile.spec.ts`, `e2e/fixtures/season.json`, `e2e/helpers/mock-api.ts`

**Interfaces:**
- `useSeasonView({ deckBuilderModalOpen, openDeckBuilder })` returns `{ seasonDate: string | null; openSeason(date: string); changeSeason(date: string); closeSeason(); viewSeat(draftId: string, seat: number) }`. `seasonDate` is read from `useSearchParams()`. `openSeason` uses `history.pushState`, so Back closes the view; the others use `replaceState`. Other parameters are kept.
- `viewSeat` remembers the current pod and seat, calls `peekSeat`, then opens the builder. When `deckBuilderModalOpen` next becomes false, it calls `peekSeat` with the remembered pair.
- `Settings({ onOpenSeason })` and `DraftBoardModal({ …, onOpenSeason })` both take `() => void`.
- `useModalManagement` takes `seasonOpen: boolean`; while true it neither restores nor persists `deckBuilderOpen`.

- [ ] **Step 1: Write failing tests**
  - useModalManagement: stored `deckBuilderOpen=true` with `seasonOpen` → stays closed.
  - e2e desktop: `/?season=latest` shows both fixture pods and a grid; the Settings and pod view buttons open it and set the URL; clicking `Seat 2` opens the builder headed `Seat 2` with that seat's picks; Escape closes only the builder and leaves the season view; localStorage `activeDraft` and `selectedSeats` are unchanged; Back closes the view; an unknown date says the season was not found.
  - e2e mobile: records are visible, the grid is not, and no player buttons are visible.
- [ ] **Step 2:** Run → fail.
- [ ] **Step 3:** Implement. `SeasonModal` is a dynamic import rendered before the deck builder modal so the builder stacks above it. The page uses one `useScrollLock(seasonDate !== null || deckBuilderModalOpen)`. Opening from the pod view closes the pod view. Both buttons open the active draft's date, or `latest` when there is none.
- [ ] **Step 4:** `pnpm precommit` → pass.
- [ ] **Step 5:** Commit.

### Task 5: Check against real data and document

**Files:** Modify `CLAUDE.md`, `README.md` (if it lists features).

- [ ] **Step 1:** Run the dev server. Compare `/api/seasons/latest` with the database: 7 pods and the same match counts. Take desktop and phone screenshots. Open a player's deck in a sheet draft and in an in-app draft. Stop the server.
- [ ] **Step 2:** Document the route, structure, feature, spec and plan in `CLAUDE.md`.
- [ ] **Step 3:** Commit, then a whole-branch review.
