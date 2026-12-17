// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createEmptyDeckState } from "@/core/deckBuilder";
import { useDraftStore, type BoardData } from "@/app/stores/draftStore";
import { useDeckStore } from "@/app/stores/deckStore";
import { DeckBuilderPanel } from "./DeckBuilderPanel";

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));

const board: BoardData = {
  picks: [],
  numSeats: 4,
  picksPerPlayer: 2,
  doublePickAfterRound: null,
  phase: "playing",
  seatNames: {},
  bannedCards: [],
  redactedSeats: [],
};

describe("DeckBuilderPanel", () => {
  beforeEach(() => {
    localStorage.clear();
    // Responses never arrive: each test places the loaded state itself.
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {}));
    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 4 });
  });

  afterEach(() => {
    cleanup();
    // Clearing the selection also puts the store back on the viewer's own deck.
    useDraftStore.setState({ activeDraft: null, selectedSeat: null });
    vi.restoreAllMocks();
  });

  it("says it is loading until the seat's picks arrive, rather than showing an empty deck", () => {
    render(<DeckBuilderPanel draftName="Fatal Push" onClose={() => {}} />);
    expect(screen.getByText("Loading picks...")).toBeTruthy();

    act(() => useDraftStore.setState({ board }));

    expect(screen.queryByText("Loading picks...")).toBeNull();
    expect(useDeckStore.getState().deckState.seat).toBe(4);
  });

  it.each([
    { peeking: false, editable: true },
    { peeking: true, editable: false },
  ])("can be edited unless the seat is only being peeked at (%o)", ({ peeking, editable }) => {
    const pick = {
      pickN: 1,
      seat: 4,
      cardName: "Counterspell",
      oracleId: "",
      colorIdentity: [],
      manaCost: "",
    };
    useDraftStore.setState({ board: { ...board, picks: [pick] } });
    if (peeking) useDeckStore.getState().peekSeat("draft-1", 4);
    render(<DeckBuilderPanel draftName="Fatal Push" onClose={() => {}} />);

    expect(screen.queryAllByRole("button", { name: "Add Basic Lands" })).toHaveLength(+editable);
    expect(screen.queryAllByRole("button", { name: "Clear Deck" })).toHaveLength(+editable);
    const card = screen.getByText("Counterspell").parentElement!;
    expect(card.getAttribute("aria-disabled")).toBe(String(!editable));
    expect(screen.getByRole("button", { name: "Export" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Share Deck" })).toBeTruthy();
  });

  it("shows a shared deck without waiting for the draft's picks", () => {
    const snapshot = createEmptyDeckState("draft-1", 4);
    snapshot.zones.deck["mv-2"] = ["Counterspell"];
    useDeckStore.getState().enterSharedView(snapshot);
    render(<DeckBuilderPanel draftName="Fatal Push" onClose={() => {}} />);

    expect(screen.queryByText("Loading picks...")).toBeNull();
    expect(screen.getByText("Counterspell")).toBeTruthy();
  });
});
