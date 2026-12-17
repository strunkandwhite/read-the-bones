// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { cardStatusOf, getImageUrl, useCanEditDeck, useCardStatus } from "./selectors";
import { useDraftStore } from "./draftStore";
import { useCardStore } from "./cardStore";
import { useDeckStore } from "./deckStore";
import { createEmptyDeckState } from "@/core/deckBuilder";

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));

function resetStores() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
  useDraftStore.setState({ activeDraft: null, selectedSeat: null, board: null });
  useCardStore.setState({
    scryfallDataMap: new Map(),
    seatCardNames: undefined,
    takenCardNamesSet: undefined,
  });
  useDeckStore.setState({
    deckState: createEmptyDeckState("", 0),
    deckView: "own",
    floatedCards: [],
  });
}

// ---------------------------------------------------------------------------
// cardStatusOf
// ---------------------------------------------------------------------------

describe("cardStatusOf", () => {
  const none = {
    seatCardNames: undefined,
    takenCardNamesSet: undefined,
    floatedCards: new Set<string>(),
  };

  it("returns 'picked' when the seat picked the card", () => {
    expect(
      cardStatusOf("Lightning Bolt", { ...none, seatCardNames: new Set(["Lightning Bolt"]) })
    ).toBe("picked");
  });

  it("'picked' takes priority over 'taken' when your pick took the last copy (Fury case)", () => {
    const inputs = {
      ...none,
      seatCardNames: new Set(["Fury"]),
      takenCardNamesSet: new Set(["Fury"]),
    };
    expect(cardStatusOf("Fury", inputs)).toBe("picked");
  });

  it("returns 'floated' for a card the viewer added", () => {
    expect(cardStatusOf("Dark Ritual", { ...none, floatedCards: new Set(["Dark Ritual"]) })).toBe(
      "floated"
    );
  });

  it("'picked' takes priority over 'floated': an added card the seat picked is a pick", () => {
    const inputs = {
      ...none,
      seatCardNames: new Set(["Dark Ritual"]),
      floatedCards: new Set(["Dark Ritual"]),
    };
    expect(cardStatusOf("Dark Ritual", inputs)).toBe("picked");
  });

  it("'taken' takes priority over 'floated': an added card fully taken is taken", () => {
    const inputs = {
      ...none,
      takenCardNamesSet: new Set(["Dark Ritual"]),
      floatedCards: new Set(["Dark Ritual"]),
    };
    expect(cardStatusOf("Dark Ritual", inputs)).toBe("taken");
  });

  it("returns 'taken' when every copy is taken but not by the seat", () => {
    expect(
      cardStatusOf("Brainstorm", { ...none, takenCardNamesSet: new Set(["Brainstorm"]) })
    ).toBe("taken");
  });

  it("returns 'none' for an unknown card", () => {
    expect(cardStatusOf("Unknown Card", none)).toBe("none");
  });
});

// ---------------------------------------------------------------------------
// useCardStatus and useCanEditDeck
// ---------------------------------------------------------------------------

describe("store-backed selectors", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  it("useCardStatus follows a card being added and then picked", () => {
    useDraftStore.setState({ activeDraft: "d1", selectedSeat: 3 });
    const { result } = renderHook(() => useCardStatus("Ponder"));
    expect(result.current).toBe("none");

    act(() => useDeckStore.getState().addFloat("Ponder"));
    expect(result.current).toBe("floated");

    act(() => useCardStore.setState({ seatCardNames: new Set(["Ponder"]) }));
    expect(result.current).toBe("picked");
  });

  it("never reports 'floated' with no seat selected", () => {
    localStorage.setItem("localFloats:d1:3", JSON.stringify(["Ponder"]));
    useDraftStore.setState({ activeDraft: "d1", selectedSeat: null });
    const { result } = renderHook(() => useCardStatus("Ponder"));

    act(() => useDeckStore.getState().addFloat("Ponder"));

    expect(result.current).toBe("none");
  });

  it("useCanEditDeck is true only for the viewer's own deck of a selected seat", () => {
    const { result } = renderHook(() => useCanEditDeck());
    expect(result.current).toBe(false);

    act(() => useDraftStore.setState({ activeDraft: "d1", selectedSeat: 3 }));
    expect(result.current).toBe(true);

    act(() => useDeckStore.getState().peekSeat("d1", 4));
    expect(result.current).toBe(false);

    act(() => useDeckStore.getState().showOwnDeck("d1", 3));
    expect(result.current).toBe(true);

    act(() => useDeckStore.getState().enterSharedView(createEmptyDeckState("d1", 2)));
    expect(result.current).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getImageUrl
// ---------------------------------------------------------------------------

describe("getImageUrl", () => {
  beforeEach(() => {
    resetStores();
  });

  it("returns imageUri from scryfallDataMap", () => {
    useCardStore.setState({
      scryfallDataMap: new Map([
        [
          "Lightning Bolt",
          {
            name: "Lightning Bolt",
            imageUri: "https://cards.scryfall.io/lightning-bolt.jpg",
            manaCost: "{R}",
            manaValue: 1,
            typeLine: "Instant",
            colors: ["R"],
            colorIdentity: ["R"],
            oracleText: "Deal 3 damage.",
          },
        ],
      ]),
    });
    expect(getImageUrl("Lightning Bolt")).toBe("https://cards.scryfall.io/lightning-bolt.jpg");
  });

  it("returns undefined for null cardName", () => {
    expect(getImageUrl(null)).toBeUndefined();
  });

  it("returns undefined for an unknown card", () => {
    expect(getImageUrl("Nonexistent Card")).toBeUndefined();
  });
});
