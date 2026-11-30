import { describe, expect, it } from "vitest";
import type { TimingTable } from "../../../src/core/timingTable";
import { biggestMovers, crossPodAgreement } from "./movers";
import { makeDraft } from "./testFixtures";

const table: TimingTable = {
  cards: new Map([["A", { geomean: 20, sigma: 0.5, range: { low: 10, high: 30 } }]]),
  pooledSigma: 0.5,
  overdueHazard: 0.1,
  maxTotalPicks: 450,
};

const pod = (id: string, pickN: number | null, overrides = {}) =>
  makeDraft({
    draftId: id,
    totalPicks: 100,
    poolSize: 50,
    pool: new Map([["A", 1]]),
    picks: pickN === null ? [] : [{ pickN, seat: 1, cardName: "A" }],
    ...overrides,
  });

describe("biggestMovers", () => {
  it("lists a card as a mover only when every pod agrees on the direction", () => {
    expect(biggestMovers([pod("p1", 3), pod("p2", 5)], table, "empirical")).toMatchObject([
      { cardName: "A", direction: "earlier", positions: [3, 5], range: { low: 10, high: 30 } },
    ]);
    expect(biggestMovers([pod("p1", 3), pod("p2", 20)], table, "empirical")).toEqual([]);
    expect(biggestMovers([pod("p1", 3), pod("p2", 60)], table, "empirical")).toEqual([]);
  });

  it("treats unpicked as later than the range", () => {
    const movers = biggestMovers([pod("p1", null), pod("p2", 60)], table, "empirical");
    expect(movers).toMatchObject([{ direction: "later", positions: [null, 60] }]);
  });

  it("returns no movers for a single-pod session", () => {
    expect(biggestMovers([pod("p1", 3)], table, "empirical")).toEqual([]);
  });

  it("ignores pods with a redacted seat", () => {
    const redacted = pod("p2", 5, { optedOutSeats: new Set([2]) });
    expect(biggestMovers([pod("p1", 3), redacted], table, "empirical")).toEqual([]);
  });

  it("gives a card with no empirical range no mover status", () => {
    const unranged: TimingTable = {
      ...table,
      cards: new Map([["A", { geomean: 20, sigma: 0.5, range: null }]]),
    };
    expect(biggestMovers([pod("p1", 3), pod("p2", 5)], unranged, "empirical")).toEqual([]);
    expect(biggestMovers([pod("p1", 3), pod("p2", 5)], unranged, "lognormal")).toHaveLength(1);
  });
});

describe("crossPodAgreement", () => {
  const orderedPod = (id: string, order: string[]) =>
    makeDraft({
      draftId: id,
      pool: new Map(order.map((name) => [name, 1])),
      picks: order.map((cardName, index) => ({ pickN: index + 1, seat: 1, cardName })),
    });

  it("is 1 for identical orders and -1 for reversed", () => {
    expect(
      crossPodAgreement([orderedPod("a", ["X", "Y", "Z"]), orderedPod("b", ["X", "Y", "Z"])])
    ).toBeCloseTo(1);
    expect(
      crossPodAgreement([orderedPod("a", ["X", "Y", "Z"]), orderedPod("b", ["Z", "Y", "X"])])
    ).toBeCloseTo(-1);
  });

  it("is null for a single pod", () => {
    expect(crossPodAgreement([orderedPod("a", ["X", "Y", "Z"])])).toBeNull();
  });
});
