import { describe, expect, it } from "vitest";
import { baseRatePredictor, stageBucket, windowBucket } from "./baseRate";
import type { WheelRow } from "./wheelRows";

function row(overrides: Partial<WheelRow>): WheelRow {
  return {
    sessionDate: "2026-01-01",
    draftId: "d",
    completeRecord: true,
    seat: 1,
    pick: 1,
    window: 3,
    round: 1,
    cardName: "A",
    predicted: 0.5,
    overdue: false,
    taken: false,
    ...overrides,
  };
}

describe("baseRate", () => {
  it("buckets windows and rounds", () => {
    expect([1, 4, 5, 9, 10, 14, 15, 19, 20, 40].map(windowBucket)).toEqual([
      0, 0, 1, 1, 2, 2, 3, 3, 4, 4,
    ]);
    expect([1, 5, 6, 10, 11].map(stageBucket)).toEqual([1, 1, 2, 2, 3]);
  });

  it("uses a bucket's own rate once it has enough rows", () => {
    const rows = Array.from({ length: 200 }, (_, index) => row({ taken: index < 50 }));
    expect(baseRatePredictor(rows)(row({}))).toBeCloseTo(0.25, 10);
  });

  it("falls back to the overall rate for a thin bucket", () => {
    const rows = [
      ...Array.from({ length: 200 }, (_, index) => row({ taken: index < 100 })),
      ...Array.from({ length: 10 }, () => row({ window: 30, taken: true })),
    ];
    const predict = baseRatePredictor(rows);
    expect(predict(row({ window: 30 }))).toBeCloseTo(110 / 210, 10);
    expect(predict(row({ window: 3 }))).toBeCloseTo(0.5, 10);
  });
});
