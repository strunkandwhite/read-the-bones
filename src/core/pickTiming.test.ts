import { describe, it, expect } from "vitest";
import type { DraftObservation } from "./pickScore";
import {
  cardSpread,
  danger,
  estimateOverdueHazard,
  goneByNextPick,
  normalCdf,
  pickCdf,
  pooledSpread,
  clipRange,
  empiricalRange,
  lognormalRange,
  pickQuantiles,
  timingWindow,
} from "./pickTiming";

describe("normalCdf", () => {
  it("matches known values within the A&S 7.1.26 accuracy", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 7);
    expect(normalCdf(1)).toBeCloseTo(0.841345, 5);
    expect(normalCdf(1.96)).toBeCloseTo(0.975002, 5);
    expect(normalCdf(-1.96)).toBeCloseTo(0.024998, 5);
  });

  it("is symmetric: Φ(x) + Φ(−x) = 1", () => {
    for (const x of [0.3, 1.1, 2.7, 4.2]) {
      expect(normalCdf(x) + normalCdf(-x)).toBeCloseTo(1, 7);
    }
  });

  it("saturates in the tails", () => {
    expect(normalCdf(10)).toBe(1);
    expect(normalCdf(-10)).toBe(0);
  });
});

describe("pickCdf", () => {
  it("is 0.5 at the geomean", () => {
    expect(pickCdf(50, 50, 0.5)).toBeCloseTo(0.5, 7);
  });

  it("is 0 at or below pick position 0", () => {
    expect(pickCdf(0, 50, 0.5)).toBe(0);
    expect(pickCdf(-5, 50, 0.5)).toBe(0);
  });

  it("is monotone increasing in pick position", () => {
    let previous = 0;
    for (const x of [1, 10, 25, 50, 100, 200]) {
      const current = pickCdf(x, 50, 0.5);
      expect(current).toBeGreaterThan(previous);
      previous = current;
    }
  });
});

describe("danger", () => {
  const geo = 50;
  const sigma = 0.5;
  const h = 20;

  it("is monotone increasing in n approaching the geomean", () => {
    for (let n = 1; n < geo; n++) {
      expect(danger(n + 1, h, geo, sigma)).toBeGreaterThan(danger(n, h, geo, sigma));
    }
  });

  it("stays within [0, 1]", () => {
    for (let n = 1; n <= 459; n += 7) {
      const d = danger(n, h, geo, sigma);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
  });

  it("clamps to exactly 1 when survival to n is essentially impossible", () => {
    expect(danger(1e9, h, geo, sigma)).toBe(1);
  });
});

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
    expect(
      pooledSpread([
        [10, 20],
        [50, 100],
      ])
    ).toBeCloseTo(Math.log(2) / Math.SQRT2, 6);
  });
});

describe("lognormalRange", () => {
  it("is the 10th to 90th percentile, rounded", () => {
    expect(lognormalRange(38, 0.37, 450)).toEqual({ low: 24, high: 61 });
  });
  it("clips to the draft", () => {
    expect(lognormalRange(2, 0.6, 450)!.low).toBe(1);
    expect(lognormalRange(430, 0.6, 450)!.high).toBe(450);
  });
  it("is null without a spread", () => {
    expect(lognormalRange(38, 0, 450)).toBeNull();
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
  it("is overdue from the pick equal to the geomean, and not one pick before", () => {
    const atGeomean = goneByNextPick({ ...base, pick: 38, picksUntilNextTurn: 20 })!;
    expect(atGeomean.overdue).toBe(true);
    expect(atGeomean.probability).toBeCloseTo(1 - Math.pow(1 - 0.0085, 19), 10);

    const justBefore = goneByNextPick({ ...base, pick: 37, picksUntilNextTurn: 20 })!;
    expect(justBefore.overdue).toBe(false);
    expect(justBefore.probability).toBeCloseTo(danger(37, 19, 38, 0.37), 10);
  });
  it("is 0 for back-to-back picks", () => {
    expect(goneByNextPick({ ...base, pick: 30, picksUntilNextTurn: 1 })!.probability).toBe(0);
  });
  it("is null when the seat never picks again or the card has no spread", () => {
    expect(goneByNextPick({ ...base, pick: 30, picksUntilNextTurn: null })).toBeNull();
    expect(goneByNextPick({ ...base, sigma: 0, pick: 30, picksUntilNextTurn: 20 })).toBeNull();
  });
});

describe("timingWindow", () => {
  const draft = { numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: 25 };

  it("measures from the current pick for the seat on the clock", () => {
    expect(timingWindow({ currentPick: 5, seat: 5, draft })).toEqual({
      timingPick: 5,
      picksUntilNextTurn: 11,
    });
  });

  it("measures from the seat's own next pick when another seat is on the clock", () => {
    expect(timingWindow({ currentPick: 5, seat: 6, draft })).toEqual({
      timingPick: 6,
      picksUntilNextTurn: 9,
    });
  });

  it("measures from the second pick of a back-to-back pair", () => {
    expect(timingWindow({ currentPick: 10, seat: 10, draft })).toEqual({
      timingPick: 11,
      picksUntilNextTurn: 19,
    });
  });

  it("is null when the seat has no turn after its current-or-next run", () => {
    expect(timingWindow({ currentPick: 16, seat: 1, draft: { numSeats: 4, picksPerPlayer: 6 } })).toBeNull();
  });

  it("uses two snake turns from the current pick without a seat", () => {
    expect(timingWindow({ currentPick: 7, seat: null, draft })).toEqual({
      timingPick: 7,
      picksUntilNextTurn: 20,
    });
  });

  it("uses two snake turns of the default draft without a configured draft, seat or not", () => {
    expect(timingWindow({ currentPick: 1, seat: 3, draft: null })).toEqual({
      timingPick: 1,
      picksUntilNextTurn: 20,
    });
  });
});

const obs = (positions: number[]): DraftObservation[] =>
  positions.map((p) => ({ sessionsAgo: 0, pickPositions: [p], poolSize: 540 }));

describe("pickQuantiles", () => {
  it("is null under five recorded positions", () => {
    expect(pickQuantiles(obs([10, 20, 30, 40]))).toBeNull();
  });
  it("takes the weighted 10th and 90th percentiles", () => {
    expect(pickQuantiles(obs([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]))).toEqual({
      low: 10,
      high: 90,
    });
  });
  it("counts an unpicked observation at the pool size", () => {
    const unpicked: DraftObservation = { sessionsAgo: 0, pickPositions: [], poolSize: 540 };
    const result = pickQuantiles([
      ...obs([10, 20, 30, 40]),
      unpicked,
      unpicked,
      unpicked,
      unpicked,
    ])!;
    expect(result.high).toBe(540);
  });
});

describe("clipRange", () => {
  it("rounds and clips to the draft", () => {
    expect(clipRange({ low: 0.4, high: 540 }, 450)).toEqual({ low: 1, high: 450 });
  });
});

describe("empiricalRange", () => {
  it("is the clipped quantiles", () => {
    expect(empiricalRange(obs([10, 20, 30, 40, 50, 60, 70, 80, 90, 600]), 450)).toEqual({
      low: 10,
      high: 90,
    });
  });
  it("is null under five recorded positions", () => {
    expect(empiricalRange(obs([10, 20]), 450)).toBeNull();
  });
});
