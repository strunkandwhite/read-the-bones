import { describe, expect, it } from "vitest";
import type { TimingTable } from "../../../src/core/timingTable";
import type { Fold } from "./folds";
import { makeDraft } from "./testFixtures";
import { wheelRows } from "./wheelRows";

function tableFor(...names: string[]): TimingTable {
  return {
    cards: new Map(names.map((name) => [name, { geomean: 10, sigma: 0.5, range: null }])),
    pooledSigma: 0.5,
    overdueHazard: 0.05,
    maxTotalPicks: 450,
  };
}

function foldOf(draft: ReturnType<typeof makeDraft>): Fold {
  return { sessionDate: draft.draftDate, train: [], targets: [draft], scored: true };
}

// 4 seats, 4 single rounds: picks 1-4 seats 1..4, 5-8 seats 4..1, 9-12 seats 1..4, 13-16 seats 4..1.
const pool = new Map([
  ["A", 1],
  ["B", 1],
  ["C", 1],
]);

describe("wheelRows", () => {
  it("skips an opted-out seat's turns", () => {
    const draft = makeDraft({ pool, optedOutSeats: new Set([2]) });
    const rows = wheelRows(foldOf(draft), tableFor("A", "B", "C"));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.seat === 2)).toBe(false);
    expect(rows.every((row) => !row.completeRecord)).toBe(true);
  });

  it("skips back-to-back picks", () => {
    const draft = makeDraft({ pool });
    const rows = wheelRows(foldOf(draft), tableFor("A", "B", "C"));
    expect(rows.some((row) => row.pick === 4)).toBe(false);
    expect(rows.some((row) => row.pick === 3)).toBe(true);
  });

  it("uses the draft's own snake settings for the window", () => {
    const draft = makeDraft({ numSeats: 8, picksPerPlayer: 4, doublePickAfterRound: 4, pool });
    const rows = wheelRows(foldOf(draft), tableFor("A", "B", "C"));
    const firstPick = rows.find((row) => row.pick === 1)!;
    expect(firstPick.seat).toBe(1);
    expect(firstPick.window).toBe(14);
  });

  it("marks a card taken only when someone takes it before the seat's next turn", () => {
    // Seat 1 picks at 1, next at 8 (4 seats: 1,2,3,4,4,3,2,1 → pick 8). Window 6: picks 2-7.
    const takenInWindow = makeDraft({
      pool,
      picks: [{ pickN: 7, seat: 2, cardName: "A" }],
    });
    const takenAtOwnTurn = makeDraft({
      pool,
      picks: [{ pickN: 8, seat: 1, cardName: "A" }],
    });
    const pickOne = (draft: ReturnType<typeof makeDraft>) =>
      wheelRows(foldOf(draft), tableFor("A", "B", "C")).find(
        (row) => row.pick === 1 && row.cardName === "A"
      )!;
    expect(pickOne(takenInWindow).taken).toBe(true);
    expect(pickOne(takenAtOwnTurn).taken).toBe(false);
  });

  it("leaves out the card the seat itself takes at this pick", () => {
    const draft = makeDraft({ pool, picks: [{ pickN: 1, seat: 1, cardName: "A" }] });
    const rows = wheelRows(foldOf(draft), tableFor("A", "B", "C"));
    expect(rows.filter((row) => row.pick === 1).map((row) => row.cardName)).toEqual(["B", "C"]);
    expect(rows.some((row) => row.cardName === "A")).toBe(false);
  });

  it("follows only the first copy of a multi-copy card", () => {
    const draft = makeDraft({
      pool: new Map([["A", 2]]),
      picks: [
        { pickN: 2, seat: 2, cardName: "A" },
        { pickN: 3, seat: 3, cardName: "A" },
      ],
    });
    const rows = wheelRows(foldOf(draft), tableFor("A"));
    expect(rows.find((row) => row.pick === 1)!.taken).toBe(true);
    expect(rows.some((row) => row.pick === 2)).toBe(false);
    expect(rows.some((row) => row.pick === 3)).toBe(false);
  });
});
