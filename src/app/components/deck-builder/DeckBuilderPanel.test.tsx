// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createEmptyDeckState } from "@/core/deckBuilder";
import { useDraftStore, type BoardData } from "@/app/stores/draftStore";
import { useLiveStore } from "@/app/stores/liveStore";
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
  isSheetDraft: true,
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
    useDraftStore.setState({ activeDraft: null, selectedSeat: null });
    vi.restoreAllMocks();
  });

  it("says it is loading until the seat's picks arrive, rather than showing an empty deck", () => {
    render(<DeckBuilderPanel draftName="Fatal Push" onClose={() => {}} />);
    expect(screen.getByText("Loading picks...")).toBeTruthy();

    act(() => useDraftStore.setState({ board }));

    expect(screen.queryByText("Loading picks...")).toBeNull();
    expect(useLiveStore.getState().deckState.seat).toBe(4);
  });

  it("shows a shared deck without waiting for the draft's picks", () => {
    useLiveStore.setState({
      viewingSharedDeck: true,
      deckReady: true,
      deckState: createEmptyDeckState("draft-1", 4),
    });
    render(<DeckBuilderPanel draftName="Fatal Push" onClose={() => {}} />);

    expect(screen.queryByText("Loading picks...")).toBeNull();
  });
});
