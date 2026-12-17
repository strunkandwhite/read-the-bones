// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { getCardStatus, getImageUrl } from "./selectors";
import { useDraftStore } from "./draftStore";
import { useCardStore, EMPTY_CARD_DATA, EMPTY_DRAFT_STATS } from "./cardStore";
import { useLiveStore } from "./liveStore";
import { createEmptyDeckState } from "@/core/deckBuilder";

function resetStores() {
  useDraftStore.setState({
    selectedDrafts: new Set(),
    activeDraft: null,
    selectedSeat: null,
    hideTaken: true,
    completedDraftIds: [],
    hydrated: false,
    dataVersion: 0,
    liveDraftStatus: null,
    board: null,
    poolAsOfDraft: null,
    syncStatus: { lastSyncedAt: "0", syncInProgress: false, activeDrafts: [] },
  });

  useCardStore.setState({
    cardData: EMPTY_CARD_DATA,
    draftStats: EMPTY_DRAFT_STATS,
    isLoading: false,
    searchQuery: "",
    colorFilter: [],
    colorFilterMode: "inclusive",
    scryfallMatchNames: null,
    scryfallDataMap: new Map(),
    cardStatsMap: new Map(),
    takenCardNamesSet: undefined,
    takenCardCounts: undefined,
    seatCardNames: undefined,
    seatCardList: undefined,
    bannedCardNamesSet: undefined,
    displayCards: [],
    searchFilteredCards: [],
    availableCount: 0,
    drafts: [],
    selectedCard: null,
    cardStatsDetail: null,
    cardStatsLoading: false,
  });

  useLiveStore.setState({
    seatToken: null,
    mySeat: null,
    displayName: null,
    floatedCards: [],
    floatedCardsSet: new Set<string>(),
    deckState: createEmptyDeckState("", 0),
    deckReady: false,
    deckSaveStatus: "idle",
    deckBuilderActive: false,
  });
}

// ---------------------------------------------------------------------------
// getCardStatus
// ---------------------------------------------------------------------------

describe("getCardStatus", () => {
  beforeEach(() => {
    resetStores();
  });

  it("returns 'picked' when card is in seatCardNames", () => {
    useCardStore.setState({ seatCardNames: new Set(["Lightning Bolt"]) });
    expect(getCardStatus("Lightning Bolt")).toBe("picked");
  });

  it("'picked' takes priority over 'taken' when your pick took the last copy (Fury case)", () => {
    useCardStore.setState({
      seatCardNames: new Set(["Fury"]),
      takenCardNamesSet: new Set(["Fury"]),
    });
    expect(getCardStatus("Fury")).toBe("picked");
  });

  it("returns 'floated' when authed and card is in floatedCards", () => {
    useDraftStore.setState({ selectedSeat: 3 });
    useLiveStore.setState({
      mySeat: 3,
      floatedCards: ["Dark Ritual"],
      floatedCardsSet: new Set(["Dark Ritual"]),
    });
    expect(getCardStatus("Dark Ritual")).toBe("floated");
  });

  it("'floated' takes priority over 'picked'", () => {
    useDraftStore.setState({ selectedSeat: 3 });
    useLiveStore.setState({
      mySeat: 3,
      floatedCards: ["Dark Ritual"],
      floatedCardsSet: new Set(["Dark Ritual"]),
    });
    useCardStore.setState({ seatCardNames: new Set(["Dark Ritual"]) });
    expect(getCardStatus("Dark Ritual")).toBe("floated");
  });

  it("returns 'taken' when card is in takenCardNamesSet but not picked", () => {
    useCardStore.setState({ takenCardNamesSet: new Set(["Brainstorm"]) });
    expect(getCardStatus("Brainstorm")).toBe("taken");
  });

  it("returns 'none' for an unknown card", () => {
    expect(getCardStatus("Unknown Card")).toBe("none");
  });

  it("does not return 'floated' when not authed (mySeat is null)", () => {
    useDraftStore.setState({ selectedSeat: 1 });
    useLiveStore.setState({
      mySeat: null,
      floatedCards: ["Ponder"],
      floatedCardsSet: new Set(["Ponder"]),
    });
    expect(getCardStatus("Ponder")).toBe("none");
  });

  it("does not return 'floated' when mySeat differs from selectedSeat", () => {
    useDraftStore.setState({ selectedSeat: 1 });
    useLiveStore.setState({
      mySeat: 2,
      floatedCards: ["Force of Will"],
      floatedCardsSet: new Set(["Force of Will"]),
    });
    expect(getCardStatus("Force of Will")).toBe("none");
  });
});

// ---------------------------------------------------------------------------
// getCardStatus — local deck mode
// ---------------------------------------------------------------------------

describe("getCardStatus — local deck mode", () => {
  beforeEach(() => {
    resetStores();
  });

  it("reports floated without auth when local deck mode is active", () => {
    // activeDraft is set before board: the activeDraft subscription clears
    // board on every switch, so a board set in the same call would be wiped
    // straight back out.
    useDraftStore.setState({ activeDraft: "sheet-1" });
    useDraftStore.setState({
      selectedSeat: 3,
      board: {
        picks: [],
        numSeats: 10,
        picksPerPlayer: 45,
        doublePickAfterRound: null,
        phase: "complete",
        seatNames: {},
        bannedCards: [],
        isSheetDraft: true,
        redactedSeats: [],
      },
    });
    useLiveStore.setState({
      floatedCards: ["Sylvan Library"],
      floatedCardsSet: new Set(["Sylvan Library"]),
    });

    expect(getCardStatus("Sylvan Library")).toBe("floated");
  });

  it("does not report floated for live-draft spectators", () => {
    useDraftStore.setState({ activeDraft: "live-1" });
    useDraftStore.setState({
      selectedSeat: 3,
      board: {
        picks: [],
        numSeats: 10,
        picksPerPlayer: 45,
        doublePickAfterRound: null,
        phase: "drafting",
        seatNames: {},
        bannedCards: [],
        isSheetDraft: false,
        redactedSeats: [],
      },
    });
    useLiveStore.setState({
      floatedCards: ["Sylvan Library"],
      floatedCardsSet: new Set(["Sylvan Library"]),
    });

    expect(getCardStatus("Sylvan Library")).toBe("none");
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
