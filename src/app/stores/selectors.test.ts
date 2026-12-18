// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import {
  cardStatusOf,
  getImageUrl,
  useCanEditDeck,
  useCardStatus,
  useSeatDeckCardNames,
  useVisibleFloats,
} from "./selectors";
import { useDraftStore, type BoardData } from "./draftStore";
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
    shownFloats: new Set<string>(),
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
    expect(cardStatusOf("Dark Ritual", { ...none, shownFloats: new Set(["Dark Ritual"]) })).toBe(
      "floated"
    );
  });

  it("'picked' takes priority over 'floated': an added card the seat picked is a pick", () => {
    const inputs = {
      ...none,
      seatCardNames: new Set(["Dark Ritual"]),
      shownFloats: new Set(["Dark Ritual"]),
    };
    expect(cardStatusOf("Dark Ritual", inputs)).toBe("picked");
  });

  it("a shown added card is 'floated' even where copy counts say taken, as while cards load", () => {
    const inputs = {
      ...none,
      takenCardNamesSet: new Set(["Dark Ritual"]),
      shownFloats: new Set(["Dark Ritual"]),
    };
    expect(cardStatusOf("Dark Ritual", inputs)).toBe("floated");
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

  /** The selected draft's board arrives with these [seat, card] picks. */
  function showBoard(picks: [number, string][]) {
    const board: BoardData = {
      picks: picks.map(([seat, cardName], i) => ({
        pickN: i + 1,
        seat,
        cardName,
        oracleId: cardName,
        colorIdentity: [],
        manaCost: "",
      })),
      numSeats: 4,
      picksPerPlayer: 10,
      doublePickAfterRound: null,
      phase: "playing",
      seatNames: {},
      bannedCards: [],
      redactedSeats: [],
    };
    useDraftStore.setState({ board });
  }
  const deckCards = () => Object.values(useDeckStore.getState().deckState.zones.deck).flat().sort();

  it("an added card stays 'floated' while card data loads, and turns 'taken' once it shows every copy taken", () => {
    useDraftStore.setState({ activeDraft: "d1", selectedSeat: 3 });
    useCardStore.setState({ isLoading: false });
    showBoard([]);
    act(() => useDeckStore.getState().addFloat("Ponder"));
    const { result } = renderHook(() => ({
      status: useCardStatus("Ponder"),
      canEdit: useCanEditDeck(),
      deckCards: useSeatDeckCardNames(),
    }));
    expect(result.current.status).toBe("floated");

    // A new board takes a copy while this draft's copy counts are still loading,
    // so the stale counts call it fully taken.
    act(() => {
      useCardStore.setState({ isLoading: true });
      showBoard([[2, "Ponder"]]);
    });
    expect(useCardStore.getState().takenCardNamesSet?.has("Ponder")).toBe(true);
    expect(result.current.status).toBe("floated");
    expect(result.current.canEdit).toBe(true); // so the card modal offers Remove
    expect([...result.current.deckCards]).toEqual(["Ponder"]);
    expect(deckCards()).toEqual(["Ponder"]);

    // Loading ends and every copy really is taken.
    act(() => useCardStore.setState({ isLoading: false }));
    expect(result.current.status).toBe("taken");
    expect([...result.current.deckCards]).toEqual([]);
    expect(deckCards()).toEqual([]);
  });

  it("useSeatDeckCardNames lists picks and shown added cards, leaving out picked and taken ones", () => {
    useDraftStore.setState({ activeDraft: "d1", selectedSeat: 3 });
    useCardStore.setState({ isLoading: false });
    showBoard([
      [3, "Bolt"],
      [1, "Ponder"],
    ]);
    act(() => {
      for (const card of ["Bolt", "Land Tax", "Ponder"]) useDeckStore.getState().addFloat(card);
    });
    const { result } = renderHook(() => ({
      shownFloats: useVisibleFloats(),
      deckCards: useSeatDeckCardNames(),
    }));

    expect(result.current.shownFloats).toEqual(["Land Tax"]);
    expect([...result.current.deckCards].sort()).toEqual(["Bolt", "Land Tax"]);

    // While card data loads, a card the stale counts call taken is still listed.
    act(() => useCardStore.setState({ isLoading: true }));
    expect(result.current.shownFloats).toEqual(["Land Tax", "Ponder"]);
    expect([...result.current.deckCards].sort()).toEqual(["Bolt", "Land Tax", "Ponder"]);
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
