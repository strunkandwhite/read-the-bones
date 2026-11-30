import { describe, expect, it } from "vitest";
import type { TimingTable } from "../../../src/core/timingTable";
import { forecastScores, spearman } from "./forecast";
import type { Fold } from "./folds";
import { makeDraft } from "./testFixtures";

const tableOf = (geomeans: Record<string, number>): TimingTable => ({
  cards: new Map(
    Object.entries(geomeans).map(([name, geomean]) => [name, { geomean, sigma: 0.5, range: null }])
  ),
  pooledSigma: 0.5,
  overdueHazard: 0.1,
  maxTotalPicks: 450,
});

describe("forecastScores", () => {
  it("ties unpicked cards at the worst rank for Spearman", () => {
    const draft = makeDraft({
      pool: new Map([
        ["A", 1],
        ["B", 1],
        ["C", 1],
        ["D", 1],
      ]),
      picks: [
        { pickN: 1, seat: 1, cardName: "A" },
        { pickN: 2, seat: 2, cardName: "B" },
      ],
    });
    const fold: Fold = { sessionDate: "x", train: [], targets: [draft], scored: true };
    const [score] = forecastScores(fold, tableOf({ A: 1, B: 2, C: 3, D: 4 }));
    // ranks of geomean 1..4 against outcomes 1,2,tied(3.5),tied(3.5)
    expect(score.spearman).toBeCloseTo(spearman([1, 2, 3, 4], [1, 2, Infinity, Infinity]));
    expect(score.spearman).toBeCloseTo(0.9487, 3);
  });

  it("measures error and bias in ln position over picked first copies", () => {
    const draft = makeDraft({
      pool: new Map([
        ["A", 2],
        ["B", 1],
      ]),
      picks: [
        { pickN: 2, seat: 1, cardName: "A" },
        { pickN: 4, seat: 2, cardName: "A" },
        { pickN: 4, seat: 3, cardName: "B" },
      ],
    });
    const fold: Fold = { sessionDate: "x", train: [], targets: [draft], scored: true };
    const [score] = forecastScores(fold, tableOf({ A: 4, B: 2 }));
    const errors = [Math.log(2 / 4), Math.log(4 / 2)];
    expect(score.biasLn).toBeCloseTo(0);
    expect(score.maeLn).toBeCloseTo((Math.abs(errors[0]) + Math.abs(errors[1])) / 2);
  });
});
