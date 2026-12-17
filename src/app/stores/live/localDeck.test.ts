// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  loadLocalFloats,
  saveLocalFloats,
  loadLocalDeckState,
  saveLocalDeckState,
} from "./localDeck";
import { createEmptyDeckState } from "@/core/deckBuilder";

describe("local floats persistence", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips floats per draft and seat", () => {
    saveLocalFloats("sheet-1", 3, ["Card A", "Card B"]);
    saveLocalFloats("sheet-1", 5, ["Card C"]);
    expect(loadLocalFloats("sheet-1", 3)).toEqual(["Card A", "Card B"]);
    expect(loadLocalFloats("sheet-1", 5)).toEqual(["Card C"]);
    expect(loadLocalFloats("sheet-2", 3)).toEqual([]);
  });

  it("returns [] for corrupt JSON", () => {
    localStorage.setItem("localFloats:sheet-1:3", "{not json");
    expect(loadLocalFloats("sheet-1", 3)).toEqual([]);
  });

  it("filters non-string entries", () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Card A", 42, null]));
    expect(loadLocalFloats("sheet-1", 3)).toEqual(["Card A"]);
  });
});

describe("local deck state persistence", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips a deck state keyed by its own identity", () => {
    const state = createEmptyDeckState("sheet-1", 3);
    state.zones.deck["mv-0-1"] = ["Sol Ring"];
    saveLocalDeckState(state);
    const loaded = loadLocalDeckState("sheet-1", 3);
    expect(loaded?.zones.deck["mv-0-1"]).toEqual(["Sol Ring"]);
    expect(loaded?.draftId).toBe("sheet-1");
    expect(loaded?.seat).toBe(3);
  });

  it("refuses to save a deck with empty draftId", () => {
    saveLocalDeckState(createEmptyDeckState("", 0));
    expect(localStorage.length).toBe(0);
  });

  it("forces identity from the key on load", () => {
    const state = createEmptyDeckState("other-draft", 9);
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(state));
    const loaded = loadLocalDeckState("sheet-1", 3);
    expect(loaded?.draftId).toBe("sheet-1");
    expect(loaded?.seat).toBe(3);
  });

  it("returns null for corrupt or shapeless JSON", () => {
    localStorage.setItem("localDeckState:sheet-1:3", "{not json");
    expect(loadLocalDeckState("sheet-1", 3)).toBeNull();
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify({ foo: 1 }));
    expect(loadLocalDeckState("sheet-1", 3)).toBeNull();
  });

  it("returns null when nothing is stored", () => {
    expect(loadLocalDeckState("sheet-1", 3)).toBeNull();
  });
});
