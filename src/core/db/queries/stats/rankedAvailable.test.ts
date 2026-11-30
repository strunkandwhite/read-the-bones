/**
 * Integration tests for the ranked-available timing extensions against
 * in-memory libsql: the timing-model join, the window to the asking seat's
 * next turn (with and without a seat), overdue behaviour, nulls-last
 * sorting, and the no-include_timing regression path.
 *
 * The timing model itself is covered by timingTable.test.ts; here
 * getTimingModel is mocked with a hand-built table so every joined value is
 * deterministic.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Client } from "@libsql/client";
import {
  createMemDb,
  insertCard,
  insertCubeSnapshot,
  insertCubeCard,
  insertDraft,
  insertPickEvent,
  insertDeckCard,
  insertMatch,
  insertPrivacyOptOut,
} from "../../__tests__/testDb";
import { danger, timingWindow } from "../../../pickTiming";
import { derivePickSeat } from "../../../snakeDraft";
import { goneCell } from "@/app/components/pickTimingCells";
import type { CardTiming, TimingTable } from "../../../timingTable";

// rankAvailableCards calls getClient() internally — redirect to the memdb.
vi.mock("../../client", () => ({
  getClient: vi.fn(),
}));
// The timing model is assembled from every stats-phase draft and belongs to
// its own tests — serve a canned table so joined fields are exact.
vi.mock("./timing", () => ({
  getTimingModel: vi.fn(),
}));
import { getClient } from "../../client";
import { getTimingModel } from "./timing";
import { rankAvailableCards } from "./rankedAvailable";

const SIGMA = 0.5;
const OVERDUE_HAZARD = 0.1;

function makeTiming(overrides: Partial<CardTiming> = {}): CardTiming {
  return { geomean: 10, sigma: SIGMA, range: null, ...overrides };
}

// Timing fixture joined against the cube below:
//   Alpha  geo 5, usual range 2.2–9.6 (unclipped)
//   Beta   geo 100, no range
//   gamma  geo 30 — keyed in lower case; the cube card is "Gamma"
//   Nully  geo 0 — no usable geomean: both chance fields null
//   Delta  absent from the model entirely
function timingTableFixture(): TimingTable {
  return {
    cards: new Map<string, CardTiming>([
      ["Alpha", makeTiming({ geomean: 5, range: { low: 2.2, high: 9.6 } })],
      ["Beta", makeTiming({ geomean: 100 })],
      ["gamma", makeTiming({ geomean: 30 })],
      ["Nully", makeTiming({ geomean: 0, sigma: 0 })],
    ]),
    pooledSigma: SIGMA,
    overdueHazard: OVERDUE_HAZARD,
    maxTotalPicks: 450,
  };
}

let db: Client;

beforeEach(async () => {
  vi.clearAllMocks();
  db = await createMemDb();
  vi.mocked(getClient).mockResolvedValue(db);
  vi.mocked(getTimingModel).mockResolvedValue(timingTableFixture());
});

// Five-card cube on a 10-seat, 45-picks-per-player draft. No picks are
// seeded, so every card is available at any before_pick_n.
async function seedDraft(numSeats = 10): Promise<void> {
  await insertCard(db, 1, "Alpha");
  await insertCard(db, 2, "Beta");
  await insertCard(db, 3, "Gamma");
  await insertCard(db, 4, "Delta");
  await insertCard(db, 5, "Nully");
  await insertCubeSnapshot(db, 1);
  for (const cardId of [1, 2, 3, 4, 5]) {
    await insertCubeCard(db, 1, cardId);
  }
  await insertDraft(db, "d1", { numSeats, cubeSnapshotId: 1 });
}

function findCard(result: Awaited<ReturnType<typeof rankAvailableCards>>, name: string) {
  const card = result.cards.find((c) => c.card_name === name);
  expect(card, `card ${name} missing from result`).toBeDefined();
  return card!;
}

describe("rankAvailableCards timing extensions", () => {
  it("does not fetch the timing model or emit timing fields when include_timing is not set (regression)", async () => {
    await seedDraft();

    const result = await rankAvailableCards({ draft_id: "d1", before_pick_n: 1 });

    expect(getTimingModel).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty("horizon");
    expect(result.cards.length).toBe(5);
    for (const card of result.cards) {
      expect(card).not.toHaveProperty("usual_range");
      expect(card).not.toHaveProperty("gone_by_next_pick");
      expect(card).not.toHaveProperty("overdue");
    }
  });

  it("joins usual_range, gone_by_next_pick and overdue per card from the timing model", async () => {
    await seedDraft();

    const result = await rankAvailableCards({
      draft_id: "d1",
      before_pick_n: 1,
      seat: 1,
      include_timing: true,
    });

    expect(getTimingModel).toHaveBeenCalledTimes(1);

    // Seat 1 at pick 1 next acts at pick 20: 19 picks away, window 18.
    const alpha = findCard(result, "Alpha");
    expect(alpha.usual_range).toEqual({ low: 2, high: 10 });
    expect(alpha.gone_by_next_pick).toBeCloseTo(danger(1, 18, 5, SIGMA), 10);
    expect(alpha.overdue).toBe(false);

    // A card with no recorded range has no usual range, but still has a chance.
    const beta = findCard(result, "Beta");
    expect(beta.usual_range).toBeNull();
    expect(beta.gone_by_next_pick).toBeCloseTo(danger(1, 18, 100, SIGMA), 10);

    // Found though the model keys it in a different case.
    expect(findCard(result, "Gamma").gone_by_next_pick).toBeCloseTo(danger(1, 18, 30, SIGMA), 10);

    // No usable geomean: nothing to say about when it goes.
    const nully = findCard(result, "Nully");
    expect(nully.gone_by_next_pick).toBeNull();
    expect(nully.overdue).toBeNull();

    // Absent from the model: all three fields null.
    const delta = findCard(result, "Delta");
    expect(delta.usual_range).toBeNull();
    expect(delta.gone_by_next_pick).toBeNull();
    expect(delta.overdue).toBeNull();
  });

  it("reports an overdue card with the measured per-pick rate over the window", async () => {
    await seedDraft();

    const result = await rankAvailableCards({
      draft_id: "d1",
      before_pick_n: 21,
      seat: 1,
      include_timing: true,
    });

    // Seat 1 at pick 21 next acts at pick 40: window 18. Alpha (geo 5) is long
    // overdue, so the measured hazard applies rather than the lognormal.
    const alpha = findCard(result, "Alpha");
    expect(alpha.overdue).toBe(true);
    expect(alpha.gone_by_next_pick).toBeCloseTo(1 - Math.pow(1 - OVERDUE_HAZARD, 18), 10);
  });

  describe("window to the next turn", () => {
    it("measures to the seat's NEXT turn, counting before_pick_n as spent", async () => {
      await seedDraft();

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 1,
        seat: 1,
        include_timing: true,
      });

      expect(result.horizon).toBe(19);
      expect(result.timing_pick).toBe(1);
    });

    it("measures from the seat's own next pick when another seat is on the clock", async () => {
      await seedDraft();

      // Seat 5 is on the clock at pick 5; seat 6 picks at 6 and next at 15.
      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 5,
        seat: 6,
        include_timing: true,
      });

      expect(result.timing_pick).toBe(6);
      expect(result.horizon).toBe(9);
      const gamma = findCard(result, "Gamma");
      expect(gamma.gone_by_next_pick).toBeGreaterThan(0);
      expect(gamma.gone_by_next_pick).toBeCloseTo(danger(6, 8, 30, SIGMA), 10);
      expect(findCard(result, "Beta").gone_by_next_pick).toBeGreaterThan(0);
    });

    it("gives the card table's number for the same card, seat and draft state", async () => {
      await seedDraft();

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 5,
        seat: 6,
        include_timing: true,
      });

      // The card table builds its context from the same window and passes the
      // card's geomean and spread to the same cell function.
      const window = timingWindow({
        currentPick: 5,
        seat: 6,
        draft: { numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: null },
      })!;
      const tableCell = goneCell({ weightedGeomean: 30, pickSpread: SIGMA }, false, {
        pick: window.timingPick,
        picksUntilNextTurn: window.picksUntilNextTurn,
        totalPicks: 450,
        overdueHazard: OVERDUE_HAZARD,
      });
      expect(findCard(result, "Gamma").gone_by_next_pick).toBe(tableCell.value);
    });

    it("measures back-to-back picks from the second of the pair", async () => {
      await seedDraft();

      // Seat 10 picks 10 and 11 at the snake turn, then next at 30.
      for (const beforePickN of [10, 3]) {
        const result = await rankAvailableCards({
          draft_id: "d1",
          before_pick_n: beforePickN,
          seat: 10,
          include_timing: true,
        });

        expect(result.timing_pick).toBe(11);
        expect(result.horizon).toBe(19);
        const gamma = findCard(result, "Gamma");
        expect(gamma.gone_by_next_pick).toBeGreaterThan(0);
        expect(gamma.gone_by_next_pick).toBeCloseTo(danger(11, 18, 30, SIGMA), 10);
      }
    });

    it("judges overdue at the timing pick: overdue from the geomean, not one pick before", async () => {
      await seedDraft();

      const atGeomean = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 5,
        seat: 5,
        include_timing: true,
      });
      expect(atGeomean.timing_pick).toBe(5);
      expect(findCard(atGeomean, "Alpha").overdue).toBe(true);

      const justBefore = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 4,
        seat: 4,
        include_timing: true,
      });
      expect(justBefore.timing_pick).toBe(4);
      expect(findCard(justBefore, "Alpha").overdue).toBe(false);
    });

    it("uses the draft's own seat count for the seat's window", async () => {
      await seedDraft(8);

      // 8 seats: seat 3 picks at 3 and next at 14 (round 2 runs in reverse).
      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 3,
        seat: 3,
        include_timing: true,
      });

      expect(result.horizon).toBe(11);
      expect(findCard(result, "Alpha").gone_by_next_pick).toBeCloseTo(danger(3, 10, 5, SIGMA), 10);
    });

    it("reports no chance on the seat's own last pick, and falls back to the picks left for horizon", async () => {
      await seedDraft();

      // A seat whose final turn comes before the draft's final pick (450).
      const snakeOpts = { numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: null };
      const lastPickBySeat = new Map<number, number>();
      for (let pickN = 1; pickN <= 450; pickN++) {
        lastPickBySeat.set(derivePickSeat(pickN, snakeOpts).seat, pickN);
      }
      const [seat, lastPick] = [...lastPickBySeat].find(([, pickN]) => pickN < 450)!;

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: lastPick,
        seat,
        include_timing: true,
      });

      expect(result.horizon).toBe(450 - lastPick);
      expect(result.timing_pick).toBeNull();
      for (const card of result.cards) {
        expect(card.gone_by_next_pick).toBeNull();
        expect(card.overdue).toBeNull();
      }
    });

    it("gives a later copy of a multi-copy card no chance, but keeps its usual range", async () => {
      await insertCard(db, 1, "Alpha");
      await insertCard(db, 2, "Beta");
      await insertCubeSnapshot(db, 1);
      await insertCubeCard(db, 1, 1, 2);
      await insertCubeCard(db, 1, 2, 2);
      await insertDraft(db, "d1", { numSeats: 10, cubeSnapshotId: 1 });
      // One copy of Alpha is gone; Beta is untouched.
      await insertPickEvent(db, "d1", 1, 1, 1);

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 2,
        seat: 2,
        include_timing: true,
      });

      const alpha = findCard(result, "Alpha");
      expect(alpha.gone_by_next_pick).toBeNull();
      expect(alpha.overdue).toBeNull();
      expect(alpha.usual_range).toEqual({ low: 2, high: 10 });

      expect(findCard(result, "Beta").gone_by_next_pick).toEqual(expect.any(Number));
    });

    it("defaults to one full snake turn (2 × numSeats) without a seat", async () => {
      await seedDraft();

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 7,
        include_timing: true,
      });

      expect(result.horizon).toBe(20);
      expect(result.timing_pick).toBe(7);
      expect(findCard(result, "Gamma").gone_by_next_pick).toBeCloseTo(danger(7, 19, 30, SIGMA), 10);
    });

    it("falls back to the default draft, as the card table does, for a draft with no seats yet", async () => {
      await seedDraft(0);

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 1,
        seat: 3,
        include_timing: true,
      });

      expect(findCard(result, "Alpha").usual_range).toEqual({ low: 2, high: 10 });
      expect(result.timing_pick).toBe(1);
      expect(result.horizon).toBe(20);
      expect(findCard(result, "Gamma").gone_by_next_pick).toBeCloseTo(danger(1, 19, 30, SIGMA), 10);
    });

    it("clips an unconfigured draft's ranges to the longest draft the timing table measured", async () => {
      await seedDraft(0);
      const fixture = timingTableFixture();
      fixture.cards.set("Alpha", makeTiming({ geomean: 5, range: { low: 2.2, high: 500 } }));
      vi.mocked(getTimingModel).mockResolvedValue({ ...fixture, maxTotalPicks: 540 });

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 1,
        include_timing: true,
      });

      expect(findCard(result, "Alpha").usual_range).toEqual({ low: 2, high: 500 });
    });
  });

  describe("gone_by_next_pick sorting", () => {
    it("sorts descending with nulls last", async () => {
      await seedDraft();

      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 1,
        seat: 1,
        sort_by: "gone_by_next_pick",
        include_timing: true,
      });

      // Over window 18 at pick 1: Alpha (geo 5) > Gamma (geo 30) > Beta (geo 100).
      const names = result.cards.map((card) => card.card_name);
      expect(names.slice(0, 3)).toEqual(["Alpha", "Gamma", "Beta"]);
      expect(names.slice(3).sort()).toEqual(["Delta", "Nully"]);
    });

    it("breaks ties by geomean_pick, earliest first, with unscored cards last", async () => {
      // The ranked draft is in progress, so only "history" scores the cards:
      // Gamma at 1, Beta at 2. Alpha is not in that cube and has no score.
      await insertCard(db, 1, "Alpha");
      await insertCard(db, 2, "Beta");
      await insertCard(db, 3, "Gamma");
      await insertCard(db, 4, "Delta");
      await insertCubeSnapshot(db, 1);
      await insertCubeSnapshot(db, 2);
      for (const cardId of [1, 2, 3, 4]) await insertCubeCard(db, 1, cardId);
      for (const cardId of [2, 3]) await insertCubeCard(db, 2, cardId);
      await insertDraft(db, "d1", { phase: "drafting", cubeSnapshotId: 1 });
      await insertDraft(db, "history", { phase: "complete", cubeSnapshotId: 2 });
      await insertPickEvent(db, "history", 1, 1, 3);
      await insertPickEvent(db, "history", 2, 2, 2);

      // At pick 101 every card in the timing table is overdue, so all three
      // share one measured rate.
      const result = await rankAvailableCards({
        draft_id: "d1",
        before_pick_n: 101,
        seat: 1,
        sort_by: "gone_by_next_pick",
        include_timing: true,
      });

      const [first, second, third, fourth] = result.cards;
      expect(first.gone_by_next_pick).toBe(third.gone_by_next_pick);
      expect([first, second, third, fourth].map((card) => card.card_name)).toEqual([
        "Gamma",
        "Beta",
        "Alpha",
        "Delta",
      ]);
      expect(third.geomean_pick).toBe(0);
    });
  });
});

describe("rankAvailableCards — pick-score inputs", () => {
  it("excludes in-progress drafts from geomean_pick", async () => {
    // A card untaken in a 'drafting' draft must not be scored as unwanted:
    // it may simply not have come up yet.
    await insertCubeSnapshot(db, 1);
    await insertCard(db, 1, "Alpha");
    await insertCubeCard(db, 1, 1);
    await insertDraft(db, "done", { phase: "complete", cubeSnapshotId: 1 });
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertPickEvent(db, "done", 10, 1, 1);

    const result = await rankAvailableCards({
      draft_id: "live",
      before_pick_n: 5,
    });

    const card = result.cards.find((c) => c.card_name === "Alpha")!;
    // Only the completed draft counts, so the score is that single pick.
    expect(card.geomean_pick).toBeCloseTo(10, 1);
    expect(card.drafts_in_pool).toBe(1);
  });

  it("skips the unpicked observation in a draft with an opted-out seat", async () => {
    // "redacted" has an opted-out seat, so Alpha's missing pick there may be
    // that seat's redacted pick rather than a card left on the table.
    await insertCubeSnapshot(db, 1);
    await insertCard(db, 1, "Alpha");
    await insertCubeCard(db, 1, 1);
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertDraft(db, "plain", { date: "2026-03-01", cubeSnapshotId: 1 });
    await insertDraft(db, "redacted", { date: "2026-02-01", cubeSnapshotId: 1 });
    await insertPrivacyOptOut(db, "redacted", 3);
    await insertCard(db, 2, "Filler");
    await insertCubeCard(db, 1, 2);
    await insertPickEvent(db, "plain", 1, 1, 1);

    const result = await rankAvailableCards({ draft_id: "live", before_pick_n: 1 });

    // Only the plain draft's pick counts; the redacted draft's missing pick at
    // pool size 2 would pull the score above 1.
    const alpha = findCard(result, "Alpha");
    expect(alpha.geomean_pick).toBeCloseTo(1, 1);
    expect(alpha.drafts_in_pool).toBe(2);
  });

  it("still counts the picks stored in a draft with an opted-out seat", async () => {
    await insertCubeSnapshot(db, 1);
    await insertCard(db, 1, "Alpha");
    await insertCubeCard(db, 1, 1);
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertDraft(db, "redacted", { cubeSnapshotId: 1 });
    await insertPrivacyOptOut(db, "redacted", 3);
    await insertPickEvent(db, "redacted", 7, 1, 1);

    const result = await rankAvailableCards({ draft_id: "live", before_pick_n: 1 });

    expect(findCard(result, "Alpha").geomean_pick).toBeCloseTo(7, 1);
  });

  it("gives a double-faced card no observation from a draft that banned it by its front face", async () => {
    await insertCubeSnapshot(db, 1);
    await insertCard(db, 1, "Brazen Borrower // Petty Theft");
    await insertCard(db, 2, "Filler");
    await insertCubeCard(db, 1, 1);
    await insertCubeCard(db, 1, 2);
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertDraft(db, "plain", { date: "2026-03-01", cubeSnapshotId: 1 });
    await insertDraft(db, "banned", {
      date: "2026-02-01",
      cubeSnapshotId: 1,
      bannedCards: ["Brazen Borrower"],
    });
    await insertPickEvent(db, "plain", 4, 1, 1);

    const result = await rankAvailableCards({ draft_id: "live", before_pick_n: 1 });

    expect(findCard(result, "Brazen Borrower // Petty Theft").geomean_pick).toBeCloseTo(4, 1);
  });

  it("gives a card no observation from a draft in which it was banned", async () => {
    await insertCubeSnapshot(db, 1);
    await insertCard(db, 1, "Alpha");
    await insertCard(db, 2, "Filler");
    await insertCubeCard(db, 1, 1);
    await insertCubeCard(db, 1, 2);
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertDraft(db, "plain", { date: "2026-03-01", cubeSnapshotId: 1 });
    await insertDraft(db, "banned", {
      date: "2026-02-01",
      cubeSnapshotId: 1,
      bannedCards: ["alpha"],
    });
    await insertPickEvent(db, "plain", 4, 1, 1);

    const result = await rankAvailableCards({ draft_id: "live", before_pick_n: 1 });

    // The banned draft's unpicked observation (pool size 2) would pull this above 4.
    expect(findCard(result, "Alpha").geomean_pick).toBeCloseTo(4, 1);
  });

  it("keeps the real session gap for a card that sat out a session", async () => {
    // Four sessions; Beta is in the cube for sessions 1 and 3 only. Numbering
    // per card would compress that two-session gap to one and overweight the
    // older pick (18.84 instead of 17.76).
    await insertCubeSnapshot(db, 1); // sessions 0 and 2 — no Beta
    await insertCubeSnapshot(db, 2); // sessions 1 and 3 — Beta present
    await insertCard(db, 1, "Alpha");
    await insertCard(db, 2, "Beta");
    await insertCubeCard(db, 1, 1);
    await insertCubeCard(db, 2, 1);
    await insertCubeCard(db, 2, 2);
    await insertDraft(db, "s0", { date: "2026-07-17", cubeSnapshotId: 1 });
    await insertDraft(db, "s1", { date: "2026-05-23", cubeSnapshotId: 2 });
    await insertDraft(db, "s2", { date: "2026-03-30", cubeSnapshotId: 1 });
    await insertDraft(db, "s3", { date: "2026-03-08", cubeSnapshotId: 2 });
    await insertPickEvent(db, "s1", 10, 1, 2);
    await insertPickEvent(db, "s3", 40, 1, 2);

    // Rank against s1 rather than s0 (Beta isn't in s0's cube snapshot at
    // all — see the fixture comment above). before_pick_n must land before
    // s1's own pick_n 10, or Beta's remaining qty in s1 goes to zero and it
    // drops out of availability entirely; the historical geomean below draws
    // on all completed drafts regardless of this value.
    const result = await rankAvailableCards({
      draft_id: "s1",
      before_pick_n: 1,
    });

    // exp((0.5^(1/4)*ln(10) + 0.5^(3/4)*ln(40)) / (0.8409 + 0.5946)) = 17.76
    const beta = result.cards.find((c) => c.card_name === "Beta")!;
    expect(beta.geomean_pick).toBeCloseTo(17.8, 1);
  });

  it("keeps the real session gap when an interior session's cube holds none of the ranked cards", async () => {
    // "s2" sits between "s0" and "s3" but its cube is entirely disjoint from
    // "live"'s (only "Other" is in it), so it never joins into the ranked
    // cardIds set. It must still occupy ordinal 1: "s3" stays two sessions
    // back, not one.
    await insertCard(db, 1, "Bolt");
    await insertCard(db, 2, "Other");
    await insertCubeSnapshot(db, 1); // Bolt's cube — "live", "s0", "s3"
    await insertCubeSnapshot(db, 2); // disjoint cube — "s2" only
    await insertCubeCard(db, 1, 1);
    await insertCubeCard(db, 2, 2);
    await insertDraft(db, "live", { phase: "drafting", cubeSnapshotId: 1 });
    await insertDraft(db, "s0", { date: "2026-08-01", phase: "complete", cubeSnapshotId: 1 });
    await insertDraft(db, "s2", { date: "2026-07-01", phase: "complete", cubeSnapshotId: 2 });
    await insertDraft(db, "s3", { date: "2026-06-01", phase: "complete", cubeSnapshotId: 1 });
    await insertPickEvent(db, "s0", 1, 1, 1);
    await insertPickEvent(db, "s3", 30, 1, 1);

    const result = await rankAvailableCards({ draft_id: "live", before_pick_n: 1 });

    // exp((1*ln(1) + 0.5^(2/4)*ln(30)) / (1 + 0.70711)) = 4.09
    const bolt = findCard(result, "Bolt");
    expect(bolt.geomean_pick).toBeCloseTo(4.1, 1);
  });
});

describe("ranked available win aggregation", () => {
  it("sums each seat's wins and losses across all of that seat's matches", async () => {
    const db = await createMemDb();
    await insertDraft(db, "d1", { phase: "complete" });
    await insertCard(db, 1, "Bolt");
    await insertDeckCard(db, "d1", 1, 1, "deck");
    // Seat 1 is seat1 in one match and seat2 in the other.
    await insertMatch(db, "d1", 1, 2, 2, 1);
    await insertMatch(db, "d1", 3, 1, 1, 2);

    const rows = await db.execute({
      sql: `WITH seat_totals AS (
              SELECT draft_id, seat, SUM(w) AS game_wins, SUM(l) AS game_losses
              FROM (
                SELECT draft_id, seat1 AS seat, seat1_wins AS w, seat2_wins AS l FROM match_events
                UNION ALL
                SELECT draft_id, seat2 AS seat, seat2_wins AS w, seat1_wins AS l FROM match_events
              )
              GROUP BY draft_id, seat
            )
            SELECT dc.card_id, dc.draft_id, dc.seat, st.game_wins, st.game_losses
            FROM deck_cards dc
            JOIN seat_totals st ON st.draft_id = dc.draft_id AND st.seat = dc.seat
            WHERE dc.card_id IN (?) AND dc.zone = 'deck'`,
      args: [1],
    });

    expect(rows.rows).toHaveLength(1);
    // seat 1: wins 2 + 2 = 4, losses 1 + 1 = 2
    expect(rows.rows[0].game_wins).toBe(4);
    expect(rows.rows[0].game_losses).toBe(2);
  });
});
