# Pick Timing Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the win-rate-based stats (Worth, PVI, Desire, `pick_value`, `first_pick_score`) with a tested timing board: each card's usual pick range and the measured chance it is gone before the viewer's next pick, plus a "played with" list, an off-color count, and a session report that can fail.

**Architecture:** A pure module (`src/core/pickTiming.ts`) holds the lognormal timing math with per-card spread. One consolidated loader (`draftHistories.ts`) feeds a pure table builder (`timingTable.ts`) used by the ranked endpoint, a dev-only route and the session report. The main card table gets its spread in the same pass as its Pick Score so the range always matches the P# beside it. Retirements land in the task that removes each stat's last consumer.

**Tech Stack:** TypeScript, Next.js 16 (App Router), Zustand, libSQL/Turso, Vitest, tsx scripts. Second repo: `rtb-mcp-server` (TypeScript MCP server + `skill/SKILL.md`).

**Spec:** `docs/superpowers/specs/2026-11-30-pick-timing-board-design.md` — read it before any task. The plan argues from it.

## Global Constraints

- **Local-only.** Everything new is gated `process.env.NODE_ENV !== "production"` on the server and `isLocalClient()` (`src/core/isLocal.ts`) on the client. The only public change is Pick Score / `geomean_pick` values shifting from Task 3.
- **Privacy.** Seats only. Never infer or expose what an opted-out seat took. `seat_tokens` contents are never logged or written to disk.
- **No dev server.** Do not run `pnpm dev`. A dev server reads production Turso. Verification is `pnpm typecheck && pnpm lint && pnpm knip && pnpm test`.
- **No live database from tasks.** Never run `turso`, never read `.env.local`. Scripts that need data run offline: `TURSO_DATABASE_URL=file:<snapshot> TURSO_AUTH_TOKEN=offline-snapshot pnpm -s <script>` (the coordinator supplies the snapshot path). `dotenv` does not override variables already set.
- **knip is zero-tolerance.** No unused files, exports or dependencies at the end of any task. If a task removes the last consumer of something, it deletes that thing.
- **Git.** Always `git -C <repo-path> ...`; never `cd && git`. Work on branch `pick-timing-board` in both repos. No worktrees. Do not push. Commit messages explain why, 1–2 sentences, ending with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- **Style.** Readable over clever; descriptive names; comments only for non-obvious decisions and never about "this change". Follow the patterns of the file you are in.
- **Fixed numbers (from the spec, do not change):** spread shrink weight `k = 3`; usual range = 10th–90th percentile (`z = 1.2816`); overdue means current pick ≥ the card's Pick Score; gate values in Task 7.

## Review Focus

Inputs the spec implies but that are easy to miss. Each has a test in the task named.

1. **A selection with too little data** (one draft selected, or every card picked once): pooled spread has no degrees of freedom. Expected: timing columns show "—", never `NaN` or a zero-width range. (Tasks 1, 4, 9)
2. **A card seen once, or only ever unpicked:** its own spread is 0. Expected: shrinkage gives it a positive spread and a real range. (Task 1)
3. **Back-to-back picks and the last pick of a draft:** the window to the next turn is 0, or there is no next turn. Expected: 0% and "—" respectively. (Tasks 1, 9)
4. **Pods of 8 or 12 seats and double-pick rounds:** the window comes from the draft's own snake settings, never a hardcoded 20. (Tasks 6, 9, 12)
5. **An opted-out seat in the draft being viewed or scored:** pick numbers have gaps. Expected: the current pick comes from the latest pick number, redacted seats' turns produce no report rows, and their cards are never "unpicked" observations. (Tasks 2, 3, 6)

---

### Task 1: Timing math (`pickTiming.ts`)

**Files:**
- Create: `src/core/pickTiming.ts`, `src/core/pickTiming.test.ts`
- Modify: `src/core/pickScore.ts` (export the weighted values), `src/core/worthModel.ts` (import the moved functions instead of defining them), `src/core/worthModel.test.ts` (move the tests for the moved functions)

**Interfaces:**
- Consumes: `DraftObservation` from `src/core/pickScore.ts`.
- Produces, from `src/core/pickScore.ts`:
  - `export function weightedPositions(observations: DraftObservation[]): { position: number; weight: number }[]` — the existing private `weightedValues`, renamed and exported, behaviour unchanged.
- Produces, from `src/core/pickTiming.ts`:
  - `normalCdf(x: number): number`, `pickCdf(x: number, geo: number, sigma: number): number`, `danger(n: number, h: number, geo: number, sigma: number): number` — moved verbatim from `worthModel.ts`.
  - `export const SPREAD_SHRINK_WEIGHT = 3`
  - `export const DEFAULT_TOTAL_PICKS = 450`
  - `pooledSpread(pickedPositionsByCard: Iterable<number[]>): number` — the estimator at `src/core/db/queries/stats/worth.ts:381-404` (ln residuals around each card's own mean, divided by events − cards; 0 when that is ≤ 0). Callers pass non-land cards only.
  - `cardSpread(observations: DraftObservation[], pooledSigma: number): number` — `s_c²` = weighted population variance of `ln(position)` over `weightedPositions(observations)`; returns `sqrt((k·pooled² + W·s_c²) / (k + W))` with `W` = total weight. Returns 0 when `pooledSigma` is 0 or there are no observations.
  - `usualRange(geomean: number, sigma: number, totalPicks: number): { low: number; high: number } | null` — `geomean × exp(∓1.2816·sigma)`, rounded to integers, clipped to `[1, totalPicks]`; `null` when `sigma ≤ 0` or `geomean ≤ 0`.
  - `estimateOverdueHazard(exposures: { geomean: number; firstPickPosition: number | null; totalPicks: number }[]): number` — per-pick take rate of overdue cards. A card is exposed at every pick `n` with `ceil(geomean) ≤ n ≤ (firstPickPosition ?? totalPicks)`; it contributes one event if `firstPickPosition` is in that span. Returns events ÷ exposed picks, 0 when nothing is exposed.
  - `goneByNextPick(input: { pick: number; picksUntilNextTurn: number | null; geomean: number; sigma: number; overdueHazard: number }): { probability: number; overdue: boolean } | null` — `window = picksUntilNextTurn − 1`. `null` when `picksUntilNextTurn` is null (no next turn), `geomean ≤ 0` or `sigma ≤ 0`. `overdue = pick ≥ geomean`. Overdue: `1 − (1 − overdueHazard)^window`. Otherwise `danger(pick, window, geomean, sigma)`. A window of 0 gives probability 0.

- [ ] **Step 1: Write the failing tests** in `src/core/pickTiming.test.ts`

```ts
describe("cardSpread", () => {
  const twoPicks: DraftObservation[] = [
    { sessionsAgo: 0, pickPositions: [10], poolSize: 540 },
    { sessionsAgo: 0, pickPositions: [40], poolSize: 540 },
  ];
  it("shrinks the card's own spread toward the pooled spread", () => {
    // s_c = ln(2) = 0.6931, W = 2, pooled 0.5: sqrt((3*0.25 + 2*0.4805)/5)
    expect(cardSpread(twoPicks, 0.5)).toBeCloseTo(0.585, 3);
  });
  it("gives a card seen once a positive spread", () => {
    const once = [{ sessionsAgo: 0, pickPositions: [25], poolSize: 540 }];
    expect(cardSpread(once, 0.5)).toBeCloseTo(0.5 * Math.sqrt(3 / 4), 6);
  });
  it("returns 0 when there is no pooled spread to shrink toward", () => {
    expect(cardSpread(twoPicks, 0)).toBe(0);
  });
});

describe("pooledSpread", () => {
  it("is 0 when no card was picked more than once", () => {
    expect(pooledSpread([[10], [40], [7]])).toBe(0);
  });
  it("pools residuals around each card's own mean", () => {
    // two cards, each picked at x and 2x: residuals ±ln(2)/2, 4 events − 2 cards
    expect(pooledSpread([[10, 20], [50, 100]])).toBeCloseTo(Math.log(2) / Math.SQRT2, 6);
  });
});

describe("usualRange", () => {
  it("is the 10th to 90th percentile, rounded", () => {
    expect(usualRange(38, 0.37, 450)).toEqual({ low: 24, high: 61 });
  });
  it("clips to the draft", () => {
    expect(usualRange(2, 0.6, 450)!.low).toBe(1);
    expect(usualRange(430, 0.6, 450)!.high).toBe(450);
  });
  it("is null without a spread", () => {
    expect(usualRange(38, 0, 450)).toBeNull();
  });
});

describe("estimateOverdueHazard", () => {
  it("counts picks at or after the card's usual position", () => {
    const hazard = estimateOverdueHazard([
      { geomean: 40.2, firstPickPosition: 50, totalPicks: 450 }, // 41..50: 10 picks, 1 event
      { geomean: 40, firstPickPosition: null, totalPicks: 450 }, // 40..450: 411 picks, 0 events
      { geomean: 40, firstPickPosition: 30, totalPicks: 450 }, // taken early: not exposed
    ]);
    expect(hazard).toBeCloseTo(1 / 421, 10);
  });
  it("is 0 when nothing is exposed", () => {
    expect(estimateOverdueHazard([])).toBe(0);
  });
});

describe("goneByNextPick", () => {
  const base = { geomean: 38, sigma: 0.37, overdueHazard: 0.0085 };
  it("uses the lognormal hazard before the card's usual position", () => {
    const result = goneByNextPick({ ...base, pick: 30, picksUntilNextTurn: 20 })!;
    expect(result.overdue).toBe(false);
    expect(result.probability).toBeCloseTo(danger(30, 19, 38, 0.37), 10);
  });
  it("uses the measured rate once the card is overdue", () => {
    const result = goneByNextPick({ ...base, pick: 60, picksUntilNextTurn: 20 })!;
    expect(result.overdue).toBe(true);
    expect(result.probability).toBeCloseTo(1 - Math.pow(1 - 0.0085, 19), 10);
  });
  it("is 0 for back-to-back picks", () => {
    expect(goneByNextPick({ ...base, pick: 30, picksUntilNextTurn: 1 })!.probability).toBe(0);
  });
  it("is null when the seat never picks again or the card has no spread", () => {
    expect(goneByNextPick({ ...base, pick: 30, picksUntilNextTurn: null })).toBeNull();
    expect(goneByNextPick({ ...base, sigma: 0, pick: 30, picksUntilNextTurn: 20 })).toBeNull();
  });
});
```

Also move the existing `normalCdf` / `pickCdf` / `danger` tests from `worthModel.test.ts` into this file unchanged.

- [ ] **Step 2: Run** `pnpm vitest run src/core/pickTiming.test.ts` — expected: FAIL, module not found.
- [ ] **Step 3: Implement** the module per the Interfaces block. Move `erf`, `normalCdf`, `pickCdf`, `danger` out of `worthModel.ts`; `worthModel.ts` imports what it still needs from `./pickTiming`. Rename and export `weightedValues` → `weightedPositions` (field `value` → `position`) in `pickScore.ts`.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: all pass.
- [ ] **Step 5: Commit** — "Add the pick-timing math with per-card spread, the measured replacement for the worth model's pooled-spread danger."

---

### Task 2: One loader and one table builder

**Files:**
- Create: `src/core/db/queries/stats/draftHistories.ts`, `src/core/db/queries/stats/draftHistories.test.ts`, `src/core/timingTable.ts`, `src/core/timingTable.test.ts`

**Interfaces:**
- Consumes: Task 1; `sessionsAgoByDraft` (`src/core/draftSessions.ts`), `statsPhaseFilter` (`src/core/draftPhases.ts`), `pickScore`, `cardNameKey`, `isFrontFaceLand`, `parseBannedCards`, `getTotalPicks`.
- Produces, from `draftHistories.ts`:

```ts
export interface DraftHistory {
  draftId: string;
  draftDate: string;
  numSeats: number;
  picksPerPlayer: number;
  doublePickAfterRound: number | null;
  totalPicks: number;
  poolSize: number; // cards in the cube snapshot, as Pick Score uses it
  pool: Map<string, number>; // card name → qty
  bannedCardKeys: Set<string>; // cardNameKey of banned cards
  optedOutSeats: Set<number>;
  picks: { pickN: number; seat: number; cardName: string }[]; // ascending pickN
}
export async function loadDraftHistories(
  client: Client
): Promise<{ drafts: DraftHistory[]; landNames: Set<string> }>;
```

  Stats-phase drafts only. A fixed number of queries regardless of draft count (drafts, pool cards, picks, opt-outs — no per-draft queries). `picksPerPlayer` falls back to `ceil(max pickN / numSeats)` when the column is NULL. Card names are the canonical `cards.name`, with numeric duplicate suffixes already normalised as the other stats queries do.

- Produces, from `timingTable.ts`:

```ts
export interface CardTiming { geomean: number; sigma: number }
export interface TimingTable {
  cards: Map<string, CardTiming>; // keyed by card name
  pooledSigma: number;
  overdueHazard: number;
}
export function cardObservations(
  drafts: DraftHistory[]
): Map<string, { observations: DraftObservation[]; pickedPositions: number[] }>;
export function buildTimingTable(drafts: DraftHistory[], landNames: Set<string>): TimingTable;
```

  `cardObservations` is the one place the observation rules live:
  1. a draft contributes to a card only if the card is in that draft's pool;
  2. a draft in which the card is banned contributes nothing;
  3. a draft with any opted-out seat contributes its real picks but **no** unpicked observation;
  4. otherwise an unpicked card contributes one observation with empty `pickPositions` and that draft's `poolSize`.
  `sessionsAgo` comes from `sessionsAgoByDraft` over the drafts passed in. `geomean` is `pickScore(observations)` **unrounded**. `pooledSigma` uses non-land cards' picked positions. `overdueHazard` uses first copies in drafts with no opted-out seat, non-banned cards with a geomean.

- [ ] **Step 1: Write the failing tests.** `timingTable.test.ts`, with hand-built `DraftHistory` fixtures (a small `makeDraft` helper in the test file):

```ts
it("gives no unpicked observation from a draft with an opted-out seat", () => {
  const drafts = [
    makeDraft({ draftId: "a", pool: ["Bolt", "Swords"], picks: [[1, 1, "Bolt"]] }),
    makeDraft({ draftId: "b", pool: ["Bolt", "Swords"], picks: [[2, 2, "Bolt"]], optedOutSeats: [3] }),
  ];
  const swords = cardObservations(drafts).get("Swords")!;
  expect(swords.observations).toHaveLength(1); // draft "a" only
  expect(swords.observations[0].pickPositions).toEqual([]);
});
it("drops a draft in which the card was banned", () => {
  const drafts = [makeDraft({ draftId: "a", pool: ["Bolt"], picks: [], banned: ["Bolt"] })];
  expect(cardObservations(drafts).has("Bolt")).toBe(false);
});
it("ignores a card that was not in the draft's pool", () => { /* pick of a name absent from pool → no observation */ });
it("orders multiple copies by pick number", () => { /* qty 2, picked at 30 and 12 → pickPositions [12, 30] */ });
it("excludes lands from the pooled spread", () => { /* two-pick land + two-pick spell: pooledSigma equals the spell-only value */ });
it("matches pickScore and cardSpread for each card", () => {
  /* table.cards.get(name) equals { geomean: pickScore(obs), sigma: cardSpread(obs, table.pooledSigma) } */
});
it("estimates the overdue hazard from complete-record drafts only", () => { /* opted-out draft adds no exposure */ });
```

`draftHistories.test.ts`: follow the mock-client pattern of `src/core/db/queries/stats/worth.test.ts`. Assert stats-phase filtering, the NULL `picks_per_player` fallback (`numSeats 10`, max `pickN 450` → 45), `optedOutSeats`, `bannedCardKeys`, `landNames`, and that the number of `client.execute` calls does not grow when a second draft is added.

- [ ] **Step 2: Run** `pnpm vitest run src/core/timingTable.test.ts src/core/db/queries/stats/draftHistories.test.ts` — expected: FAIL.
- [ ] **Step 3: Implement** both files. Both are exported but not yet imported by app code; add them to knip's ignore **only if** knip flags them, and remove that entry in Task 5.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Load draft histories once and build the timing table from them, so the observation rules live in one place."

---

### Task 3: Pick Score artifact fix at the existing sites

**Files:**
- Modify: `src/core/getCards.ts` (`buildAllPicks`, ~340-392, and its caller), `src/core/db/queries/stats/pickStats.ts` (~100-235), `src/core/db/queries/stats/rankedAvailable.ts` (~425-446), their test files
- Create (if no equivalent exists in `src/core/db/queries/helpers.ts`): a helper `getDraftIdsWithOptOuts(client: Client): Promise<Set<string>>` in `helpers.ts`

**Interfaces:**
- Produces: no new public shape. Behaviour: in a draft with at least one `privacy_opt_outs` row, a card with no stored pick contributes **no** unpicked observation at any of the three sites; `rankedAvailable.ts`'s `geomean_pick` also skips drafts in which the card is banned (matching `pickStats.ts:137-145`).

- [ ] **Step 1: Write the failing tests** — one per site, in the existing test file for that site, using its existing fixture style:
  - `getCards`: two drafts with the same pool, one with an opt-out row; a card unpicked in both yields exactly one `wasPicked: false` entry / its `weightedGeomean` equals the single-observation value.
  - `pickStats`: same scenario via `getCardPickStats`; `weighted_geomean` equals the value computed without the opted-out draft's unpicked observation.
  - `rankedAvailable`: same scenario for `geomean_pick`; and a card banned in one draft gets no observation from it.
- [ ] **Step 2: Run** the three test files — expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Each site obtains the opt-out draft set once per call (one query, or from data it already loads) and skips unpicked observations for those drafts. `worth.ts` is left alone; it is deleted in Task 13.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass. Update any existing snapshot or expectation that encoded the old behaviour, and say which in the commit body.
- [ ] **Step 5: Commit** — "Stop scoring an opted-out seat's cards as unpicked: their picks are not stored, so the pool-size penalty was false for about a tenth of top cards in those drafts."

---

### Task 4: Per-card spread in the main table's pass

**Files:**
- Modify: `src/core/calculateStats.ts`, `src/core/getCards.ts`, `src/core/types.ts` (`CardStats`, `EnrichedCardStats`, `GetCardsParams`), `src/app/api/cards/route.ts`, `src/app/page.tsx`, `src/app/drafts/[id]/page.tsx`, tests

**Interfaces:**
- Consumes: `cardSpread`, `pooledSpread` (Task 1).
- Produces:
  - `calculateCardStats(picks: CardPick[], sessionsAgoByDraftId: Map<string, number>, timing?: { pooledSigma: number }): CardStats[]` — when `timing` is given, each `CardStats` carries `pickSpread: number` (`cardSpread` over the same observations as its `weightedGeomean`); omitted when `timing` is absent or `pooledSigma` is 0.
  - `GetCardsParams.includeTiming?: boolean`. When true, `getCards` computes `pooledSigma` over the selected drafts' picked positions of non-land cards and passes it down; `pickSpread` flows through to `EnrichedCardStats.pickSpread?: number`.
  - The three callers pass `includeTiming: process.env.NODE_ENV !== "production"`.

- [ ] **Step 1: Write the failing tests**

```ts
// calculateStats.test.ts
it("adds pickSpread from the same observations as the pick score", () => {
  const stats = calculateCardStats(picks, sessionsAgo, { pooledSigma: 0.5 });
  expect(stats[0].pickSpread).toBeCloseTo(cardSpread(observationsFor(picks, stats[0].cardName), 0.5), 10);
});
it("omits pickSpread without timing or without a pooled spread", () => {
  expect(calculateCardStats(picks, sessionsAgo)[0].pickSpread).toBeUndefined();
  expect(calculateCardStats(picks, sessionsAgo, { pooledSigma: 0 })[0].pickSpread).toBeUndefined();
});
// getCards.test.ts
it("returns pickSpread only when includeTiming is set", async () => { /* same fixture, both flags */ });
it("omits pickSpread when the selection is a single draft", async () => { /* no card picked twice → pooled 0 */ });
```

- [ ] **Step 2: Run** those test files — expected: FAIL.
- [ ] **Step 3: Implement.** Do not change `weightedGeomean`. The public payload in a production build must be byte-identical to before for the same data.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Compute each card's pick spread alongside its pick score so the usual range follows the same draft selection."

---

### Task 5: Timing table query and dev-only route

**Files:**
- Create: `src/core/db/queries/stats/timing.ts`, `src/core/db/queries/stats/timing.test.ts`, `src/app/api/cards/timing/route.ts`, `src/app/api/cards/timing/route.test.ts`

**Interfaces:**
- Consumes: `loadDraftHistories`, `buildTimingTable` (Task 2); `usualRange`, `DEFAULT_TOTAL_PICKS` (Task 1).
- Produces:

```ts
export interface TimingCard {
  card_name: string;
  geomean: number; // rounded to 0.1
  sigma: number;
  usual_range: { low: number; high: number } | null; // against DEFAULT_TOTAL_PICKS
}
export interface TimingTableResult {
  cards: TimingCard[];
  model: { pooledSigma: number; overdueHazard: number };
}
export async function getTimingTable(): Promise<TimingTableResult>;
/** @public Test hook */ export function _resetTimingCache(): void;
/** Unrounded table for server-side callers. */
export async function getTimingModel(): Promise<TimingTable>;
```

  Memoized exactly as `getWorthTable` is (`worth.ts:55-145`): keyed on `computeIngestionHash` of the stats-phase drafts, with the pending-promise guard.
- Route `GET /api/cards/timing`: 404 in production, otherwise `getTimingTable()` as JSON. Copy the structure and tests of `src/app/api/cards/worth/route.ts`.

- [ ] **Step 1: Write the failing tests** — memo hit makes no second DB read; a changed hash recomputes; route returns 404 when `NODE_ENV` is `production` and the table otherwise.
- [ ] **Step 2: Run** them — expected: FAIL.
- [ ] **Step 3: Implement.** Remove any knip ignore added in Task 2.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Serve the timing table from a dev-only route, replacing the worth table's role for local tooling."

---

### Task 6: Session report — rows and gated measures

**Files:**
- Create: `scripts/lib/statsValidation/folds.ts`, `wheelRows.ts`, `baseRate.ts`, `scoring.ts`, `rangeCoverage.ts` (+ a `.test.ts` beside each), `scripts/stats-validate.ts`
- Modify: `package.json` (add `"stats:validate": "tsx scripts/stats-validate.ts"`)

**Interfaces:**
- Consumes: `DraftHistory`, `loadDraftHistories`, `buildTimingTable`, `TimingTable`; `goneByNextPick`, `usualRange`; `derivePickSeat`, `picksUntilNextTurn` (`src/core/snakeDraft.ts`); `weightedPositions`.
- Produces:

```ts
// folds.ts
export const MIN_TRAIN_SESSIONS = 3;
export const MIN_TRAIN_DRAFTS = 8;
export interface Fold { sessionDate: string; train: DraftHistory[]; targets: DraftHistory[]; scored: boolean }
export function buildFolds(drafts: DraftHistory[]): Fold[];
// one fold per session date that has at least one earlier draft; `scored` when both minimums hold

// wheelRows.ts
export interface WheelRow {
  sessionDate: string; draftId: string; completeRecord: boolean;
  seat: number; pick: number; window: number; round: number;
  cardName: string; predicted: number; overdue: boolean; taken: boolean;
}
export function wheelRows(fold: Fold, table: TimingTable): WheelRow[];

// baseRate.ts
export function windowBucket(window: number): number; // 1-4 → 0, 5-9 → 1, 10-14 → 2, 15-19 → 3, 20+ → 4
export function stageBucket(round: number): number; // ceil(round / 5)
export function baseRatePredictor(earlierRows: WheelRow[]): (row: WheelRow) => number;
// take rate of earlier rows in the same (stageBucket, windowBucket); buckets under 200 rows use the overall earlier rate

// scoring.ts
export function logLoss(rows: { predicted: number; taken: boolean }[]): number; // p clipped to [1e-6, 1 − 1e-6]
export function calibrationBands(rows: WheelRow[]): { band: number; rows: number; predicted: number; observed: number }[];
export function pairedBootstrap(byDraft: Map<string, { a: number[]; b: number[] }>, iterations: number, seed: number): { low: number; high: number };
// 95% percentile interval of mean(a) − mean(b), resampling drafts

// rangeCoverage.ts
export type RangeMethod = "lognormal" | "empirical";
export function empiricalRange(observations: DraftObservation[], totalPicks: number): { low: number; high: number } | null;
// weighted 10th and 90th percentiles of weightedPositions; null under 5 observations
export function rangeCoverage(fold: Fold, table: TimingTable, method: RangeMethod): { inside: number; picked: number };
```

**Row rules (`wheelRows`).** For each target draft, each pick number `n` from 1 to `totalPicks`, with `seat = derivePickSeat(n, …).seat`: skip if the seat is opted out; `until = picksUntilNextTurn(n, seat, …)`; skip if `until` is null or `until − 1 < 1`. For each pool card that is not banned, has a table entry, and whose **first copy** is still available after pick `n − 1` and was not the card taken at pick `n`: `predicted = goneByNextPick(...)`; `taken` = first copy taken at a pick in `[n + 1, n + until − 1]`. `completeRecord` = the draft has no opted-out seat.

**Fixed gates (constants in `scripts/stats-validate.ts`, values from the spec — do not tune):**

```ts
const CALIBRATION_BAND_MIN_ROWS = 300;
const CALIBRATION_TOLERANCE = 0.1;
const OVERDUE_TOLERANCE = 0.05;
const RANGE_COVERAGE_POOLED = { min: 0.75, max: 0.85 };
const RANGE_COVERAGE_NEWEST = { min: 0.7, max: 0.9 };
const BOOTSTRAP_ITERATIONS = 2000;
const PRNG_SEED = 42;
```

**The script:** `loadDraftHistories` once; `buildFolds`; per fold `buildTimingTable(fold.train, landNames)`; rows for every fold; base rate for a fold from all earlier folds' complete-record rows. Gates are evaluated on scored folds' complete-record rows:
1. pooled log loss lower than the base rate's, and the paired bootstrap interval of (model − base rate) entirely below 0;
2. every calibration band with ≥ 300 rows within 0.10; overdue rows as one group within 0.05;
3. newest scored session: log loss ≤ base rate's;
4. range coverage 75–85% pooled and 70–90% for the newest scored session, for the method named by `RANGE_METHOD` (a constant in the script, initially `"lognormal"`); the report always prints both methods.

Print a readable report (one section per gate with PASS/FAIL, then the same measures for drafts with a redacted seat, ungated). Exit code 1 if any gate fails, 0 otherwise. Reuse the seeded PRNG approach in `scripts/worth-validate.ts`.

- [ ] **Step 1: Write the failing tests** for the pure modules, with small hand-built fixtures:

```ts
// wheelRows.test.ts
it("skips an opted-out seat's turns", () => { /* 4-seat draft, seat 2 opted out → no rows with seat 2 */ });
it("skips back-to-back picks", () => { /* snake turn: seat 4 at picks 4 and 5 → no rows at pick 4 */ });
it("uses the draft's own snake settings for the window", () => { /* 8 seats: seat 1 at pick 1 → window 14 */ });
it("marks a card taken only when someone takes it before the seat's next turn", () => {
  /* card first taken at n + window → taken true; at n + window + 1 (the seat's own next pick) → false */
});
it("leaves out the card the seat itself takes at this pick", () => {});
it("follows only the first copy of a multi-copy card", () => {});
// baseRate.test.ts
it("falls back to the overall rate for a thin bucket", () => {});
// scoring.test.ts
it("computes log loss with clipping", () => {
  expect(logLoss([{ predicted: 0.5, taken: true }, { predicted: 0, taken: false }])).toBeCloseTo(Math.log(2) / 2, 5);
});
it("bootstrap interval excludes 0 when every draft favours a", () => {});
// rangeCoverage.test.ts
it("counts only picked first copies", () => {});
it("returns null for the empirical range under 5 observations", () => {});
// folds.test.ts
it("scores a session only with 3 earlier sessions and 8 earlier drafts", () => {});
```

- [ ] **Step 2: Run** `pnpm vitest run scripts/lib/statsValidation` — expected: FAIL.
- [ ] **Step 3: Implement** the modules and the script.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass. Then run the script offline against the snapshot the coordinator supplies and paste its full output into the task report. **Do not change any gate constant, whatever it prints.**
- [ ] **Step 5: Commit** — "Add a session report whose gates are fixed in advance and whose exit code reflects them; the old validator could not fail."

---

### Task 7: First measured run — decide the range method (coordinator checkpoint)

Not delegated. The coordinator reads Task 6's output and:

- [ ] **Step 1:** Compare pooled range coverage for the two methods. Set `RANGE_METHOD` (script) to the one closer to 80%. If that is `"empirical"`, move `empiricalRange` to `src/core/pickTiming.ts`, export `export const RANGE_METHOD` there, and have Tasks 5, 9 and 12 use it (the table's range then needs each card's weighted quantiles carried beside `pickSpread`; add `pickRange?: { low: number; high: number }` to `CardStats` in the same pass as Task 4).
- [ ] **Step 2:** If any gone-by-next-pick gate fails: add a task implementing the spec's single fallback — a monotone recalibration learned on earlier folds only — re-run, and if it still fails, **stop and report to the owner**; the column does not ship and Tasks 9 and 12 drop it. If the overdue gate alone fails, first try the one pre-declared refinement: two hazards, for `1 ≤ pick/geomean < 2` and `pick/geomean ≥ 2`.
- [ ] **Step 3:** If the range gate fails under both methods: stop and report to the owner; the range does not ship.
- [ ] **Step 4:** Record the run's numbers in a "First measured run" section appended to the spec, and commit.

---

### Task 8: Session report — forecast, movers and tracked leads

**Files:**
- Create: `scripts/lib/statsValidation/forecast.ts`, `movers.ts`, `leads.ts`, `deckOutcomes.ts` (+ tests)
- Modify: `scripts/stats-validate.ts`

**Interfaces:**
- Consumes: Task 6 folds and tables; `inferSeatColors` (`src/core/db/queries/helpers.ts`); the deck and match loading already used by `src/core/db/queries/stats/worth.ts` (read it for the queries; that file is deleted in Task 13, so copy what is needed, do not import it).
- Produces:

```ts
// forecast.ts
export function forecastScores(fold: Fold, table: TimingTable): { draftId: string; maeLn: number; biasLn: number; spearman: number }[];
// first copies; maeLn/biasLn over picked cards (bias = mean ln(actual) − ln(geomean)); Spearman over all priced pool cards, unpicked tied at the worst rank

// movers.ts
export interface Mover { cardName: string; direction: "earlier" | "later"; positions: (number | null)[]; range: { low: number; high: number } }
export function biggestMovers(targets: DraftHistory[], table: TimingTable, method: RangeMethod): Mover[];
// needs ≥ 2 complete-record pods; a card qualifies when it is below `low` in every pod, or above `high` (or unpicked) in every pod; sorted by mean |ln(position / geomean)| descending
export function crossPodAgreement(targets: DraftHistory[]): number | null; // mean pairwise Spearman of first-copy positions over cards picked in both pods

// deckOutcomes.ts
export interface DeckOutcome { draftId: string; seat: number; label: string; wins: number; losses: number; cards: { name: string; qty: number; colorIdentity: string[]; isLand: boolean }[] }
export async function loadDeckOutcomes(client: Client): Promise<DeckOutcome[]>; // maindeck only, stats-phase drafts, fixed number of queries

// leads.ts
export function withinDraftCoefficients(rows: { draftId: string; y: number; weight: number; x: number[] }[]): number[];
// WLS after demeaning y and every x within draft using the weights
export function trackedLeads(decks: DeckOutcome[], priceByDraft: Map<string, TimingTable>, iterations: number, seed: number):
  { offColor: Estimate; priceToWins: Estimate; decks: number };
export interface Estimate { points: number; low: number; high: number } // win-rate points per unit, 95% draft bootstrap
```

  Lead definitions (pre-registered; do not adjust to chase the reference): `y` = game win rate, weight = games; decks with 0 games dropped. `meanLnPrice` = mean of `ln(geomean / 10)` over priced non-land maindeck cards, using the table of the fold in which the deck's draft is a target (any fold, scored or not). **Off-color:** `x = [labelLength, nOffColor, nMulticolor, nColorlessNonLand, meanLnPrice]`, report the `nOffColor` coefficient; off-color = non-land card whose identity is not contained in the label's letters. **Price-to-wins:** `x = [meanLnPrice]`. Counts are qty-weighted.

  The report adds: per-session forecast table (reference from the review, before Task 3's fix: 0.397 / −0.089 / 0.679); movers for the newest session with cross-pod agreement; the two leads with intervals beside the review's reference values (−1.65 [−2.57, −0.90] and −17.5 [−26.5, −8.3]). None of this affects the exit code.

- [ ] **Step 1: Write the failing tests**

```ts
it("recovers a known within-draft slope", () => {
  // two drafts with different intercepts, y = intercept + 2·x exactly → [2]
});
it("counts a multicolor card as off-color when one of its colors is outside the label", () => {});
it("never counts colorless as off-color", () => {});
it("lists a card as a mover only when every pod agrees on the direction", () => {});
it("treats unpicked as later than the range", () => {});
it("returns no movers for a single-pod session", () => {});
it("ties unpicked cards at the worst rank for Spearman", () => {});
```

- [ ] **Step 2: Run** `pnpm vitest run scripts/lib/statsValidation` — expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the four checks, then the script offline; paste the output in the task report.
- [ ] **Step 5: Commit** — "Report pick-score forecast error, the session's movers and two pre-registered leads, so re-ratings are visible and later sessions test the leads instead of mining them."

---

### Task 9: Card table — usual range and gone-by-next-pick

**Files:**
- Create: `src/app/components/pickTimingCells.ts`, `src/app/components/pickTimingCells.test.ts`
- Modify: `src/app/components/CardTable.tsx` (~95-110 current pick; ~255-390 local columns), `src/app/components/CardTable.test.tsx`, `src/app/stores/cardStore.ts`, `src/app/stores/cardStore.test.ts`, `src/app/components/Settings.tsx`

**Interfaces:**
- Consumes: `EnrichedCardStats.pickSpread` (Task 4); `GET /api/cards/timing` (Task 5); `usualRange`, `goneByNextPick`, `DEFAULT_TOTAL_PICKS`; `picksUntilNextTurn`, `getTotalPicks`.
- Produces:
  - Store: `timingModel: { overdueHazard: number } | null`, `fetchTimingModel(): Promise<void>` (same hash-guarded pattern as `fetchWorthTable`, same subscription trigger, reads `model` from `/api/cards/timing`); `desirePickOverride` / `setDesirePickOverride` renamed `timingPickOverride` / `setTimingPickOverride`.
  - `pickTimingCells.ts`:

```ts
export interface TimingContext {
  pick: number; // evaluation pick
  picksUntilNextTurn: number | null; // from the selected seat; 2 × numSeats with no seat
  totalPicks: number;
  overdueHazard: number;
}
export function formatUsualRange(range: { low: number; high: number } | null): string; // "24–61" (en dash) or "—"
export function goneCell(card: { weightedGeomean: number; pickSpread?: number }, firstCopyTaken: boolean, context: TimingContext | null):
  { value: number | null; label: string }; // label "71%", "15% (overdue)" or "—"
```

  Table: the Worth, PVI and Desire columns are removed; "Usual range" (sorts by `low`, missing last) and "Gone by next pick (n)" (sorts by `value`, missing last) take their place, local-only as before. `context` is null — and the gone column shows "—" — when `timingModel` is null. `firstCopyTaken` is true when any copy of the card has been taken in the active draft. The seat's window comes from the active draft's `numSeats`, `picksPerPlayer` and `doublePickAfterRound` and the selected seat (`useDraftStore`); with no seat, `2 × numSeats`; with no draft, pick 1 and `numSeats` 10.

- [ ] **Step 1: Write the failing tests**

```ts
// pickTimingCells.test.ts
it("formats a range with an en dash", () => expect(formatUsualRange({ low: 24, high: 61 })).toBe("24–61"));
it("shows a dash without a spread", () => {
  expect(goneCell({ weightedGeomean: 38 }, false, context).label).toBe("—");
});
it("shows a dash once the first copy is taken", () => {
  expect(goneCell({ weightedGeomean: 38, pickSpread: 0.37 }, true, context).label).toBe("—");
});
it("labels overdue cards", () => {
  expect(goneCell({ weightedGeomean: 38, pickSpread: 0.37 }, false, { ...context, pick: 60 }).label).toMatch(/^\d+% \(overdue\)$/);
});
it("shows 0% for back-to-back picks and a dash at the seat's last pick", () => {});
// CardTable.test.tsx (existing virtualizer-stub style)
it("renders the range and gone columns on localhost and neither off it", () => {});
it("recomputes the gone column when the pick override changes", () => {});
it("uses an 8-seat draft's own window", () => {});
```

- [ ] **Step 2: Run** those files — expected: FAIL.
- [ ] **Step 3: Implement.** Keep `worthCards` / `worthModel` / `fetchWorthTable` in the store for now — the modal and deck builder still read them (Tasks 10, 11). `desireCurve.ts` stays until Task 10.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Show each card's usual pick range and the measured chance it is gone before the next pick, in place of the retired Worth, PVI and Desire columns."

---

### Task 10: Card modal — "Played with"

**Files:**
- Create: `src/core/partners.ts`, `src/core/partners.test.ts`, `src/core/db/queries/partners.ts`, `src/core/db/queries/partners.test.ts`, `src/app/api/cards/partners/route.ts`, `src/app/api/cards/partners/route.test.ts`
- Modify: `src/app/components/CardStatsModal.tsx` (remove the "Worth Model" block ~353-413 and the chart; add the section), `CardStatsModal.test.tsx`, `src/app/stores/cardStore.ts`
- Delete: `src/app/components/DesireCurveChart.tsx`, `src/app/components/desireCurve.ts`, `src/app/components/desireCurve.test.ts`

**Interfaces:**
- Produces:

```ts
// src/core/partners.ts
export const PARTNER_MIN_DECKS_TOGETHER = 5;
export const PARTNERS_SHOWN = 3;
export interface PartnerEntry { cardName: string; decksTogether: number; decksWithCard: number; expected: number }
export function computePartners(
  decks: { label: string; cards: string[] }[], // distinct non-land maindeck card names
  options?: { minTogether?: number; shown?: number }
): Map<string, PartnerEntry[]>;
// expected e_AB = Σ_label N_label · p_A(label) · p_B(label); rank by decksTogether − expected, descending;
// keep partners with decksTogether ≥ minTogether and a positive excess; at most `shown`

// src/core/db/queries/partners.ts
export async function getPartners(cardName: string): Promise<PartnerEntry[]>;
// memoized whole-table on the same deck_hashes fingerprint winStats.ts uses; lookup by cardNameKey
```

  Route `GET /api/cards/partners?card_name=…`: 404 in production; 400 without `card_name`; `{ partners: PartnerEntry[] }`.
  Store: `selectCard` also fetches partners when `isLocalClient()`, into `cardPartners: PartnerEntry[]`; cleared by `clearSelectedCard`.
  Modal: section "Played with", rows `name · "18 of 28" · status`. Status from the active draft: "available", "taken, pick N", or "not in this cube"; the status column is omitted with no draft selected. The section is omitted when there are no partners. The GPWR row stays.

- [ ] **Step 1: Write the failing tests**

```ts
// partners.test.ts
const decks = [
  { label: "W", cards: ["A", "B"] }, { label: "W", cards: ["A", "B"] },
  { label: "W", cards: ["A", "C"] }, { label: "W", cards: ["C"] },
  { label: "U", cards: ["B"] }, { label: "U", cards: ["B", "C"] },
];
it("ranks by decks together beyond what colors explain", () => {
  const partners = computePartners(decks, { minTogether: 1 }).get("A")!;
  expect(partners).toEqual([{ cardName: "B", decksTogether: 2, decksWithCard: 3, expected: 1.5 }]);
  // C: together 1, expected 1.5 → negative excess, not listed
});
it("requires the minimum decks together", () => {
  expect(computePartners(decks).get("A") ?? []).toEqual([]);
});
it("shows at most three", () => {});
// modal
it("lists partners with their status in the active draft", () => {});
it("omits the status column with no draft selected and the section with no partners", () => {});
it("no longer renders the Worth Model block", () => {});
```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.** Decks: one per (draft, seat) in stats-phase drafts, zone `deck`, non-land (`isFrontFaceLand`), label from `inferSeatColors`.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass (the deleted desire files have no remaining importers).
- [ ] **Step 5: Commit** — "Show the cards a card is most often played with, as a description of what gets built together; the desire chart and worth block go with the stats they displayed."

---

### Task 11: Deck builder — off-color count

**Files:**
- Create: `src/core/offColor.ts`, `src/core/offColor.test.ts`
- Modify: `src/app/components/deck-builder/DeckBuilderPanel.tsx`, `DeckZone.tsx`, `DeckColumn.tsx`, `DeckCard.tsx` and their tests; `src/app/stores/cardStore.ts` (+ test)
- Delete if left unused: `src/app/components/worthFormat.ts`

**Interfaces:**
- Produces: `countOffColorCards(cards: { colorIdentity: string[]; isLand: boolean }[]): number` — label from `inferDeckColor` over the non-land cards' color counts (a multicolor card counts toward each of its colors, as `inferSeatColors` does); returns the number of non-land cards whose identity is not contained in the label. Colorless never counts.
- Deck builder: a local-only readout "Off-color cards: N" for the maindeck. The hover Worth line and every `worth` / `worthCards` prop are removed. With that, the store's `worthCards`, `worthModel`, `fetchWorthTable` and their subscription have no consumers: remove them.

- [ ] **Step 1: Write the failing tests**

```ts
it("counts nothing in a two-color deck built from its two colors", () => {
  expect(countOffColorCards([...cards(10, ["W"]), ...cards(4, ["R"])])).toBe(0); // 0.4 ≥ 0.3 → label WR
});
it("counts a light splash as off-color", () => {
  expect(countOffColorCards([...cards(10, ["W"]), ...cards(2, ["R"])])).toBe(2); // 0.2 < 0.3 → label W
});
it("counts a gold card with one color outside the label", () => {
  expect(countOffColorCards([...cards(10, ["W"]), ...cards(1, ["W", "R"])])).toBe(1);
});
it("ignores colorless cards and lands", () => {});
it("is 0 for an empty deck", () => {});
// panel
it("shows the readout on localhost only", () => {});
```

- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Add an off-color count to the deck builder and drop the hover worth; the count is a neutral description, backed by a lead the session report keeps testing."

---

### Task 12: Ranked endpoint

**Files:**
- Modify: `src/core/db/queries/stats/rankedAvailable.ts`, `rankedAvailable.test.ts`, `src/app/api/drafts/[id]/available/ranked/route.ts`, `route.test.ts`

**Interfaces:**
- Consumes: `getTimingModel()` (Task 5), `goneByNextPick`, `usualRange`, `picksUntilNextTurn`, `getTotalPicks`.
- Produces — per card, present only with the dev-only flag: `usual_range: { low: number; high: number } | null`, `gone_by_next_pick: number | null`, `overdue: boolean | null`. Top-level `horizon` stays. Removed: `worth`, `danger`, `pick_value`, `color_flag`, `first_pick_score`, `pair_supply`, the `committed_colors` parameter, the `pick_value` and `first_pick_score` sort values, and `buildWorthContext`. Request flag `include_worth` is renamed `include_timing`. New sort value `gone_by_next_pick` (descending, nulls last), dev-only like the ones it replaces. Public sorts `geomean_pick`, `win_rate`, `play_rate` are unchanged. Timing uses the unrounded table (all stats-phase drafts) and the draft's own `totalPicks`; the seat-aware window logic at ~122-131 and ~503-506 is kept.

- [ ] **Step 1: Write the failing tests** — fields present with the flag and absent without; `sort_by=gone_by_next_pick` orders descending; `sort_by=pick_value` and `first_pick_score` now return 400; production returns 400 for `gone_by_next_pick`; an 8-seat draft with `seat` set uses its own window; the seat's final pick yields `gone_by_next_pick: null`; an overdue card reports `overdue: true` and `1 − (1 − hazard)^window`.
- [ ] **Step 2: Run** — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass.
- [ ] **Step 5: Commit** — "Rank available cards by the measured chance they are gone, replacing pick_value and first_pick_score, which rested on win rates the data cannot support."

---

### Task 13: Retire the worth model

**Files:**
- Delete: `src/core/worthModel.ts`, `src/core/worthModel.test.ts`, `src/core/db/queries/stats/worth.ts`, `worth.test.ts`, `src/app/api/cards/worth/` (route + test), `scripts/worth-validate.ts`
- Modify: `package.json` (remove `worth:validate`), `scripts/export-card-csv.ts`, `CLAUDE.md`, `README.md` (if it mentions the worth model), `todo.md` (remove the `worth.ts:406` item)

**Interfaces:**
- `scripts/export-card-csv.ts`: columns become `Card Name, MV, Type, Colors, In Cube, P#, Usual Range, GPWR, GPWR Seats`. The card universe (current cube plus every stats-phase draft's pool) comes from `loadDraftHistories`; `Usual Range` from `getTimingTable`. PVI, Rating and `RATING_BANDS` are removed.
- `CLAUDE.md`: project structure (`pickTiming.ts`, `timingTable.ts`, `partners.ts`, `offColor.ts`, `stats/draftHistories.ts`, `stats/timing.ts`, `scripts/lib/statsValidation/`, `stats-validate`); Key Commands (`pnpm stats:validate` — run after a session's picks and decklists are in; exits non-zero when a displayed prediction fails its gate); dev-only routes (`/api/cards/timing`, `/api/cards/partners`; `/api/cards/worth` removed); the ranked row of the REST table; the unpicked-penalty paragraph (redacted-draft rule); add the spec and this plan to the lists. Remove the sentence claiming `worth:validate` gates on a pinned minimum.

- [ ] **Step 1:** `grep -rn "worthModel\|stats/worth\|getWorthTable\|WorthCard" src scripts` — expected: only the files listed for deletion and `export-card-csv.ts`. If anything else appears, an earlier task missed a consumer; fix it there first.
- [ ] **Step 2:** Rework `export-card-csv.ts`; delete the files; update the docs.
- [ ] **Step 3: Run** `pnpm typecheck && pnpm lint && pnpm knip && pnpm test` — expected: pass. Run the export offline against the snapshot and confirm the header row.
- [ ] **Step 4: Commit** — "Remove the worth model: its fitted values could not be told apart from deck-clustering noise, and nothing reads it any more."

---

### Task 14: MCP server and skill (`/Users/arpanet/code/rtb-mcp-server`)

**Files:**
- Modify: `src/tools.ts`, `src/tools.test.ts`, `src/client.ts` / `client.test.ts` and `fixtures` where they carry worth fields, `skill/SKILL.md`, `README.md`, `CLAUDE.md` if they list the tools

**Interfaces:**
- Consumes: `GET /api/cards/timing` (`TimingTableResult`) and the ranked endpoint of Task 12.
- Produces:
  - `get_worth_table` → `get_timing_table` (returns the timing table; `sort_by`: `geomean` | `sigma`, default `geomean`; same `limit` handling). `WorthSortKey` and `limitWorthResults` replaced by timing equivalents.
  - `rank_available_cards`: `sort_by` drops `pick_value` / `first_pick_score`, adds `gone_by_next_pick`; drops `committed_colors`; sends `include_timing`.
  - `skill/SKILL.md`, per spec §5:
    - Remove: the `worth`, `pvi`, `desire / danger`, `color_flag`, `pair_supply` and model-parameter bullets; the "Pick Recommendations (Worth Model)" section; "NEVER advise waiting on a card because it has already wheeled"; "gate it with win rate"; "Check stats across multiple color filters before committing".
    - Add definitions: **usual_range** (where the card goes four times in five); **gone_by_next_pick** (measured chance it is taken before the user's next turn; checked every session by `pnpm stats:validate`); **overdue** (past its usual position — such a card is still there next turn about four times in five; say so plainly and let the user decide whether to take that bet).
    - Replace the recommendation procedure: session startup fetches `get_timing_table` (fall back to the raw stats tools if it errors); `rank_available_cards` with `seat`, `before_pick_n`, `sort_by: "gone_by_next_pick"`; rank by deck-plan fit and replaceability first, then among wanted cards take the one most likely to be gone and float the ones likely to wheel; a named-opponent read still overrides the market number. Output table: `Card | Usual range | Gone by next pick | Fit | Threat`.
    - `win_rate`: describe as a record with wide uncertainty (a card's games share a handful of decks), never a ranker or tiebreaker.

- [ ] **Step 1: Write the failing tests** in `src/tools.test.ts` — `get_timing_table` exists and `get_worth_table` does not; `rank_available_cards` rejects `pick_value`, accepts `gone_by_next_pick`, and sends `include_timing`.
- [ ] **Step 2: Run** `npm test` — expected: FAIL.
- [ ] **Step 3: Implement** and rewrite the skill sections.
- [ ] **Step 4: Run** `npm test && npm run build` (and lint/typecheck scripts if `package.json` has them) — expected: pass. `grep -n -i "worth\|pvi\|desire\|pick_value\|first_pick_score\|color_flag\|pair_supply" skill/SKILL.md src/*.ts` — expected: no matches.
- [ ] **Step 5: Commit** (on branch `pick-timing-board` in this repo) — "Point the draft assistant at pick ranges and measured wheel odds; it was ranking by numbers the review could not support."

---

### Task 15: Whole-branch verification (coordinator)

- [ ] **Step 1:** In `read-the-bones`: `pnpm precommit` — expected: typecheck, lint, knip, unit and e2e all pass (`npx playwright install chromium` once if needed).
- [ ] **Step 2:** `pnpm -s stats:validate` offline against the snapshot — expected: every gate PASS, exit 0. Paste the report.
- [ ] **Step 3:** A production build must not expose anything new: with `NODE_ENV=production`, the route tests for `/api/cards/timing` and `/api/cards/partners` return 404 and `/api/cards` carries no `pickSpread` (covered by Tasks 4, 5, 10 — confirm they ran).
- [ ] **Step 4:** Whole-branch code review on the most capable model, both repos, against the spec.
- [ ] **Step 5:** Report to the owner: what shipped, the session report's numbers, anything that did not ship and why. Do not push.
