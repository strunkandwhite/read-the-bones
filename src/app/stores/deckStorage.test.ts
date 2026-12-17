// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { loadFloats, saveFloats, loadDeck, saveDeck } from "./deckStorage";
import { createEmptyDeckState } from "@/core/deckBuilder";

function fillStorage() {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Quota exceeded", "QuotaExceededError");
  });
}

describe("added cards in storage", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("round-trips added cards per draft and seat", () => {
    expect(saveFloats("sheet-1", 3, ["Card A", "Card B"])).toBe(true);
    expect(saveFloats("sheet-1", 5, ["Card C"])).toBe(true);
    expect(loadFloats("sheet-1", 3)).toEqual(["Card A", "Card B"]);
    expect(loadFloats("sheet-1", 5)).toEqual(["Card C"]);
    expect(loadFloats("sheet-2", 3)).toEqual([]);
  });

  it("writes under localFloats:<draft>:<seat>", () => {
    saveFloats("sheet-1", 3, ["Card A"]);
    expect(localStorage.getItem("localFloats:sheet-1:3")).toBe('["Card A"]');
  });

  it("returns [] for corrupt JSON", () => {
    localStorage.setItem("localFloats:sheet-1:3", "{not json");
    expect(loadFloats("sheet-1", 3)).toEqual([]);
  });

  it("filters non-string entries", () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Card A", 42, null]));
    expect(loadFloats("sheet-1", 3)).toEqual(["Card A"]);
  });

  it("returns false when storage refuses the write", () => {
    fillStorage();
    expect(saveFloats("sheet-1", 3, ["Card A"])).toBe(false);
  });
});

describe("deck arrangement in storage", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it("round-trips a deck state keyed by its own identity", () => {
    const state = createEmptyDeckState("sheet-1", 3);
    state.zones.deck["mv-0-1"] = ["Sol Ring"];
    expect(saveDeck(state)).toBe(true);
    const loaded = loadDeck("sheet-1", 3);
    expect(loaded?.zones.deck["mv-0-1"]).toEqual(["Sol Ring"]);
    expect(loaded?.draftId).toBe("sheet-1");
    expect(loaded?.seat).toBe(3);
    expect(localStorage.getItem("localDeckState:sheet-1:3")).toBe(JSON.stringify(state));
  });

  it("refuses to save a deck with empty draftId", () => {
    expect(saveDeck(createEmptyDeckState("", 0))).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it("returns false when storage refuses the write", () => {
    fillStorage();
    expect(saveDeck(createEmptyDeckState("sheet-1", 3))).toBe(false);
  });

  it("forces identity from the key on load", () => {
    const state = createEmptyDeckState("other-draft", 9);
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(state));
    const loaded = loadDeck("sheet-1", 3);
    expect(loaded?.draftId).toBe("sheet-1");
    expect(loaded?.seat).toBe(3);
  });

  it("migrates an older stored shape to every canonical column", () => {
    localStorage.setItem(
      "localDeckState:sheet-1:3",
      JSON.stringify({
        draftId: "sheet-1",
        seat: 3,
        zones: { deck: { "cmc-2": ["Counterspell"] }, sideboard: {} },
        basicLands: { Plains: 0, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
      })
    );
    const loaded = loadDeck("sheet-1", 3);
    expect(loaded?.zones.deck["mv-2"]).toEqual(["Counterspell"]);
    expect(loaded?.zones.deck["nc-mv-2"]).toEqual([]);
    expect(loaded?.zones.sideboard["lands"]).toEqual([]);
    expect(loaded?.version).toBeUndefined();
  });

  it("returns null for corrupt or shapeless JSON", () => {
    localStorage.setItem("localDeckState:sheet-1:3", "{not json");
    expect(loadDeck("sheet-1", 3)).toBeNull();
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify({ foo: 1 }));
    expect(loadDeck("sheet-1", 3)).toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadDeck("sheet-1", 3)).toBeNull();
  });
});
