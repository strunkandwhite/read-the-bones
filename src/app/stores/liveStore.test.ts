// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { MockInstance } from "vitest";
import { useLiveStore, _resetDeckState } from "./liveStore";
import { useDraftStore, _resetPollingState } from "./draftStore";
import type { BoardData } from "./draftStore";
import { _resetSearchState, useCardStore } from "./cardStore";
import { createEmptyDeckState } from "@/core/deckBuilder";
import type { DeckAction } from "@/core/deckBuilder";
import type { DeckState, ScryCard } from "@/core/types";
import { makeSyncDeckWithPicks } from "./live/deckSave";

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));
vi.mock("@/core/isLocal", () => ({ isLocalClient: () => false }));
vi.mock("@/core/localSearch", () => ({
  searchLocalCards: vi.fn(() => []),
}));
vi.mock("@/core/searchUtils", () => ({
  hasScryfallOperators: vi.fn(() => false),
}));
vi.mock("@/core/snakeDraft", () => ({
  derivePickSeat: vi.fn((pickN: number) => ({
    seat: pickN <= 2 ? 1 : 2,
    round: 1,
    isDoublePick: false,
  })),
  getTotalPicks: vi.fn(() => 10),
}));

function resetStores() {
  _resetPollingState();
  _resetDeckState();
  _resetSearchState();
  useDraftStore.setState({
    selectedDrafts: new Set(),
    activeDraft: null,
    selectedSeat: null,
    hideTaken: true,
    completedDraftIds: [],
    hydrated: false,
    dataVersion: 0,
    pollCount: 0,
    liveDraftStatus: null,
    board: null,
    poolAsOfDraft: null,
    syncStatus: { lastSyncedAt: "0", syncInProgress: false, activeDrafts: [] },
    standings: [],
    standingsMatches: [],
    standingsLoading: false,
  });
  useLiveStore.setState({
    floatedCards: [],
    floatedCardsSet: new Set<string>(),
    floatedCardsKey: null,
    deckState: createEmptyDeckState("", 0),
    deckReady: false,
    deckSaveStatus: "idle",
    deckBuilderActive: false,
    viewingSharedDeck: false,
    isPeekingSeat: false,
  });
  useCardStore.setState({ seatCardNames: undefined, takenCardNamesSet: undefined });
}

// ---------------------------------------------------------------------------
// Cross-store subscription
// ---------------------------------------------------------------------------
describe("liveStore — cross-store subscription", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the selected seat's floats when activeDraft is set", () => {
    localStorage.setItem("localFloats:draft-1:2", JSON.stringify(["Doom Blade"]));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 2 });

    expect(useLiveStore.getState().floatedCards).toEqual(["Doom Blade"]);
  });

  it("resets state when activeDraft is cleared", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));

    // First set an active draft so the subscription has a non-null baseline
    useDraftStore.setState({ activeDraft: "draft-1" });

    // Manually set liveStore state to confirm it gets cleared
    useLiveStore.setState({
      floatedCards: ["Counterspell"],
      floatedCardsSet: new Set(["Counterspell"]),
    });

    // Now clear activeDraft — subscription should reset liveStore
    useDraftStore.setState({ activeDraft: null });

    const s = useLiveStore.getState();
    expect(s.floatedCards).toEqual([]);
    expect(s.floatedCardsSet.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// fetchFloatedCards identity stability
// ---------------------------------------------------------------------------
describe("liveStore — fetchFloatedCards identity stability", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 3 });
  });

  it("keeps floatedCards reference stable when the stored list is unchanged", () => {
    // Without compare-before-set, every load creates a new array reference and
    // triggers a rebuild of the deck (syncDeckWithPicks subscribes to floatedCards).
    localStorage.setItem(
      "localFloats:draft-1:3",
      JSON.stringify(["Counterspell", "Force of Will"])
    );

    useLiveStore.getState().fetchFloatedCards();
    const floatsRef1 = useLiveStore.getState().floatedCards;

    useLiveStore.getState().fetchFloatedCards();
    expect(useLiveStore.getState().floatedCards).toBe(floatsRef1);

    useLiveStore.getState().fetchFloatedCards();
    expect(useLiveStore.getState().floatedCards).toBe(floatsRef1);
  });

  it("replaces floatedCards reference when the stored list changes", () => {
    localStorage.setItem("localFloats:draft-1:3", JSON.stringify(["Counterspell"]));
    useLiveStore.getState().fetchFloatedCards();
    const floatsRef1 = useLiveStore.getState().floatedCards;
    expect(floatsRef1).toEqual(["Counterspell"]);

    localStorage.setItem(
      "localFloats:draft-1:3",
      JSON.stringify(["Counterspell", "Force of Will"])
    );
    useLiveStore.getState().fetchFloatedCards();

    expect(useLiveStore.getState().floatedCards).not.toBe(floatsRef1);
    expect(useLiveStore.getState().floatedCards).toEqual(["Counterspell", "Force of Will"]);
  });
});

// ---------------------------------------------------------------------------
// liveStore — floats
// ---------------------------------------------------------------------------
function makeBoard(): BoardData {
  return {
    picks: [],
    numSeats: 10,
    picksPerPlayer: 45,
    doublePickAfterRound: null,
    phase: "complete",
    seatNames: {},
    bannedCards: [],
    redactedSeats: [],
  };
}

describe("liveStore — floats", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    // activeDraft is set before board: the activeDraft subscription clears
    // board on every switch, so a board set in the same call would be wiped
    // straight back out.
    useDraftStore.setState({ activeDraft: "sheet-1" });
    useDraftStore.setState({ selectedSeat: 3, board: makeBoard() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("addFloat persists to localStorage without any fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    useLiveStore.getState().addFloat("Sylvan Library");

    expect(useLiveStore.getState().floatedCards).toEqual(["Sylvan Library"]);
    expect(useLiveStore.getState().floatedCardsSet.has("Sylvan Library")).toBe(true);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Sylvan Library"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("removeFloat updates state and localStorage", async () => {
    useLiveStore.getState().addFloat("Sylvan Library");
    useLiveStore.getState().addFloat("Land Tax");
    useLiveStore.getState().removeFloat("Sylvan Library");

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Land Tax"]);
  });

  it("fetchFloatedCards loads from localStorage", async () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    useLiveStore.getState().fetchFloatedCards();

    expect(useLiveStore.getState().floatedCards).toEqual(["Doom Blade"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("float actions are no-ops with no seat selected", () => {
    useDraftStore.setState({ selectedSeat: null });
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));

    useLiveStore.getState().addFloat("Sylvan Library");
    useLiveStore.getState().fetchFloatedCards();

    expect(useLiveStore.getState().floatedCards).toEqual([]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Doom Blade"]);
  });
});

// ---------------------------------------------------------------------------
// liveStore — pick reconciliation
// ---------------------------------------------------------------------------
describe("liveStore — reconcileLocalFloats", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    // activeDraft is set before board: the activeDraft subscription clears
    // board on every switch, so a board set in the same call would be wiped
    // straight back out.
    useDraftStore.setState({ activeDraft: "sheet-1" });
    useDraftStore.setState({ selectedSeat: 3, board: makeBoard() });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("drops a float when the viewed seat has picked the card", async () => {
    useLiveStore.getState().addFloat("Sylvan Library");
    useLiveStore.getState().addFloat("Land Tax");
    useCardStore.setState({
      seatCardNames: new Set(["Sylvan Library"]),
      takenCardNamesSet: new Set(["Sylvan Library"]),
    });

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
    expect(useLiveStore.getState().floatedCardsSet.has("Sylvan Library")).toBe(false);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Land Tax"]);
  });

  it("drops a float when another seat takes the last copy", async () => {
    useLiveStore.getState().addFloat("Land Tax");
    useCardStore.setState({
      seatCardNames: new Set(),
      takenCardNamesSet: new Set(["Land Tax"]),
    });

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual([]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual([]);
  });

  it("keeps a float while copies of the card remain available", async () => {
    useLiveStore.getState().addFloat("Doom Blade");
    // Another seat picked one of two copies — takenCardNamesSet only lists
    // fully-taken cards, so the float must survive.
    useCardStore.setState({
      seatCardNames: new Set(),
      takenCardNamesSet: new Set(["Some Other Card"]),
    });

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual(["Doom Blade"]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Doom Blade"]);
  });

  it("is a no-op with no seat selected", () => {
    useDraftStore.setState({ selectedSeat: null });
    useLiveStore.setState({ floatedCards: ["Land Tax"], floatedCardsSet: new Set(["Land Tax"]) });
    useCardStore.setState({ takenCardNamesSet: new Set(["Land Tax"]) });

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
  });

  it("is a no-op while viewing a shared deck", () => {
    useLiveStore.setState({
      viewingSharedDeck: true,
      floatedCards: ["Land Tax"],
      floatedCardsSet: new Set(["Land Tax"]),
    });
    useCardStore.setState({ takenCardNamesSet: new Set(["Land Tax"]) });

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
  });

  it("is a no-op before card data is derived", async () => {
    useLiveStore.getState().addFloat("Land Tax");

    useLiveStore.getState().reconcileLocalFloats();

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
  });

  it("upgrades a floated card to a real pick when the viewed seat picks it", async () => {
    vi.useFakeTimers();
    useCardStore.setState({ seatCardList: [], scryfallDataMap: new Map() });
    useLiveStore.getState().fetchDeckState();
    useLiveStore.getState().setDeckBuilderActive(true);
    useLiveStore.getState().addFloat("Sylvan Library");
    await vi.advanceTimersByTimeAsync(100);
    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"]).toContain("Sylvan Library");

    // A synced pick lands: the viewed seat took the card (cardStore recompute
    // fires the seatCardList subscription with fresh references).
    useCardStore.setState({
      seatCardList: ["Sylvan Library"],
      seatCardNames: new Set(["Sylvan Library"]),
      takenCardNamesSet: new Set(["Sylvan Library"]),
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(useLiveStore.getState().floatedCards).toEqual([]);
    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"]).toContain("Sylvan Library");
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual([]);
    vi.useRealTimers();
  });

  it("removes a floated card from the deck when another seat takes the last copy", async () => {
    vi.useFakeTimers();
    useCardStore.setState({ seatCardList: [], scryfallDataMap: new Map() });
    useLiveStore.getState().fetchDeckState();
    useLiveStore.getState().setDeckBuilderActive(true);
    useLiveStore.getState().addFloat("Sylvan Library");
    await vi.advanceTimersByTimeAsync(100);
    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"]).toContain("Sylvan Library");

    useCardStore.setState({
      seatCardList: [],
      seatCardNames: new Set(),
      takenCardNamesSet: new Set(["Sylvan Library"]),
    });
    await vi.advanceTimersByTimeAsync(100);

    expect(useLiveStore.getState().floatedCards).toEqual([]);
    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"] ?? []).not.toContain(
      "Sylvan Library"
    );
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual([]);
    vi.useRealTimers();
  });

  it("fetchFloatedCards reconciles floats that were picked while the tab was closed", async () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade", "Land Tax"]));
    useCardStore.setState({
      seatCardNames: new Set(["Doom Blade"]),
      takenCardNamesSet: new Set(["Doom Blade"]),
    });

    useLiveStore.getState().fetchFloatedCards();

    expect(useLiveStore.getState().floatedCards).toEqual(["Land Tax"]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Land Tax"]);
  });

  it("does not write floats to a newly selected seat's key while state still holds the previous seat's floats", async () => {
    useLiveStore.getState().addFloat("Doom Blade");
    localStorage.setItem("localFloats:sheet-1:4", JSON.stringify(["Land Tax"]));

    // Simulate the switch window: selection has moved to seat 4 but the
    // float slice still carries seat 3's floats and identity.
    useDraftStore.setState({ selectedSeat: 4 });
    useLiveStore.setState({
      floatedCards: ["Doom Blade"],
      floatedCardsSet: new Set(["Doom Blade"]),
      floatedCardsKey: "sheet-1:3",
    });
    useCardStore.setState({ seatCardNames: new Set(["Doom Blade"]), takenCardNamesSet: new Set() });

    useLiveStore.getState().reconcileLocalFloats();

    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:4")!)).toEqual(["Land Tax"]);
    expect(JSON.parse(localStorage.getItem("localFloats:sheet-1:3")!)).toEqual(["Doom Blade"]);
  });
});

// ---------------------------------------------------------------------------
// liveStore — deck state persistence
// ---------------------------------------------------------------------------
describe("liveStore — deck state persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.useFakeTimers();
    // activeDraft is set before board: the activeDraft subscription clears
    // board on every switch, so a board set in the same call would be wiped
    // straight back out.
    useDraftStore.setState({ activeDraft: "sheet-1" });
    useDraftStore.setState({ selectedSeat: 3, board: makeBoard() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fetchDeckState initializes empty state with draft/seat identity, no fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    useLiveStore.getState().fetchDeckState();

    const { deckState, deckReady } = useLiveStore.getState();
    expect(deckReady).toBe(true);
    expect(deckState.draftId).toBe("sheet-1");
    expect(deckState.seat).toBe(3);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("fetchDeckState restores a stored local deck", async () => {
    const stored = createEmptyDeckState("sheet-1", 3);
    stored.zones.deck["mv-0-1"] = ["Sol Ring"];
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(stored));

    useLiveStore.getState().fetchDeckState();

    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"]).toEqual(["Sol Ring"]);
  });

  it("deck edits save to localStorage after the debounce, without any fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    useLiveStore.getState().fetchDeckState();

    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: 8, Swamp: 0, Mountain: 0, Forest: 9 },
      scryfallData: new Map(),
    });
    await vi.advanceTimersByTimeAsync(1100);

    const saved = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!);
    expect(saved.basicLands.Island).toBe(8);
    expect(useLiveStore.getState().deckSaveStatus).toBe("saved");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not save while deck identity is still empty", async () => {
    // The activeDraft subscription's fetchDeckState is synchronous, so it
    // already ran inside beforeEach's setState call and gave deckState an
    // identity. Force it back to the pre-identity "" state to exercise the guard.
    useLiveStore.setState({ deckState: createEmptyDeckState("", 0) });
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 1, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });
    await vi.advanceTimersByTimeAsync(1100);

    expect(localStorage.getItem("localDeckState:sheet-1:3")).toBeNull();
    // The guard must bail before flagging a save — a "saved" status here would
    // be a false indicator over silently-dropped edits.
    expect(useLiveStore.getState().deckSaveStatus).toBe("idle");
  });
});

// ---------------------------------------------------------------------------
// liveStore — enterSharedView same-draft protection
// ---------------------------------------------------------------------------
describe("liveStore — enterSharedView same-draft protection", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.useFakeTimers();
    useDraftStore.setState({ activeDraft: "sheet-1", selectedSeat: 3 });
    useDraftStore.setState({ board: makeBoard() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not overwrite the viewer's local WIP deck when entering a shared view for the already-active draft/seat", async () => {
    await vi.advanceTimersByTimeAsync(0);

    // Pre-seed the viewer's own WIP deck for sheet-1 seat 3.
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: 4, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });
    await vi.advanceTimersByTimeAsync(1100);

    const seat3Before = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!);
    expect(seat3Before.basicLands.Island).toBe(4);

    // Open a share link for the SAME draft/seat that's already active — the
    // activeDraft subscription will NOT fire since setActiveDraft/setSelectedSeat
    // are called with their already-current values.
    const sharedState = createEmptyDeckState("sheet-1", 3);
    sharedState.zones.deck["mv-0-1"] = ["Shared Card"];
    useLiveStore.getState().enterSharedView("sheet-1", 3, sharedState);

    expect(useLiveStore.getState().viewingSharedDeck).toBe(true);

    // Any deck action after entering the shared view — previously this would
    // mark the deck dirty and schedule a local save, clobbering the viewer's
    // own WIP deck with the shared snapshot.
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: 9, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });
    await vi.advanceTimersByTimeAsync(1100);

    const seat3After = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!);
    expect(seat3After.basicLands.Island).toBe(4);
    expect(JSON.stringify(seat3After)).not.toContain("Shared Card");
  });
});

// ---------------------------------------------------------------------------
// liveStore — wiring (draft and seat switch)
// ---------------------------------------------------------------------------
describe("liveStore — wiring (draft and seat switch)", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("loads the seat's floats and deck when a draft and seat are selected", async () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));
    const stored = createEmptyDeckState("sheet-1", 3);
    stored.zones.deck["mv-0-1"] = ["Sol Ring"];
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(stored));

    useDraftStore.setState({ activeDraft: "sheet-1", selectedSeat: 3 });
    await vi.advanceTimersByTimeAsync(0);

    expect(useLiveStore.getState().floatedCards).toEqual(["Doom Blade"]);
    expect(useLiveStore.getState().deckState.zones.deck["mv-0-1"]).toEqual(["Sol Ring"]);
    expect(useLiveStore.getState().deckState.seat).toBe(3);
  });

  it("switching seats flushes the old seat's pending save and loads the new seat", async () => {
    useDraftStore.setState({ activeDraft: "sheet-1", selectedSeat: 3 });
    useDraftStore.setState({ board: makeBoard() });
    await vi.advanceTimersByTimeAsync(0);

    // Edit seat 3's deck; do NOT wait out the 1000ms save debounce.
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: 4, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });

    useDraftStore.getState().setSelectedSeat(5);
    await vi.advanceTimersByTimeAsync(0);

    // Old seat's pending edit was flushed to its own key…
    const seat3 = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!);
    expect(seat3.basicLands.Island).toBe(4);
    // …and the store now holds seat 5's (fresh, empty) deck.
    expect(useLiveStore.getState().deckState.seat).toBe(5);
    expect(useLiveStore.getState().deckState.basicLands.Island).toBe(0);
    // Seat isolation: seat 5's key was not polluted by seat 3's edit.
    const seat5Raw = localStorage.getItem("localDeckState:sheet-1:5");
    if (seat5Raw) expect(JSON.parse(seat5Raw).basicLands.Island).toBe(0);
  });

  it("fills a newly selected seat's deck from its picks", async () => {
    useDraftStore.setState({ activeDraft: "sheet-1", selectedSeat: 3 });
    useDraftStore.setState({ board: makeBoard() });
    useLiveStore.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(0);

    useDraftStore.getState().setSelectedSeat(4);
    useCardStore.setState({ seatCardList: ["Counterspell"] });
    await vi.advanceTimersByTimeAsync(100);

    expect(useLiveStore.getState().deckState.seat).toBe(4);
    const deck = Object.values(useLiveStore.getState().deckState.zones.deck).flat();
    expect(deck).toEqual(["Counterspell"]);
  });
});

// ---------------------------------------------------------------------------
// Deck builder: dispatchDeck
// ---------------------------------------------------------------------------
describe("liveStore — dispatchDeck", () => {
  const SAVE_KEY = "localDeckState:draft-1:1";

  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("applies action to deckState via deckReducer", () => {
    const snapshot = createEmptyDeckState("draft-1", 1);
    snapshot.zones.deck["mv-2"] = ["Lightning Bolt"];

    useLiveStore.getState().dispatchDeck({
      type: "INIT_FROM_SNAPSHOT",
      snapshot,
    });

    const s = useLiveStore.getState();
    expect(s.deckState.draftId).toBe("draft-1");
    expect(s.deckState.seat).toBe(1);
    expect(s.deckState.zones.deck["mv-2"]).toEqual(["Lightning Bolt"]);
  });

  it("schedules a save after non-hydration dispatches", () => {
    vi.useFakeTimers();

    // Mock fetch to prevent real calls
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

    // SET_BASICS is a non-hydration action
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 1, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });

    // Save should be scheduled (debounced 1s)
    vi.advanceTimersByTime(1000);

    expect(JSON.parse(localStorage.getItem(SAVE_KEY)!).basicLands.Plains).toBe(1);

    vi.useRealTimers();
  });

  it("does not schedule save for INIT_FROM_SNAPSHOT", () => {
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

    useLiveStore.getState().dispatchDeck({
      type: "INIT_FROM_SNAPSHOT",
      snapshot: createEmptyDeckState("draft-1", 1),
    });

    vi.advanceTimersByTime(2000);

    expect(localStorage.getItem(SAVE_KEY)).toBeNull();

    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // justHydrated flag — first-edit loss regression tests (D7)
  // -------------------------------------------------------------------------

  it("hydrate → no-op REBUILD → user move → save fires", async () => {
    // Scenario: deck is hydrated, syncDeckWithPicks fires a REBUILD that
    // returns the same state (no picks yet), then the user moves a card.
    // The save MUST fire — the no-op REBUILD must not leave justHydrated alive
    // to swallow the user's edit.
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

    // Hydrate with a deck that has a card we can move
    const snapshot = createEmptyDeckState("draft-1", 1);
    snapshot.zones.deck["mv-2"] = ["Lightning Bolt"];
    useLiveStore.getState().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot });

    // Simulate a no-op REBUILD: same canonical cards as what's already in the deck.
    // deckReducer will detect no zone change and return the same reference.
    useLiveStore.getState().dispatchDeck({
      type: "REBUILD",
      canonicalCards: ["Lightning Bolt"],
      scryfallData: new Map(),
    });

    // Now the user moves a card — this is the first real edit
    useLiveStore.getState().dispatchDeck({
      type: "MOVE_CARD",
      cardName: "Lightning Bolt",
      fromZone: "deck",
      fromColumn: "mv-2",
      toZone: "sideboard",
      toColumn: "mv-2",
      toIndex: 0,
    });

    // Advance past the debounce
    vi.advanceTimersByTime(1000);
    await vi.advanceTimersByTimeAsync(0);

    expect(JSON.parse(localStorage.getItem(SAVE_KEY)!).zones.sideboard["mv-2"]).toEqual([
      "Lightning Bolt",
    ]);

    vi.useRealTimers();
  });

  it("hydrate → state-changing REBUILD → no save (existing behavior preserved)", () => {
    // A REBUILD that actually changes state after hydration should still not
    // trigger a save — it is the automatic sync, not a user edit.
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

    // Hydrate with empty deck
    useLiveStore.getState().dispatchDeck({
      type: "INIT_FROM_SNAPSHOT",
      snapshot: createEmptyDeckState("draft-1", 1),
    });

    // REBUILD that adds a card (state changes, new reference returned)
    useLiveStore.getState().dispatchDeck({
      type: "REBUILD",
      canonicalCards: ["Lightning Bolt"],
      scryfallData: new Map(),
    });

    vi.advanceTimersByTime(2000);

    expect(localStorage.getItem(SAVE_KEY)).toBeNull();

    vi.useRealTimers();
  });

  it("hydrate → user edit with NO intervening REBUILD → save fires", async () => {
    // If the user dispatches a non-REBUILD action directly after hydration
    // (e.g. deck builder opened before picks loaded), the flag must be cleared
    // and the edit must be saved.
    vi.useFakeTimers();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

    // Hydrate with a deck
    const snapshot = createEmptyDeckState("draft-1", 1);
    snapshot.zones.deck["mv-2"] = ["Lightning Bolt"];
    useLiveStore.getState().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot });

    // User moves a card immediately — no REBUILD in between
    useLiveStore.getState().dispatchDeck({
      type: "MOVE_CARD",
      cardName: "Lightning Bolt",
      fromZone: "deck",
      fromColumn: "mv-2",
      toZone: "sideboard",
      toColumn: "mv-2",
      toIndex: 0,
    });

    vi.advanceTimersByTime(1000);
    await vi.advanceTimersByTimeAsync(0);

    expect(JSON.parse(localStorage.getItem(SAVE_KEY)!).zones.sideboard["mv-2"]).toEqual([
      "Lightning Bolt",
    ]);

    vi.useRealTimers();
  });
});

// ---------------------------------------------------------------------------
// Deck builder: fetchDeckState
// ---------------------------------------------------------------------------
describe("liveStore — fetchDeckState", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks the deck ready with no seat selected, without loading anything", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");

    useDraftStore.setState({ activeDraft: "draft-1" });
    useLiveStore.setState({ deckReady: false });
    getItemSpy.mockClear();
    fetchSpy.mockClear();

    useLiveStore.getState().fetchDeckState();

    expect(useLiveStore.getState().deckReady).toBe(true);
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Deck builder: setDeckBuilderActive
// ---------------------------------------------------------------------------
describe("liveStore — setDeckBuilderActive", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("toggles deckBuilderActive state", () => {
    expect(useLiveStore.getState().deckBuilderActive).toBe(false);

    useLiveStore.getState().setDeckBuilderActive(true);
    expect(useLiveStore.getState().deckBuilderActive).toBe(true);

    useLiveStore.getState().setDeckBuilderActive(false);
    expect(useLiveStore.getState().deckBuilderActive).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Deck builder: save status
// ---------------------------------------------------------------------------
describe("liveStore — deck save", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the deck as saved, then idle again", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
      useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });

      useLiveStore.getState().dispatchDeck({
        type: "SET_BASICS",
        basics: { Plains: 1, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
        scryfallData: new Map(),
      });
      await vi.advanceTimersByTimeAsync(1000);

      expect(localStorage.getItem("localDeckState:draft-1:1")).not.toBeNull();
      expect(useLiveStore.getState().deckSaveStatus).toBe("saved");

      await vi.advanceTimersByTimeAsync(2000);
      expect(useLiveStore.getState().deckSaveStatus).toBe("idle");
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// Draft-switch per-seat reset
// ---------------------------------------------------------------------------
describe("liveStore — draft-switch per-seat reset", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("clears the previous draft's floats when switching to a new draft", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    useDraftStore.setState({ activeDraft: "draft-1" });
    useLiveStore.setState({
      floatedCards: ["Counterspell"],
      floatedCardsSet: new Set(["Counterspell"]),
      floatedCardsKey: "draft-1:3",
    });

    useDraftStore.getState().setActiveDraft("draft-2");

    const s = useLiveStore.getState();
    expect(s.floatedCards).toEqual([]);
    expect(s.floatedCardsSet.size).toBe(0);
    expect(s.floatedCardsKey).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Draft-switch deck-state reset (Task 13)
// ---------------------------------------------------------------------------
describe("liveStore — draft-switch deck-state reset", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("cancels a pending debounced save when switching drafts — nothing is stored", async () => {
    vi.useFakeTimers();

    useDraftStore.setState({ activeDraft: "draft-A", selectedSeat: 1 });

    // Trigger a deck change to schedule a debounced save for draft-A
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 1, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });

    // Switch to draft-B before the debounce fires (still within 1s window)
    useDraftStore.getState().setActiveDraft("draft-B");

    // Advance past the debounce timer
    await vi.advanceTimersByTimeAsync(1500);

    // The save was for draft-A but activeDraft is now draft-B
    expect(localStorage.getItem("localDeckState:draft-A:1")).toBeNull();
  });

  it("resets deck-builder state when switching to a new draft", () => {
    // Set up draft-A with a non-empty deck state
    useDraftStore.setState({ activeDraft: "draft-A" });
    useLiveStore.setState({
      deckState: {
        ...createEmptyDeckState("draft-A", 3),
        zones: { deck: { "mv-2": ["Bolt"] }, sideboard: {} },
      },
      deckReady: true,
      deckSaveStatus: "saved",
      viewingSharedDeck: true,
    });

    // Switch to draft-B — synchronous reset must wipe deck state immediately
    useDraftStore.getState().setActiveDraft("draft-B");

    expect(useLiveStore.getState().deckSaveStatus).toBe("idle");
    expect(useLiveStore.getState().viewingSharedDeck).toBe(false);
    expect(useLiveStore.getState().deckState.draftId).toBe("");
    // mv-2 zone from draft-A must be empty (reset wipes all cards)
    expect(useLiveStore.getState().deckState.zones.deck["mv-2"]).toEqual([]);
    expect(useLiveStore.getState().deckReady).toBe(true);
  });

  it("leaves deck builder empty when draft-B has no seat selected, deckReady becomes true", () => {
    // draft-A was loaded with a deck
    useDraftStore.setState({ activeDraft: "draft-A" });
    useLiveStore.setState({
      deckState: {
        ...createEmptyDeckState("draft-A", 2),
        zones: { deck: { "mv-3": ["Counterspell"] }, sideboard: {} },
      },
      deckReady: true,
    });

    useDraftStore.getState().setActiveDraft("draft-B");

    const s = useLiveStore.getState();
    expect(useDraftStore.getState().selectedSeat).toBeNull();
    // fetchDeckState loads nothing without a seat, but must still mark
    // deckReady true with an EMPTY deck (no draft-A content)
    expect(s.deckReady).toBe(true);
    // draft-A's zones must not bleed through — either absent or empty
    const mv3Zone = s.deckState.zones.deck["mv-3"];
    expect(mv3Zone === undefined || mv3Zone.length === 0).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// shareDeck — store action (Task 29: component fetch consolidation)
// ---------------------------------------------------------------------------
describe("liveStore — shareDeck", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    Object.defineProperty(window, "location", {
      value: new URL("http://localhost:3000/"),
      writable: true,
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("POSTs to /api/deck with the current deckState and returns share URL", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ deckId: "abc123" }), { status: 200 }));

    const deckState = createEmptyDeckState("draft-1", 2);
    useLiveStore.setState({ deckState });

    const url = await useLiveStore.getState().shareDeck();

    expect(url).toBe("http://localhost:3000/?deck=abc123");
    expect(fetchSpy).toHaveBeenCalledWith("/api/deck", expect.objectContaining({ method: "POST" }));
  });

  it("throws when the server returns an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Rate limited" }), { status: 429 })
    );

    await expect(useLiveStore.getState().shareDeck()).rejects.toThrow("Rate limited");
  });
});

// ---------------------------------------------------------------------------
// Poll identity churn — idle polls produce zero deck saves (Task 23)
// ---------------------------------------------------------------------------
describe("liveStore — idle poll cycles produce zero deck saves", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("3 idle poll cycles with deck builder previously opened → zero deck saves and stable deckState reference", async () => {
    // Simulates the scenario: user opened the deck builder, then closed it.
    // deckBuilderActive is now false (fixed by Task 23), so syncDeckWithPicks
    // does not run, and the deck is not marked dirty → nothing is saved.
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });
    useLiveStore.setState({
      deckReady: true,
      deckBuilderActive: false, // modal was closed, deckBuilderActive reset
    });

    // Record the deckState reference before polls start
    const deckStateRef = useLiveStore.getState().deckState;

    // Simulate 3 poll cycles via pollCount increments
    useDraftStore.setState({ pollCount: 1 });
    await vi.advanceTimersByTimeAsync(0);
    useDraftStore.setState({ pollCount: 2 });
    await vi.advanceTimersByTimeAsync(0);
    useDraftStore.setState({ pollCount: 3 });
    await vi.advanceTimersByTimeAsync(0);

    // Advance past any debounce timers
    await vi.advanceTimersByTimeAsync(2000);

    // deckState reference must be unchanged — no rebuild occurred
    expect(useLiveStore.getState().deckState).toBe(deckStateRef);
    expect(localStorage.getItem("localDeckState:draft-1:1")).toBeNull();
  });
});

function makeLoadedBoard(): BoardData {
  return {
    picks: [],
    numSeats: 4,
    picksPerPlayer: 2,
    doublePickAfterRound: null,
    phase: "playing",
    seatNames: {},
    bannedCards: [],
    redactedSeats: [],
  };
}

// ---------------------------------------------------------------------------
// syncDeckWithPicks — floats while peeking, speculative dedup, identity handling
// ---------------------------------------------------------------------------
describe("liveStore — syncDeckWithPicks", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 404 }));
    useDraftStore.setState({ activeDraft: "draft-1" });
  });

  /** Select a seat whose deck and draft board have both arrived. */
  function showLoadedDeck(seat: number) {
    useLiveStore.setState({ deckState: createEmptyDeckState("draft-1", seat) });
    useDraftStore.setState({ selectedSeat: seat, board: makeLoadedBoard() });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not rebuild when deckBuilderActive is false", () => {
    // Arrange: deck builder not open
    useLiveStore.setState({
      deckBuilderActive: false,
      deckReady: true,
    });
    showLoadedDeck(1);
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const initialDeckState = useLiveStore.getState().deckState;

    // Build the sync function from the factory (same as liveStore.ts module-level wiring)
    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    // deckState must be unchanged
    expect(useLiveStore.getState().deckState).toBe(initialDeckState);
  });

  it("does not rebuild when deckReady is false", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: false,
    });
    showLoadedDeck(1);
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const initialDeckState = useLiveStore.getState().deckState;
    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    expect(useLiveStore.getState().deckState).toBe(initialDeckState);
  });

  it("does not rebuild when viewingSharedDeck is true", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: true,
    });
    showLoadedDeck(1);
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const initialDeckState = useLiveStore.getState().deckState;
    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    expect(useLiveStore.getState().deckState).toBe(initialDeckState);
  });

  it("includes the seat's picks in canonical cards", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
    });
    showLoadedDeck(2);
    useCardStore.setState({
      seatCardList: ["Lightning Bolt", "Counterspell"],
      scryfallDataMap: new Map(),
    });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    const { deckState } = useLiveStore.getState();
    const allCards = Object.values(deckState.zones.deck).flat();
    expect(allCards).toContain("Lightning Bolt");
    expect(allCards).toContain("Counterspell");
  });

  it("excludes floated cards while peeking at the seat", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
      isPeekingSeat: true,
    });
    showLoadedDeck(2);
    useLiveStore.setState({ floatedCards: ["Force of Will", "Brainstorm"] });
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    const { deckState } = useLiveStore.getState();
    const allCards = Object.values(deckState.zones.deck).flat();
    expect(allCards).toContain("Lightning Bolt"); // picks still included
    // Speculative cards excluded: a peek shows the seat as drafted
    expect(allCards).not.toContain("Force of Will");
    expect(allCards).not.toContain("Brainstorm");
  });

  it("includes the seat's floated cards", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
    });
    showLoadedDeck(3);
    // Selecting the seat loads its stored floats, so these are set after it.
    useLiveStore.setState({ floatedCards: ["Force of Will", "Brainstorm"] });
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    const { deckState } = useLiveStore.getState();
    const allCards = Object.values(deckState.zones.deck).flat();
    expect(allCards).toContain("Lightning Bolt");
    expect(allCards).toContain("Force of Will");
    expect(allCards).toContain("Brainstorm");
  });

  it("deduplicates speculative cards: a card floated twice counts once", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
    });
    showLoadedDeck(4);
    // Selecting the seat loads its stored floats, so these are set after it.
    useLiveStore.setState({ floatedCards: ["Brainstorm", "Brainstorm"] });
    useCardStore.setState({ seatCardList: [], scryfallDataMap: new Map() });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    const { deckState } = useLiveStore.getState();
    const allCards = Object.values(deckState.zones.deck).flat();
    const brainstormCount = allCards.filter((c) => c === "Brainstorm").length;
    expect(brainstormCount).toBe(1); // deduplicated to one copy
  });

  it("deduplicates speculative cards against picks: floated card already picked counts once", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
    });
    showLoadedDeck(5);
    // Selecting the seat loads its stored floats, so these are set after it.
    useLiveStore.setState({ floatedCards: ["Lightning Bolt"] });
    // Lightning Bolt is both picked AND floated
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: new Map() });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();

    const { deckState } = useLiveStore.getState();
    const allCards = Object.values(deckState.zones.deck).flat();
    const boltCount = allCards.filter((c) => c === "Lightning Bolt").length;
    expect(boltCount).toBe(1); // pick wins, dedup removes the speculative copy
  });
});

// ---------------------------------------------------------------------------
// Deck row migration (MIGRATE_ROWS dispatch)
// ---------------------------------------------------------------------------
describe("liveStore — deck row migration", () => {
  const counterspell: ScryCard = {
    name: "Counterspell",
    imageUri: "",
    manaCost: "{U}{U}",
    manaValue: 2,
    typeLine: "Instant",
    colors: ["U"],
    colorIdentity: ["U"],
    oracleText: "Counter target spell.",
  };
  const scryfallData = new Map([[counterspell.name, counterspell]]);

  function savedDecks(setItemSpy: MockInstance<Storage["setItem"]>): DeckState[] {
    return setItemSpy.mock.calls
      .filter(([key]) => key === "localDeckState:draft-1:1")
      .map(([, value]) => JSON.parse(value) as DeckState);
  }

  /** A deck state whose maindeck holds Counterspell in the given column. Omitting
   *  `version` produces a pre-split deck — the shape MIGRATE_ROWS acts on. */
  function deckStateWithCounterspell(column: string, version?: number): DeckState {
    const base = createEmptyDeckState("draft-1", 1);
    const state: DeckState = {
      ...base,
      zones: {
        deck: { ...base.zones.deck, [column]: ["Counterspell"] },
        sideboard: base.zones.sideboard,
      },
    };
    if (version === undefined) delete state.version;
    else state.version = version;
    return state;
  }

  // Captured before any test swaps in a recording stub; resetStores() only
  // resets data fields, so the real action has to be put back by hand.
  const realDispatchDeck = useLiveStore.getState().dispatchDeck;

  beforeEach(() => {
    localStorage.clear();
    resetStores();
    useLiveStore.setState({ dispatchDeck: realDispatchDeck });
    useCardStore.setState({ seatCardList: [], scryfallDataMap: new Map() });
    useDraftStore.setState({ activeDraft: "draft-1", selectedSeat: 1 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("dispatches MIGRATE_ROWS before REBUILD when the deck builder syncs", () => {
    const dispatched: DeckAction["type"][] = [];
    useDraftStore.setState({ board: makeLoadedBoard() });
    useLiveStore.setState({
      deckState: createEmptyDeckState("draft-1", 1),
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
      dispatchDeck: (action: DeckAction) => {
        dispatched.push(action.type);
      },
    });
    useCardStore.setState({ seatCardList: ["Counterspell"], scryfallDataMap: scryfallData });
    dispatched.length = 0; // opening the builder syncs too

    makeSyncDeckWithPicks(useLiveStore.getState)();

    expect(dispatched).toEqual(["MIGRATE_ROWS", "REBUILD"]);
  });

  it("migrates rows but does not REBUILD while viewing a shared deck", () => {
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: true,
      deckState: deckStateWithCounterspell("mv-2"),
    });
    useCardStore.setState({ seatCardList: ["Lightning Bolt"], scryfallDataMap: scryfallData });

    makeSyncDeckWithPicks(useLiveStore.getState)();

    const { deckState } = useLiveStore.getState();
    expect(deckState.zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(deckState.zones.deck["mv-2"]).toEqual([]);
    // A REBUILD would have pulled the seat's pick into the snapshot.
    expect(Object.values(deckState.zones.deck).flat()).not.toContain("Lightning Bolt");
  });

  it("marks the deck ready on entering a shared view, so the sync can migrate it", () => {
    useLiveStore.getState().enterSharedView("draft-1", 1, deckStateWithCounterspell("mv-2"));
    useLiveStore.setState({ deckBuilderActive: true });
    // Entering a shared view resets the card store, so card data lands after
    // the snapshot does — which is why the migration is driven by a sync rather
    // than done once at load.
    useCardStore.setState({ scryfallDataMap: scryfallData });

    // fetchDeckState bails in shared view, so enterSharedView is the only thing
    // that can mark the snapshot loaded — and the sync is gated on it.
    expect(useLiveStore.getState().deckReady).toBe(true);

    makeSyncDeckWithPicks(useLiveStore.getState)();

    expect(useLiveStore.getState().deckState.zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
  });

  it("does not mark the deck dirty when the state is already at the current version", async () => {
    vi.useFakeTimers();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
      deckState: deckStateWithCounterspell("nc-mv-2", 1),
    });
    useCardStore.setState({ seatCardList: ["Counterspell"], scryfallDataMap: scryfallData });

    const deckStateRef = useLiveStore.getState().deckState;
    makeSyncDeckWithPicks(useLiveStore.getState)();
    await vi.advanceTimersByTimeAsync(2000);

    expect(useLiveStore.getState().deckState).toBe(deckStateRef);
    expect(savedDecks(setItemSpy)).toHaveLength(0);
  });

  it("persists the migration once for a pre-split deck", async () => {
    vi.useFakeTimers();
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
      deckState: deckStateWithCounterspell("mv-2"),
    });
    useCardStore.setState({ seatCardList: ["Counterspell"], scryfallDataMap: scryfallData });

    const syncDeck = makeSyncDeckWithPicks(useLiveStore.getState);
    syncDeck();
    await vi.advanceTimersByTimeAsync(2000);

    const bodies = savedDecks(setItemSpy);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(bodies[0].version).toBe(1);

    // The version stamp makes every later sync a no-op — no second save.
    syncDeck();
    await vi.advanceTimersByTimeAsync(2000);
    expect(savedDecks(setItemSpy)).toHaveLength(1);
  });

  it("re-runs the sync when scryfallDataMap arrives", async () => {
    vi.useFakeTimers();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));

    // Picks land first, while card data is still loading: nothing to classify.
    useCardStore.setState({ seatCardList: ["Counterspell"] });
    useLiveStore.setState({
      deckBuilderActive: true,
      deckReady: true,
      viewingSharedDeck: false,
      deckState: deckStateWithCounterspell("mv-2"),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(useLiveStore.getState().deckState.zones.deck["mv-2"]).toEqual(["Counterspell"]);

    useCardStore.setState({ scryfallDataMap: scryfallData });
    await vi.advanceTimersByTimeAsync(100);

    expect(useLiveStore.getState().deckState.zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
  });
});

describe("liveStore — peekSeat", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStores();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("leaves a shared deck behind without saving it over your local deck for that seat", async () => {
    const localDeck = createEmptyDeckState("sheet-1", 3);
    localDeck.basicLands.Island = 4;
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(localDeck));

    const sharedDeck = createEmptyDeckState("sheet-1", 3);
    sharedDeck.basicLands.Island = 9;
    useLiveStore.getState().enterSharedView("sheet-1", 3, sharedDeck);
    useDraftStore.setState({ board: makeBoard() });
    await vi.advanceTimersByTimeAsync(0);
    expect(useLiveStore.getState().deckState.basicLands.Island).toBe(9);

    useLiveStore.getState().peekSeat("sheet-1", 3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(useLiveStore.getState().viewingSharedDeck).toBe(false);
    expect(useLiveStore.getState().deckState.basicLands.Island).toBe(0);

    useLiveStore.getState().leavePeek("sheet-1", 3);
    await vi.advanceTimersByTimeAsync(2000);

    expect(useLiveStore.getState().deckState.basicLands.Island).toBe(4);
    const stored = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!) as DeckState;
    expect(stored.basicLands.Island).toBe(4);
  });

  it("saves a pending local edit before moving to another draft", async () => {
    useDraftStore.setState({ activeDraft: "sheet-1", selectedSeat: 3 });
    useDraftStore.setState({ board: makeBoard() });
    await vi.advanceTimersByTimeAsync(0);
    useLiveStore.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: 6, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });

    useLiveStore.getState().peekSeat("sheet-2", 5);
    await vi.advanceTimersByTimeAsync(0);

    const stored = JSON.parse(localStorage.getItem("localDeckState:sheet-1:3")!) as DeckState;
    expect(stored.basicLands.Island).toBe(6);
    expect(useDraftStore.getState().activeDraft).toBe("sheet-2");
    expect(useDraftStore.getState().selectedSeat).toBe(5);
  });
});
