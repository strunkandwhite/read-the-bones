import { describe, expect, it } from "vitest";
import { calibrationBands, logLoss, pairedBootstrap } from "./scoring";
import type { WheelRow } from "./wheelRows";

describe("scoring", () => {
  it("computes log loss with clipping", () => {
    expect(
      logLoss([
        { predicted: 0.5, taken: true },
        { predicted: 0, taken: false },
      ])
    ).toBeCloseTo(Math.log(2) / 2, 5);
  });

  it("has no loss for an empty group", () => expect(logLoss([])).toBeNaN());

  it("bootstrap interval excludes 0 when every draft favours a", () => {
    const byDraft = new Map(
      ["d1", "d2", "d3", "d4", "d5"].map((id, index) => [
        id,
        { a: [0.1 + index * 0.01, 0.2], b: [0.5 + index * 0.01, 0.6] },
      ])
    );
    const interval = pairedBootstrap(byDraft, 500, 42);
    expect(interval.high).toBeLessThan(0);
    expect(interval.low).toBeLessThanOrEqual(interval.high);
  });

  it("bootstrap interval straddles 0 when the drafts disagree", () => {
    const byDraft = new Map([
      ["d1", { a: [0.1], b: [0.5] }],
      ["d2", { a: [0.5], b: [0.1] }],
    ]);
    const interval = pairedBootstrap(byDraft, 500, 42);
    expect(interval.low).toBeLessThan(0);
    expect(interval.high).toBeGreaterThan(0);
  });

  it("groups rows into bands of 0.1", () => {
    const rows = [
      { predicted: 0.05, taken: false },
      { predicted: 0.07, taken: true },
      { predicted: 1, taken: true },
    ] as WheelRow[];
    const bands = calibrationBands(rows);
    expect(bands.map((band) => band.band)).toEqual([0, 9]);
    expect(bands[0].rows).toBe(2);
    expect(bands[0].predicted).toBeCloseTo(0.06, 10);
    expect(bands[0].observed).toBe(0.5);
    expect(bands[1]).toEqual({ band: 9, rows: 1, predicted: 1, observed: 1 });
  });
});
