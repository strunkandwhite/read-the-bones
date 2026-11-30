import { describe, it, expect } from "vitest";
import { countOffColorCards } from "./offColor";

function cards(count: number, colorIdentity: string[], isLand = false) {
  return Array.from({ length: count }, () => ({ colorIdentity, isLand }));
}

describe("countOffColorCards", () => {
  it("counts nothing in a two-color deck built from its two colors", () => {
    expect(countOffColorCards([...cards(10, ["W"]), ...cards(4, ["R"])])).toBe(0);
  });

  it("counts a light splash as off-color", () => {
    expect(countOffColorCards([...cards(10, ["W"]), ...cards(2, ["R"])])).toBe(2);
  });

  it("counts a gold card with one color outside the label", () => {
    expect(countOffColorCards([...cards(10, ["W"]), ...cards(1, ["W", "R"])])).toBe(1);
  });

  it("ignores colorless cards and lands", () => {
    const deck = [
      ...cards(10, ["W"]),
      ...cards(5, []),
      ...cards(4, ["R"], true),
      ...cards(1, [], true),
    ];
    expect(countOffColorCards(deck)).toBe(0);
  });

  it("is 0 for an empty deck", () => {
    expect(countOffColorCards([])).toBe(0);
  });

  it("is 0 for a deck of only colorless cards", () => {
    expect(countOffColorCards(cards(5, []))).toBe(0);
  });
});
