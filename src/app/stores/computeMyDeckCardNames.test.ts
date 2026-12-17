import { describe, it, expect } from "vitest";
import { computeMyDeckCardNames } from "./computeMyDeckCardNames";

describe("computeMyDeckCardNames", () => {
  it("returns picks followed by floats", () => {
    const result = computeMyDeckCardNames({
      picks: ["Sol Ring"],
      showFloats: true,
      floatedCards: ["Sylvan Library"],
    });
    expect(result).toEqual(["Sol Ring", "Sylvan Library"]);
  });

  it("keeps duplicate picks of a multi-copy card", () => {
    const result = computeMyDeckCardNames({
      picks: ["Island", "Sol Ring", "Island"],
      showFloats: true,
      floatedCards: [],
    });
    expect(result).toEqual(["Island", "Sol Ring", "Island"]);
  });

  it("drops a float that is already picked", () => {
    const result = computeMyDeckCardNames({
      picks: ["Sylvan Library"],
      showFloats: true,
      floatedCards: ["Sylvan Library", "Land Tax"],
    });
    expect(result).toEqual(["Sylvan Library", "Land Tax"]);
  });

  it("lists a duplicated float once", () => {
    const result = computeMyDeckCardNames({
      picks: [],
      showFloats: true,
      floatedCards: ["Land Tax", "Land Tax"],
    });
    expect(result).toEqual(["Land Tax"]);
  });

  it("returns picks only when floats are hidden", () => {
    const result = computeMyDeckCardNames({
      picks: ["Sol Ring", "Sol Ring"],
      showFloats: false,
      floatedCards: ["Sylvan Library"],
    });
    expect(result).toEqual(["Sol Ring", "Sol Ring"]);
  });
});
