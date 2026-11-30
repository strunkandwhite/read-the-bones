import { describe, expect, it } from "vitest";
import type { TimingTable } from "../../../src/core/timingTable";
import { empiricalRange } from "../../../src/core/pickTiming";
import { rangeCoverage, rangeCoverageDetail } from "./rangeCoverage";
import { makeDraft } from "./testFixtures";

describe("rangeCoverage", () => {
  it("counts only picked first copies", () => {
    // geomean 10, sigma 0.2 → range about 8-13
    const table: TimingTable = {
      cards: new Map([
        ["A", { geomean: 10, sigma: 0.2, range: null }],
        ["B", { geomean: 10, sigma: 0.2, range: null }],
      ]),
      pooledSigma: 0.2,
      overdueHazard: 0.05,
      maxTotalPicks: 450,
    };
    const draft = makeDraft({
      pool: new Map([
        ["A", 2],
        ["B", 1],
        ["C", 1],
      ]),
      picks: [
        { pickN: 10, seat: 1, cardName: "A" },
        { pickN: 14, seat: 2, cardName: "A" },
        { pickN: 2, seat: 3, cardName: "B" },
        { pickN: 3, seat: 4, cardName: "C" },
      ],
    });
    const result = rangeCoverage(
      { sessionDate: draft.draftDate, train: [], targets: [draft], scored: true },
      table,
      "lognormal"
    );
    expect(result).toEqual({ inside: 1, picked: 2 });
  });

  it("returns null for the empirical range under 5 observations", () => {
    const observations = Array.from({ length: 4 }, () => ({
      sessionsAgo: 0,
      pickPositions: [10],
      poolSize: 100,
    }));
    expect(empiricalRange(observations, 450)).toBeNull();
  });

  it("takes weighted 10th and 90th percentiles", () => {
    const observations = Array.from({ length: 10 }, (_, index) => ({
      sessionsAgo: 0,
      pickPositions: [index + 1],
      poolSize: 100,
    }));
    expect(empiricalRange(observations, 450)).toEqual({ low: 1, high: 9 });
  });

  it("reports the cards each method leaves out and the common set", () => {
    const table: TimingTable = {
      cards: new Map([
        ["Long", { geomean: 10, sigma: 0.2, range: null }],
        ["Short", { geomean: 10, sigma: 0.2, range: null }],
      ]),
      pooledSigma: 0.2,
      overdueHazard: 0.05,
      maxTotalPicks: 450,
    };
    // Long is in all six training drafts, Short only in the first two.
    const trainDraft = (index: number, withShort: boolean) =>
      makeDraft({
        draftId: `t${index}`,
        draftDate: `2026-01-0${index}`,
        pool: new Map(
          withShort
            ? [
                ["Long", 1],
                ["Short", 1],
              ]
            : [["Long", 1]]
        ),
        picks: [
          { pickN: 10, seat: 1, cardName: "Long" },
          ...(withShort ? [{ pickN: 11, seat: 2, cardName: "Short" }] : []),
        ],
      });
    const train = [1, 2, 3, 4, 5, 6].map((index) => trainDraft(index, index <= 2));
    const target = makeDraft({
      draftId: "x",
      draftDate: "2026-02-01",
      pool: new Map([
        ["Long", 1],
        ["Short", 1],
      ]),
      picks: [
        { pickN: 10, seat: 1, cardName: "Long" },
        { pickN: 10, seat: 2, cardName: "Short" },
      ],
    });

    const detail = rangeCoverageDetail(
      { sessionDate: target.draftDate, train, targets: [target], scored: true },
      table
    );

    expect(detail.picked).toBe(2);
    expect(detail.lognormal.ranged).toBe(2);
    expect(detail.empirical.ranged).toBe(1);
    expect(detail.common.ranged).toBe(1);
  });
});
