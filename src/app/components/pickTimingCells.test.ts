import { describe, it, expect } from "vitest";
import { formatUsualRange, goneCell, type TimingContext } from "./pickTimingCells";

const context: TimingContext = {
  pick: 10,
  picksUntilNextTurn: 19,
  totalPicks: 450,
  overdueHazard: 0.02,
};

describe("formatUsualRange", () => {
  it("formats a range with an en dash", () => {
    expect(formatUsualRange({ low: 24, high: 61 })).toBe("24–61");
  });

  it("shows a dash without a range", () => {
    expect(formatUsualRange(null)).toBe("—");
  });
});

describe("goneCell", () => {
  const card = { weightedGeomean: 38, pickSpread: 0.37 };

  it("shows a percentage before the card is overdue", () => {
    const cell = goneCell(card, false, context);
    expect(cell.label).toMatch(/^\d+%$/);
    expect(cell.value).toBeGreaterThan(0);
    expect(cell.value).toBeLessThan(1);
  });

  it("shows a dash without a spread", () => {
    expect(goneCell({ weightedGeomean: 38 }, false, context)).toEqual({ value: null, label: "—" });
  });

  it("shows a dash for a non-positive spread", () => {
    expect(goneCell({ weightedGeomean: 38, pickSpread: 0 }, false, context).label).toBe("—");
  });

  it("shows a dash for an unusable geomean", () => {
    expect(goneCell({ weightedGeomean: NaN, pickSpread: 0.37 }, false, context).label).toBe("—");
    expect(goneCell({ weightedGeomean: 0, pickSpread: 0.37 }, false, context).label).toBe("—");
  });

  it("shows a dash once the first copy is taken", () => {
    expect(goneCell(card, true, context).label).toBe("—");
  });

  it("shows a dash without a timing context", () => {
    expect(goneCell(card, false, null).label).toBe("—");
  });

  it("labels overdue cards without a percentage or a value to sort by", () => {
    expect(goneCell(card, false, { ...context, pick: 60 })).toEqual({
      value: null,
      label: "overdue",
    });
  });

  it("shows 0% for back-to-back picks", () => {
    const cell = goneCell(card, false, { ...context, picksUntilNextTurn: 1 });
    expect(cell).toEqual({ value: 0, label: "0%" });
  });

  it("shows a dash for a window of zero or less rather than a negative chance", () => {
    expect(goneCell(card, false, { ...context, pick: 60, picksUntilNextTurn: 0 }).label).toBe("—");
    expect(goneCell(card, false, { ...context, picksUntilNextTurn: -3 }).label).toBe("—");
  });

  it("shows a dash at the seat's last pick", () => {
    expect(goneCell(card, false, { ...context, picksUntilNextTurn: null }).label).toBe("—");
  });
});
