import { describe, expect, it } from "vitest";
import type { TimingTable } from "../../../src/core/timingTable";
import { empiricalRange, rangeCoverage } from "./rangeCoverage";
import { makeDraft } from "./testFixtures";

describe("rangeCoverage", () => {
  it("counts only picked first copies", () => {
    // geomean 10, sigma 0.2 → range about 8-13
    const table: TimingTable = {
      cards: new Map([
        ["A", { geomean: 10, sigma: 0.2 }],
        ["B", { geomean: 10, sigma: 0.2 }],
      ]),
      pooledSigma: 0.2,
      overdueHazard: 0.05,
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
});
