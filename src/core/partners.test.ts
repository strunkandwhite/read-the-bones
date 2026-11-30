import { describe, it, expect } from "vitest";
import { computePartners, PARTNERS_SHOWN } from "./partners";

const decks = [
  { label: "W", cards: ["A", "B"] },
  { label: "W", cards: ["A", "B"] },
  { label: "W", cards: ["A", "C"] },
  { label: "W", cards: ["C"] },
  { label: "U", cards: ["B"] },
  { label: "U", cards: ["B", "C"] },
];

describe("computePartners", () => {
  it("ranks by decks together beyond what colors explain", () => {
    const partners = computePartners(decks, { minTogether: 1 }).get("A")!;
    // C: together 1, expected 1.5 → negative excess, not listed
    expect(partners).toEqual([
      { cardName: "B", decksTogether: 2, decksWithCard: 3, expected: 1.5 },
    ]);
  });

  it("requires the minimum decks together", () => {
    expect(computePartners(decks).get("A") ?? []).toEqual([]);
  });

  it("shows at most three", () => {
    const partnerNames = ["P1", "P2", "P3", "P4", "P5"];
    const pairedDecks = [
      ...Array.from({ length: 6 }, () => ({ label: "W", cards: ["A", ...partnerNames] })),
      ...Array.from({ length: 6 }, () => ({ label: "W", cards: ["X"] })),
    ];
    const partners = computePartners(pairedDecks, { minTogether: 1 }).get("A")!;
    expect(partners).toHaveLength(PARTNERS_SHOWN);
    expect(computePartners(pairedDecks, { minTogether: 1, shown: 5 }).get("A")).toHaveLength(5);
  });

  it("puts the larger excess first", () => {
    const mixed = [
      { label: "W", cards: ["A", "B", "C"] },
      { label: "W", cards: ["A", "B", "C"] },
      { label: "W", cards: ["A", "B"] },
      { label: "W", cards: ["C"] },
      { label: "W", cards: ["D"] },
      { label: "W", cards: ["D"] },
    ];
    const names = computePartners(mixed, { minTogether: 1 })
      .get("A")!
      .map((entry) => entry.cardName);
    expect(names).toEqual(["B", "C"]);
  });
});
