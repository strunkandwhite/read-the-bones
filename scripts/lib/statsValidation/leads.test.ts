import { describe, expect, it } from "vitest";
import type { DeckOutcome } from "./deckOutcomes";
import { deckColorCounts, withinDraftCoefficients } from "./leads";

const deckOf = (label: string, cards: DeckOutcome["cards"]): DeckOutcome => ({
  draftId: "d",
  seat: 1,
  label,
  wins: 1,
  losses: 1,
  cards,
});
const card = (colorIdentity: string[], qty = 1, isLand = false) => ({
  name: colorIdentity.join("") || "colorless",
  qty,
  colorIdentity,
  isLand,
});

describe("withinDraftCoefficients", () => {
  it("recovers a known within-draft slope", () => {
    const rows = [
      { draftId: "a", x: [0], y: 10, weight: 1 },
      { draftId: "a", x: [1], y: 12, weight: 1 },
      { draftId: "a", x: [3], y: 16, weight: 2 },
      { draftId: "b", x: [5], y: -3 + 10, weight: 1 },
      { draftId: "b", x: [7], y: -3 + 14, weight: 3 },
    ];
    expect(withinDraftCoefficients(rows)[0]).toBeCloseTo(2, 6);
  });
});

describe("deckColorCounts", () => {
  it("counts a multicolor card as off-color when one of its colors is outside the label", () => {
    const counts = deckColorCounts(
      deckOf("UB", [card(["U", "R"]), card(["U", "B"]), card(["R"], 2)])
    );
    expect(counts).toEqual({ nOffColor: 3, nMulticolor: 2, nColorlessNonLand: 0 });
  });

  it("never counts colorless as off-color, and ignores lands", () => {
    const counts = deckColorCounts(deckOf("W", [card([], 2), card(["R"], 1, true)]));
    expect(counts).toEqual({ nOffColor: 0, nMulticolor: 0, nColorlessNonLand: 2 });
  });
});
