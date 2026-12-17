// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useSharedDeckLoader } from "./useSharedDeckLoader";
import { useDeckStore } from "@/app/stores/deckStore";
import { useDraftStore, _resetPollingState } from "@/app/stores/draftStore";
import { EMPTY_CARD_DATA, EMPTY_DRAFT_STATS } from "@/app/stores/cardStore";
import { useHydration } from "@/app/stores/hydration";
import { createEmptyDeckState } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

// Mock next/navigation
const mockSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));
vi.mock("@/core/isLocal", () => ({ isLocalClient: () => false }));

function resetStores() {
  _resetPollingState();
  useDraftStore.setState({
    selectedDrafts: new Set(),
    activeDraft: null,
    selectedSeat: null,
    hydrated: false,
    board: null,
  });
  useDeckStore.setState({
    floatedCards: [],
    deckState: createEmptyDeckState("", 0),
    deckSaveStatus: "idle",
    deckView: "own",
  });
}

function sharedSnapshot(draftId: string, seat: number, cards: string[]): DeckState {
  const state = createEmptyDeckState(draftId, seat);
  state.zones.deck["mv-0-1"] = cards;
  return state;
}

/** Answers the shared-deck request with `snapshot` and everything else with 401. */
function serveSnapshot(deckId: string, snapshot: DeckState) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    if (String(input) === `/api/deck/${deckId}`) {
      return new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("{}", { status: 401 });
  });
}

const shownCards = () => Object.values(useDeckStore.getState().deckState.zones.deck).flat();

describe("useSharedDeckLoader", () => {
  const setDeckBuilderModalOpen = vi.fn();
  const closedBuilder = () => ({ deckBuilderModalOpen: false, setDeckBuilderModalOpen });

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    mockSearchParams.delete("deck");
    setDeckBuilderModalOpen.mockReset();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does nothing when no deck param present", () => {
    vi.spyOn(globalThis, "fetch");
    renderHook(() => useSharedDeckLoader(closedBuilder()));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fetches the shared deck, selects its draft and seat, and opens the deck builder", async () => {
    mockSearchParams.set("deck", "abc123");
    serveSnapshot("abc123", sharedSnapshot("draft-1", 3, ["Sol Ring"]));

    renderHook(() => useSharedDeckLoader(closedBuilder()));

    await waitFor(() => {
      expect(useDraftStore.getState().activeDraft).toBe("draft-1");
    });

    expect(useDraftStore.getState().selectedSeat).toBe(3);
    expect(useDeckStore.getState().deckView).toBe("shared");
    expect(shownCards()).toEqual(["Sol Ring"]);
    expect(setDeckBuilderModalOpen).toHaveBeenCalledWith(true);
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/deck/abc123");
  });

  it("logs error on fetch failure and does not set state", async () => {
    mockSearchParams.set("deck", "bad-id");

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Not found" }), { status: 404 })
    );
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    renderHook(() => useSharedDeckLoader(closedBuilder()));

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith(
        expect.stringContaining("Failed to load shared deck")
      );
    });

    expect(useDraftStore.getState().activeDraft).toBe(null);
    expect(useDeckStore.getState().deckView).toBe("own");
  });

  it("logs error on network failure", async () => {
    mockSearchParams.set("deck", "abc123");

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Network"));
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    renderHook(() => useSharedDeckLoader(closedBuilder()));

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith("Failed to load shared deck:", expect.any(Error));
    });
  });

  it("a viewer with their own deck for that seat still sees the shared snapshot", async () => {
    mockSearchParams.set("deck", "snap-id");
    serveSnapshot("snap-id", sharedSnapshot("draft-42", 2, ["Lightning Bolt"]));
    // The viewer has their own arrangement of the same seat saved in this browser.
    const own = JSON.stringify(sharedSnapshot("draft-42", 2, ["Counterspell"]));
    localStorage.setItem("localDeckState:draft-42:2", own);

    renderHook(() => useSharedDeckLoader(closedBuilder()));

    await waitFor(() => {
      expect(useDeckStore.getState().deckView).toBe("shared");
    });
    await new Promise((r) => setTimeout(r, 50));

    expect(useDeckStore.getState().deckView).toBe("shared");
    expect(shownCards()).toEqual(["Lightning Bolt"]);
    expect(localStorage.getItem("localDeckState:draft-42:2")).toBe(own);
  });

  it("a link opened on first page load keeps the snapshot after hydration selects the remembered seat", async () => {
    mockSearchParams.set("deck", "snap-id");
    serveSnapshot("snap-id", sharedSnapshot("draft-42", 2, ["Lightning Bolt"]));
    localStorage.setItem("activeDraft", "other-draft");
    localStorage.setItem("selectedSeats", JSON.stringify({ "other-draft": 5 }));

    // The page hydrates the stores and starts loading the link in the same commit.
    renderHook(() => {
      useHydration({
        cardData: EMPTY_CARD_DATA,
        draftStats: EMPTY_DRAFT_STATS,
        completedDraftIds: [],
      });
      useSharedDeckLoader(closedBuilder());
    });

    await waitFor(() => {
      expect(useDeckStore.getState().deckView).toBe("shared");
    });
    expect(useDraftStore.getState().hydrated).toBe(true);
    expect([useDraftStore.getState().activeDraft, useDraftStore.getState().selectedSeat]).toEqual([
      "draft-42",
      2,
    ]);
    expect(shownCards()).toEqual(["Lightning Bolt"]);
  });

  it("closing the builder on a shared deck shows the selected seat's own deck", async () => {
    mockSearchParams.set("deck", "snap-id");
    serveSnapshot("snap-id", sharedSnapshot("draft-42", 2, ["Lightning Bolt"]));
    localStorage.setItem(
      "localDeckState:draft-42:2",
      JSON.stringify(sharedSnapshot("draft-42", 2, ["Counterspell"]))
    );

    const { rerender } = renderHook((props) => useSharedDeckLoader(props), {
      initialProps: closedBuilder(),
    });
    await waitFor(() => {
      expect(useDeckStore.getState().deckView).toBe("shared");
    });
    rerender({ deckBuilderModalOpen: true, setDeckBuilderModalOpen });
    expect(useDeckStore.getState().deckView).toBe("shared");

    act(() => rerender(closedBuilder()));

    expect(useDeckStore.getState().deckView).toBe("own");
    expect(useDeckStore.getState().deckState.seat).toBe(2);
    expect(shownCards()).toEqual(["Counterspell"]);
  });
});
