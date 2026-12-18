// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { MockInstance } from "vitest";
import { useDeckStore, isDeckOnScreen, visibleFloats } from "./deckStore";
import { useDraftStore, _resetPollingState } from "./draftStore";
import type { BoardData } from "./draftStore";
import { _resetSearchState, useCardStore, EMPTY_CARD_DATA, EMPTY_DRAFT_STATS } from "./cardStore";
import { createEmptyDeckState } from "@/core/deckBuilder";
import type { DeckEdit } from "@/core/deckBuilder";
import type { CardStatsResponse } from "@/core/getCards";
import type { DeckState, ScryCard } from "@/core/types";

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));
vi.mock("@/core/isLocal", () => ({ isLocalClient: () => false }));

function scry(name: string, manaValue: number, typeLine: string): ScryCard {
  return {
    name,
    imageUri: "",
    manaCost: "",
    manaValue,
    typeLine,
    colors: [],
    colorIdentity: [],
    oracleText: "",
  };
}
const BOLT = scry("Bolt", 1, "Instant");
const COUNTERSPELL = scry("Counterspell", 2, "Instant");
const BEARS = scry("Grizzly Bears", 2, "Creature — Bear");
const PONDER = scry("Ponder", 1, "Sorcery");

function resetStores() {
  _resetPollingState();
  _resetSearchState();
  useDraftStore.setState({
    selectedDrafts: new Set(["old"]),
    activeDraft: null,
    selectedSeat: null,
    board: null,
  });
  useCardStore.setState({
    cardData: EMPTY_CARD_DATA,
    isLoading: false,
    scryfallDataMap: new Map(),
    seatCardList: undefined,
    seatCardNames: undefined,
    takenCardNamesSet: undefined,
  });
  useDeckStore.setState({
    deckState: createEmptyDeckState("", 0),
    deckView: "own",
    floatedCards: [],
    deckSaveStatus: "idle",
  });
}

/** Lets running fetches finish (every one is answered 404). */
const settle = () => vi.advanceTimersByTimeAsync(0);

/** Selects a draft and seat together, as hydration and a season click do. */
function select(draftId: string | null, seat: number | null) {
  useDraftStore.setState({ activeDraft: draftId, selectedSeat: seat });
}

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

/** Card data lands with details for these cards. */
function knowCards(cards: ScryCard[], cubeCopies: Record<string, number> = {}) {
  const cardData = {
    ...EMPTY_CARD_DATA,
    cards: cards.map((scryfall) => ({ cardName: scryfall.name, scryfall })),
    cubeCopies,
  } as unknown as CardStatsResponse;
  useCardStore.getState().hydrate(cardData, EMPTY_DRAFT_STATS);
}

const deck = () => useDeckStore.getState().deckState;
const allCards = (state: DeckState = deck()) =>
  [
    ...Object.values(state.zones.deck).flat(),
    ...Object.values(state.zones.sideboard).flat(),
  ].sort();
const stored = (key: string) => localStorage.getItem(key);
const storedDeck = (draftId: string, seat: number) =>
  JSON.parse(stored(`localDeckState:${draftId}:${seat}`)!) as DeckState;
const storedFloats = (draftId: string, seat: number) =>
  JSON.parse(stored(`localFloats:${draftId}:${seat}`) ?? "null") as string[] | null;

function setIslands(n: number) {
  useDeckStore.getState().editDeck({
    type: "SET_BASICS",
    basics: { Plains: 0, Island: n, Swamp: 0, Mountain: 0, Forest: 0 },
    scryfallData: new Map(),
  });
}

function storageWrites(setItemSpy: MockInstance<Storage["setItem"]>): string[] {
  return setItemSpy.mock.calls
    .map(([key]) => key)
    .filter((key) => key.startsWith("localDeckState:") || key.startsWith("localFloats:"));
}

beforeEach(async () => {
  vi.useFakeTimers();
  localStorage.clear();
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}", { status: 404 }));
  resetStores();
  await settle();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// visibleFloats
// ---------------------------------------------------------------------------
describe("visibleFloats", () => {
  const shown = (
    floatedCards: string[],
    picks: string[],
    takenCardNames: Set<string> | undefined,
    isLoading = false
  ) => visibleFloats({ floatedCards, picks, takenCardNames, isLoading });

  it("keeps added cards in order", () => {
    expect(shown(["Land Tax", "Sylvan Library"], ["Sol Ring"], new Set())).toEqual([
      "Land Tax",
      "Sylvan Library",
    ]);
  });

  it("drops a card the seat already picked, even while cards load", () => {
    expect(shown(["Sylvan Library", "Land Tax"], ["Sylvan Library"], undefined)).toEqual([
      "Land Tax",
    ]);
    expect(shown(["Sylvan Library", "Land Tax"], ["Sylvan Library"], undefined, true)).toEqual([
      "Land Tax",
    ]);
  });

  it("lists a duplicated card once", () => {
    expect(shown(["Land Tax", "Land Tax"], [], undefined)).toEqual(["Land Tax"]);
  });

  it("drops a fully taken card, and keeps it while taken cards are unknown", () => {
    expect(shown(["Land Tax", "Doom Blade"], [], new Set(["Land Tax"]))).toEqual(["Doom Blade"]);
    expect(shown(["Land Tax", "Doom Blade"], [], undefined)).toEqual(["Land Tax", "Doom Blade"]);
  });

  it("keeps a card that looks fully taken while card data loads", () => {
    expect(shown(["Land Tax", "Doom Blade"], [], new Set(["Land Tax"]), true)).toEqual([
      "Land Tax",
      "Doom Blade",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Loading the selected seat
// ---------------------------------------------------------------------------
describe("deckStore — loading the selected seat", () => {
  it("loads the seat's deck and added cards when a draft and seat are selected", () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));
    const arrangement = createEmptyDeckState("sheet-1", 3);
    arrangement.zones.deck["mv-0-1"] = ["Sol Ring"];
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(arrangement));

    select("sheet-1", 3);

    const state = useDeckStore.getState();
    expect(state.floatedCards).toEqual(["Doom Blade"]);
    expect(state.deckState.zones.deck["mv-0-1"]).toEqual(["Sol Ring"]);
    expect(state.deckState.seat).toBe(3);
    expect(state.deckView).toBe("own");
  });

  it("starts an empty deck with the seat's identity when nothing is stored, without any fetch", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    useDraftStore.setState({ activeDraft: "sheet-1" });
    fetchSpy.mockClear();

    useDraftStore.setState({ selectedSeat: 3 });

    expect(deck().draftId).toBe("sheet-1");
    expect(deck().seat).toBe(3);
    expect(allCards()).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("loads seats saved by the current version unchanged, in both deck shapes", async () => {
    // Written by the version before this store: the split shape for seat 3,
    // the shape from before the creature/non-creature split for seat 4.
    const currentShape =
      '{"draftId":"d1","seat":3,"version":1,"zones":{"deck":{"mv-0-1":["Bolt"],"mv-2":[],' +
      '"mv-3":[],"mv-4":[],"mv-5":[],"mv-6+":[],"nc-mv-0-1":[],"nc-mv-2":["Counterspell"],' +
      '"nc-mv-3":[],"nc-mv-4":[],"nc-mv-5":[],"nc-mv-6+":[],"lands":["Island","Island"]},' +
      '"sideboard":{"mv-0-1":["Ponder"],"mv-2":[],"mv-3":[],"mv-4":[],"mv-5":[],"mv-6+":[],' +
      '"lands":[]}},"basicLands":{"Plains":0,"Island":2,"Swamp":0,"Mountain":0,"Forest":0}}';
    const preSplitShape =
      '{"draftId":"d1","seat":4,"zones":{"deck":{"mv-0-1":[],"mv-2":["Grizzly Bears",' +
      '"Counterspell"],"mv-3":[],"mv-4":[],"mv-5":[],"mv-6+":[],"lands":[]},"sideboard":' +
      '{"mv-0-1":[],"mv-2":[],"mv-3":[],"mv-4":[],"mv-5":[],"mv-6+":[],"lands":[]}},' +
      '"basicLands":{"Plains":0,"Island":0,"Swamp":0,"Mountain":0,"Forest":0}}';
    const seat3Floats = '["Ponder"]';
    localStorage.setItem("localDeckState:d1:3", currentShape);
    localStorage.setItem("localDeckState:d1:4", preSplitShape);
    localStorage.setItem("localFloats:d1:3", seat3Floats);

    select("d1", 3);
    await settle();
    knowCards([BOLT, COUNTERSPELL, BEARS, PONDER], { Counterspell: 2 });
    showBoard([
      [3, "Bolt"],
      [3, "Counterspell"],
      [4, "Grizzly Bears"],
      [4, "Counterspell"],
    ]);

    expect(useDeckStore.getState().floatedCards).toEqual(["Ponder"]);
    expect(deck()).toEqual(JSON.parse(currentShape));

    useDraftStore.getState().setSelectedSeat(4);
    expect(deck().zones.deck["mv-2"]).toEqual(["Grizzly Bears"]);
    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);

    expect(stored("localDeckState:d1:3")).toBe(currentShape);
    expect(stored("localDeckState:d1:4")).toBe(preSplitShape);
    expect(stored("localFloats:d1:3")).toBe(seat3Floats);
  });

  it("reads nothing with no seat selected", () => {
    useDraftStore.setState({ activeDraft: "draft-1" });
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");
    getItemSpy.mockClear();

    useDraftStore.setState({ selectedSeat: null, activeDraft: "draft-2" });

    expect(getItemSpy.mock.calls.map(([key]) => key)).not.toContainEqual(
      expect.stringMatching(/^local(DeckState|Floats):/)
    );
    expect(deck().draftId).toBe("");
    expect(useDeckStore.getState().floatedCards).toEqual([]);
  });

  it("clears the deck and added cards when the draft is cleared", () => {
    localStorage.setItem("localFloats:draft-1:3", JSON.stringify(["Counterspell"]));
    select("draft-1", 3);
    expect(useDeckStore.getState().floatedCards).toEqual(["Counterspell"]);

    useDraftStore.setState({ activeDraft: null });

    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(deck().draftId).toBe("");
  });

  it("switching drafts replaces the deck and added cards with the new draft's", () => {
    localStorage.setItem("localFloats:draft-A:3", JSON.stringify(["Counterspell"]));
    localStorage.setItem("selectedSeats", JSON.stringify({ "draft-A": 3 }));
    useDraftStore.getState().setActiveDraft("draft-A");
    setIslands(4);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");

    useDraftStore.getState().setActiveDraft("draft-B");

    const state = useDeckStore.getState();
    expect(useDraftStore.getState().selectedSeat).toBeNull();
    expect(state.floatedCards).toEqual([]);
    expect(state.deckState.draftId).toBe("");
    expect(allCards()).toEqual([]);
    expect(state.deckState.basicLands.Island).toBe(0);
    expect(state.deckSaveStatus).toBe("idle");
    expect(state.deckView).toBe("own");
  });

  it("an edit made just before switching drafts stays with its own draft", () => {
    localStorage.setItem("selectedSeats", JSON.stringify({ "draft-A": 1, "draft-B": 1 }));
    useDraftStore.getState().setActiveDraft("draft-A");
    setIslands(1);

    useDraftStore.getState().setActiveDraft("draft-B");

    expect(storedDeck("draft-A", 1).basicLands.Island).toBe(1);
    expect(stored("localDeckState:draft-B:1")).toBeNull();
    expect(deck().basicLands.Island).toBe(0);
  });

  it("switching seat replaces the added cards with the new seat's, and later adds go to it alone", async () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));
    localStorage.setItem("localFloats:sheet-1:4", JSON.stringify(["Land Tax"]));
    select("sheet-1", 3);
    await settle();
    showBoard([[3, "Doom Blade"]]);

    useDraftStore.getState().setSelectedSeat(4);
    expect(useDeckStore.getState().floatedCards).toEqual(["Land Tax"]);
    useDeckStore.getState().addFloat("Brainstorm");

    expect(storedFloats("sheet-1", 4)).toEqual(["Land Tax", "Brainstorm"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Doom Blade"]);
  });
});

// ---------------------------------------------------------------------------
// Edits and saving
// ---------------------------------------------------------------------------
describe("deckStore — edits", () => {
  beforeEach(async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([]);
  });

  it("saves an edit immediately under the deck's own draft and seat", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    setIslands(8);
    expect(storedDeck("sheet-1", 3).basicLands.Island).toBe(8);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");

    // The deck carries its own identity; the selection does not decide the key.
    useDeckStore.setState({ deckState: createEmptyDeckState("sheet-1", 5) });
    setIslands(2);
    expect(storedDeck("sheet-1", 5).basicLands.Island).toBe(2);
    expect(storedDeck("sheet-1", 3).basicLands.Island).toBe(8);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("applies the action through the deck reducer", () => {
    useDeckStore.setState({
      deckState: {
        ...createEmptyDeckState("sheet-1", 3),
        zones: createEmptyDeckState("", 0).zones,
      },
    });
    useDeckStore.getState().editDeck({
      type: "SET_BASICS",
      basics: { Plains: 2, Island: 0, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    });
    expect(deck().zones.deck["lands"]).toEqual(["Plains", "Plains"]);
    expect(deck().basicLands.Plains).toBe(2);
  });

  it("takes only the viewer's own edits, never a rebuild or a row migration", () => {
    const { editDeck } = useDeckStore.getState();
    // Checked by the type checker, not run: editDeck saves what it is given.
    const neverCalled = () => {
      // @ts-expect-error REBUILD follows the picks
      editDeck({ type: "REBUILD", canonicalCards: [], scryfallData: new Map() });
      // @ts-expect-error MIGRATE_ROWS follows card details
      editDeck({ type: "MIGRATE_ROWS", scryfallData: new Map() });
    };
    expect(neverCalled).toBeTypeOf("function");
  });

  it("after a load and a rebuild, the user's first edit is saved", async () => {
    knowCards([BOLT]);
    showBoard([[3, "Bolt"]]);
    expect(allCards()).toEqual(["Bolt"]);
    expect(stored("localDeckState:sheet-1:3")).toBeNull();

    useDeckStore.getState().editDeck({
      type: "MOVE_CARD",
      cardName: "Bolt",
      fromZone: "deck",
      fromColumn: "nc-mv-0-1",
      toZone: "sideboard",
      toColumn: "mv-0-1",
      toIndex: 0,
    });

    expect(storedDeck("sheet-1", 3).zones.sideboard["mv-0-1"]).toEqual(["Bolt"]);
  });

  it("shows the deck as saved, then idle again", async () => {
    setIslands(1);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");
    await vi.advanceTimersByTimeAsync(2000);
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
  });

  it("does not save, or report Saved, while the deck has no identity", () => {
    select("sheet-1", null);
    setIslands(1);
    expect(stored("localDeckState:sheet-1:3")).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
  });

  it("does not report Saved, or throw, when storage is full", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    expect(() => setIslands(3)).not.toThrow();
    expect(deck().basicLands.Island).toBe(3);
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");

    expect(() => useDeckStore.getState().addFloat("Doom Blade")).not.toThrow();
    expect(useDeckStore.getState().floatedCards).toEqual(["Doom Blade"]);
  });

  it("drops Saved when a later write fails", async () => {
    setIslands(1);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");

    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    setIslands(2);

    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
    expect(storedDeck("sheet-1", 3).basicLands.Island).toBe(1);
  });

  it("a peek does not show Saved from the viewer's last edit", async () => {
    setIslands(1);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");

    useDeckStore.getState().peekSeat("sheet-1", 3);
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
    // The timer from the earlier save must not touch a later one.
    useDeckStore.getState().showOwnDeck("sheet-1", 3);
    setIslands(2);
    await vi.advanceTimersByTimeAsync(1500);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");
  });

  it("addFloat does nothing with a seat but no draft", () => {
    select(null, 3);

    useDeckStore.getState().addFloat("Doom Blade");

    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(stored("localFloats::0")).toBeNull();
    expect(localStorage.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Filling from picks
// ---------------------------------------------------------------------------
describe("deckStore — filling from picks", () => {
  it("fills a newly selected seat's deck from its picks", async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([
      [3, "Bolt"],
      [4, "Counterspell"],
    ]);

    useDraftStore.getState().setSelectedSeat(4);

    expect(deck().seat).toBe(4);
    expect(allCards()).toEqual(["Counterspell"]);
  });

  it("never fills one seat's deck with another seat's picks, even for a moment", async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([
      [3, "Bolt"],
      [4, "Counterspell"],
    ]);
    const seenSeat3Cards: string[][] = [];
    const unsubscribe = useDeckStore.subscribe((state) => {
      if (state.deckState.seat === 3) seenSeat3Cards.push(allCards(state.deckState));
    });

    // cardStore recomputes the picks for seat 4 before the deck for seat 4 loads.
    useDraftStore.getState().setSelectedSeat(4);
    unsubscribe();

    expect(seenSeat3Cards.flat()).not.toContain("Counterspell");
    expect(allCards()).toEqual(["Counterspell"]);
  });

  it("includes every copy of the seat's picks", async () => {
    select("sheet-1", 2);
    await settle();
    showBoard([
      [2, "Bolt"],
      [2, "Counterspell"],
      [2, "Bolt"],
      [1, "Ponder"],
    ]);
    expect(allCards()).toEqual(["Bolt", "Bolt", "Counterspell"]);
  });

  it("includes the seat's added cards, once each, and once beside a pick of the same card", async () => {
    localStorage.setItem(
      "localFloats:sheet-1:3",
      JSON.stringify(["Force of Will", "Brainstorm", "Brainstorm", "Bolt"])
    );
    select("sheet-1", 3);
    await settle();
    showBoard([[3, "Bolt"]]);

    expect(allCards()).toEqual(["Bolt", "Brainstorm", "Force of Will"]);
  });

  it("does not strip a stored arrangement before the board arrives", async () => {
    // The previous draft's card data says seat 3 picked something else; until
    // this draft's board arrives, that is what cardStore reports.
    knowCards([]);
    useCardStore.setState({
      cardData: { ...useCardStore.getState().cardData, takenCards: [{ name: "Other", seat: 3 }] },
    });
    const arrangement = createEmptyDeckState("d1", 3);
    arrangement.zones.sideboard["mv-2"] = ["Counterspell"];
    arrangement.zones.deck["mv-0-1"] = ["Bolt"];
    const json = JSON.stringify(arrangement);
    localStorage.setItem("localDeckState:d1:3", json);

    select("d1", 3);
    await settle();
    expect(useCardStore.getState().seatCardList).toEqual(["Other"]);
    expect(isDeckOnScreen()).toBe(false);
    expect(deck()).toEqual(arrangement);

    showBoard([
      [3, "Bolt"],
      [3, "Counterspell"],
    ]);
    expect(isDeckOnScreen()).toBe(true);
    expect(deck()).toEqual(arrangement);
    expect(stored("localDeckState:d1:3")).toBe(json);
  });

  it("waits for card details before filing a pick, then files it by mana value", async () => {
    select("sheet-1", 3);
    await settle();
    useCardStore.setState({ isLoading: true });
    showBoard([[3, "Counterspell"]]);
    expect(allCards()).toEqual([]);

    knowCards([COUNTERSPELL]);
    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
  });

  it("fills a pick with unknown details once the card fetch ends without them", async () => {
    select("sheet-1", 3);
    await settle();
    useCardStore.setState({ isLoading: true });
    showBoard([[3, "Counterspell"]]);
    expect(allCards()).toEqual([]);

    useCardStore.setState({ isLoading: false });
    expect(deck().zones.deck["mv-0-1"]).toEqual(["Counterspell"]);
  });

  it("repeated syncs with nothing new keep the same deck object and write nothing", async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    select("draft-1", 1);
    await settle();
    showBoard([[1, "Bolt"]]);
    const deckRef = deck();

    showBoard([[1, "Bolt"]]);
    showBoard([[1, "Bolt"]]);
    useCardStore.setState({ isLoading: true });
    useCardStore.setState({ isLoading: false });
    await vi.advanceTimersByTimeAsync(2000);

    expect(deck()).toBe(deckRef);
    expect(storageWrites(setItemSpy)).toEqual([]);
  });

  it("does not write to storage when picks or row splits change the deck", async () => {
    const preSplit = createEmptyDeckState("d1", 3) as DeckState;
    delete preSplit.version;
    preSplit.zones.deck["mv-2"] = ["Counterspell", "Grizzly Bears"];
    const json = JSON.stringify(preSplit);
    localStorage.setItem("localDeckState:d1:3", json);
    localStorage.setItem("localFloats:d1:3", '["Ponder"]');
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    select("d1", 3);
    await settle();
    showBoard([
      [3, "Counterspell"],
      [3, "Grizzly Bears"],
    ]);
    knowCards([COUNTERSPELL, BEARS, BOLT, PONDER]);
    showBoard([
      [3, "Counterspell"],
      [3, "Grizzly Bears"],
      [3, "Bolt"],
      [2, "Ponder"],
    ]);

    expect(deck().zones.deck["mv-2"]).toEqual(["Grizzly Bears"]);
    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(deck().zones.deck["nc-mv-0-1"]).toEqual(["Bolt"]);
    expect(allCards()).not.toContain("Ponder");
    expect(storageWrites(setItemSpy)).toEqual([]);
    expect(stored("localDeckState:d1:3")).toBe(json);
    expect(stored("localFloats:d1:3")).toBe('["Ponder"]');
  });
});

// ---------------------------------------------------------------------------
// Added cards
// ---------------------------------------------------------------------------
describe("deckStore — added cards", () => {
  beforeEach(async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([]);
  });

  it("addFloat stores the card and shows it, without any fetch", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    useDeckStore.getState().addFloat("Sylvan Library");

    expect(useDeckStore.getState().floatedCards).toEqual(["Sylvan Library"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Sylvan Library"]);
    expect(allCards()).toEqual(["Sylvan Library"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("adding a card already added changes nothing", () => {
    useDeckStore.getState().addFloat("Sylvan Library");
    const floatsRef = useDeckStore.getState().floatedCards;
    useDeckStore.getState().addFloat("Sylvan Library");
    expect(useDeckStore.getState().floatedCards).toBe(floatsRef);
    expect(storedFloats("sheet-1", 3)).toEqual(["Sylvan Library"]);
  });

  it("removeFloat updates the list, storage and the deck", () => {
    useDeckStore.getState().addFloat("Sylvan Library");
    useDeckStore.getState().addFloat("Land Tax");
    useDeckStore.getState().removeFloat("Sylvan Library");

    expect(useDeckStore.getState().floatedCards).toEqual(["Land Tax"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Land Tax"]);
    expect(allCards()).toEqual(["Land Tax"]);
  });

  it("addFloat and removeFloat do nothing with no seat selected", () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Doom Blade"]));
    useDraftStore.setState({ selectedSeat: null });

    useDeckStore.getState().addFloat("Sylvan Library");
    useDeckStore.getState().removeFloat("Doom Blade");

    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Doom Blade"]);
  });

  it("shows an added card before any card data has arrived", () => {
    useCardStore.setState({ takenCardNamesSet: undefined });
    useDeckStore.getState().addFloat("Land Tax");
    expect(allCards()).toEqual(["Land Tax"]);
  });

  it("keeps showing an added card while copies of it remain", () => {
    knowCards([], { "Doom Blade": 2 });
    useDeckStore.getState().addFloat("Doom Blade");
    showBoard([[1, "Doom Blade"]]);

    expect(allCards()).toEqual(["Doom Blade"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Doom Blade"]);
  });

  it("a pick by the viewed seat turns the added card into the pick, without writing storage", () => {
    useDeckStore.getState().addFloat("Sylvan Library");
    useDeckStore.getState().addFloat("Land Tax");

    showBoard([[3, "Sylvan Library"]]);

    expect(allCards()).toEqual(["Land Tax", "Sylvan Library"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Sylvan Library", "Land Tax"]);
  });

  it("a stored added card already picked when the seat loads shows once, and storage is untouched", async () => {
    localStorage.setItem("localFloats:sheet-1:5", JSON.stringify(["Doom Blade", "Land Tax"]));
    showBoard([[5, "Doom Blade"]]);

    useDraftStore.getState().setSelectedSeat(5);

    expect(allCards()).toEqual(["Doom Blade", "Land Tax"]);
    expect(storedFloats("sheet-1", 5)).toEqual(["Doom Blade", "Land Tax"]);
  });

  it("never writes added cards to storage when they are picked or taken: they leave the screen, and return if the pick is undone", () => {
    useDeckStore.getState().addFloat("Sylvan Library");
    useDeckStore.getState().addFloat("Land Tax");
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    // Another seat takes the only copy of Land Tax; the viewed seat picks Sylvan Library.
    showBoard([
      [1, "Land Tax"],
      [3, "Sylvan Library"],
    ]);
    expect(allCards()).toEqual(["Sylvan Library"]);

    // The sheet is corrected: both picks are undone.
    showBoard([]);
    expect(allCards()).toEqual(["Land Tax", "Sylvan Library"]);

    expect(storageWrites(setItemSpy)).toEqual([]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Sylvan Library", "Land Tax"]);
    expect(useDeckStore.getState().floatedCards).toEqual(["Sylvan Library", "Land Tax"]);
  });

  it("hides an added card another seat takes, while the viewed seat's picks stay the same", () => {
    showBoard([[3, "Bolt"]]);
    useDeckStore.getState().addFloat("Land Tax");
    expect(allCards()).toEqual(["Bolt", "Land Tax"]);
    const seat3Picks = useCardStore.getState().seatCardList;

    showBoard([
      [3, "Bolt"],
      [1, "Land Tax"],
    ]);

    expect(useCardStore.getState().seatCardList).toEqual(seat3Picks);
    expect(allCards()).toEqual(["Bolt"]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Land Tax"]);
  });

  it("keeps showing an added card until card data has loaded, then hides it if fully taken", () => {
    knowCards([PONDER]);
    useDeckStore.getState().addFloat("Ponder");
    expect(deck().zones.deck["nc-mv-0-1"]).toEqual(["Ponder"]);

    // A card fetch is running: copy counts may still be another draft's.
    useCardStore.setState({ isLoading: true });
    showBoard([[2, "Ponder"]]);
    expect(useCardStore.getState().takenCardNamesSet?.has("Ponder")).toBe(true);
    expect(allCards()).toEqual(["Ponder"]);

    useCardStore.setState({ isLoading: false });
    expect(allCards()).toEqual([]);
    expect(storedFloats("sheet-1", 3)).toEqual(["Ponder"]);
  });
});

// ---------------------------------------------------------------------------
// Shared view
// ---------------------------------------------------------------------------
describe("deckStore — shared view", () => {
  function snapshot(draftId: string, seat: number, cards: Record<string, string[]>): DeckState {
    const state = createEmptyDeckState(draftId, seat);
    state.zones.deck = { ...state.zones.deck, ...cards };
    return state;
  }

  it("selects the snapshot's draft and seat and shows the snapshot without added cards", () => {
    localStorage.setItem("localFloats:sheet-2:4", JSON.stringify(["Wish"]));
    useDeckStore.getState().enterSharedView(snapshot("sheet-2", 4, { "mv-2": ["Shared Card"] }));

    expect(useDraftStore.getState().activeDraft).toBe("sheet-2");
    expect(useDraftStore.getState().selectedSeat).toBe(4);
    expect(useDeckStore.getState().deckView).toBe("shared");
    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(allCards()).toEqual(["Shared Card"]);
  });

  it("does not overwrite the viewer's own deck when the snapshot is of the seat already selected", async () => {
    // Remembered as the app remembers it, so entering the view keeps seat 3 selected.
    localStorage.setItem("selectedSeats", JSON.stringify({ "sheet-1": 3 }));
    select("sheet-1", 3);
    await settle();
    showBoard([]);
    setIslands(4);
    expect(useDeckStore.getState().deckSaveStatus).toBe("saved");
    const seat3Before = stored("localDeckState:sheet-1:3");

    useDeckStore.getState().enterSharedView(snapshot("sheet-1", 3, { "mv-0-1": ["Shared Card"] }));
    expect(useDraftStore.getState().selectedSeat).toBe(3);
    expect(useDeckStore.getState().deckView).toBe("shared");
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
    expect(allCards()).toEqual(["Shared Card"]);

    setIslands(9);
    expect(deck().basicLands.Island).toBe(9);
    expect(stored("localDeckState:sheet-1:3")).toBe(seat3Before);
    expect(useDeckStore.getState().deckSaveStatus).not.toBe("saved");
  });

  it("never adds the seat's picks to a snapshot", async () => {
    select("sheet-1", 1);
    await settle();
    useDeckStore.getState().enterSharedView(snapshot("sheet-1", 1, { "mv-0-1": ["Shared Card"] }));
    showBoard([[1, "Lightning Bolt"]]);

    expect(allCards()).toEqual(["Shared Card"]);
  });

  it("ignores addFloat while viewing a shared deck, leaving stored cards alone", () => {
    localStorage.setItem("selectedSeats", JSON.stringify({ d2: 5 }));
    localStorage.setItem("localFloats:d2:5", JSON.stringify(["Wish"]));
    localStorage.setItem("localFloats:d2:2", JSON.stringify(["Lotus"]));
    useDeckStore.getState().enterSharedView(createEmptyDeckState("d2", 2));

    useDeckStore.getState().addFloat("Brainstorm");
    useDeckStore.getState().removeFloat("Lotus");

    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(storedFloats("d2", 2)).toEqual(["Lotus"]);
    expect(storedFloats("d2", 5)).toEqual(["Wish"]);
  });

  it("shows the selected seat's own deck after changing seat in a shared view", async () => {
    const own = createEmptyDeckState("sheet-1", 4);
    own.basicLands.Island = 3;
    localStorage.setItem("localDeckState:sheet-1:4", JSON.stringify(own));
    localStorage.setItem("localFloats:sheet-1:4", JSON.stringify(["Wish"]));
    useDeckStore.getState().enterSharedView(snapshot("sheet-1", 3, { "mv-2": ["Shared Card"] }));
    await settle();
    showBoard([]);

    useDraftStore.getState().setSelectedSeat(4);

    expect(useDeckStore.getState().deckView).toBe("own");
    expect(deck().seat).toBe(4);
    expect(deck().basicLands.Island).toBe(3);
    expect(useDeckStore.getState().floatedCards).toEqual(["Wish"]);
    expect(allCards()).toEqual(["Wish"]);
  });

  it("closing a shared deck shows the selected seat's own deck and lets cards be added again", async () => {
    const own = createEmptyDeckState("sheet-1", 3);
    own.basicLands.Island = 4;
    const ownJson = JSON.stringify(own);
    localStorage.setItem("localDeckState:sheet-1:3", ownJson);
    useDeckStore.getState().enterSharedView(snapshot("sheet-1", 3, { "mv-2": ["Shared Card"] }));
    await settle();
    showBoard([]);

    useDeckStore.getState().showOwnDeck("sheet-1", 3);

    expect(useDeckStore.getState().deckView).toBe("own");
    expect(deck().basicLands.Island).toBe(4);
    expect(allCards()).not.toContain("Shared Card");
    useDeckStore.getState().addFloat("Brainstorm");
    expect(storedFloats("sheet-1", 3)).toEqual(["Brainstorm"]);
    expect(allCards()).toEqual(["Brainstorm"]);
    expect(stored("localDeckState:sheet-1:3")).toBe(ownJson);
  });

  it("splits the rows of an old shared snapshot once card details are known", async () => {
    const preSplit = snapshot("sheet-1", 1, { "mv-2": ["Counterspell", "Grizzly Bears"] });
    delete preSplit.version;
    useDeckStore.getState().enterSharedView(preSplit);
    // Entering a shared view switches draft, so card data lands after the snapshot.
    expect(deck().zones.deck["mv-2"]).toEqual(["Counterspell", "Grizzly Bears"]);

    knowCards([COUNTERSPELL, BEARS]);

    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(deck().zones.deck["mv-2"]).toEqual(["Grizzly Bears"]);
    expect(localStorage.getItem("localDeckState:sheet-1:1")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Peeking at a seat
// ---------------------------------------------------------------------------
describe("deckStore — peekSeat", () => {
  it("shows a peeked seat's picks as soon as peekSeat returns, when its board and cards are loaded", async () => {
    localStorage.setItem("localFloats:sheet-1:4", JSON.stringify(["Wish"]));
    const arranged = createEmptyDeckState("sheet-1", 4);
    arranged.zones.sideboard["mv-2"] = ["Counterspell"];
    localStorage.setItem("localDeckState:sheet-1:4", JSON.stringify(arranged));
    select("sheet-1", 3);
    await settle();
    knowCards([COUNTERSPELL, BOLT]);
    showBoard([
      [3, "Bolt"],
      [4, "Counterspell"],
    ]);

    useDeckStore.getState().peekSeat("sheet-1", 4);

    const state = useDeckStore.getState();
    expect(state.deckView).toBe("peek");
    expect(state.floatedCards).toEqual([]);
    expect(state.deckState.zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(allCards()).toEqual(["Counterspell"]);
  });

  it("ignores addFloat and removeFloat while peeking, leaving that seat's stored cards alone", async () => {
    localStorage.setItem("localFloats:sheet-1:4", JSON.stringify(["Lotus"]));
    select("sheet-1", 3);
    await settle();
    showBoard([]);

    useDeckStore.getState().peekSeat("sheet-1", 4);
    useDeckStore.getState().addFloat("Brainstorm");
    useDeckStore.getState().removeFloat("Lotus");

    expect(useDeckStore.getState().floatedCards).toEqual([]);
    expect(allCards()).toEqual([]);
    expect(storedFloats("sheet-1", 4)).toEqual(["Lotus"]);
    expect(storedFloats("sheet-1", 3)).toBeNull();
  });

  it("edits while peeking change the screen only", async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([]);
    useDeckStore.getState().peekSeat("sheet-1", 3);

    setIslands(7);

    expect(deck().basicLands.Island).toBe(7);
    expect(stored("localDeckState:sheet-1:3")).toBeNull();
    expect(useDeckStore.getState().deckSaveStatus).toBe("idle");
  });

  it("showOwnDeck loads the own deck once, whether or not the selection changes", async () => {
    select("sheet-1", 3);
    await settle();
    const deckReads = (spy: MockInstance<Storage["getItem"]>) =>
      spy.mock.calls.filter(([key]) => key.startsWith("localDeckState:")).length;

    useDeckStore.getState().peekSeat("sheet-2", 5);
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");
    useDeckStore.getState().showOwnDeck("sheet-1", 3);
    expect(deckReads(getItemSpy)).toBe(1);

    useDeckStore.getState().peekSeat("sheet-1", 3);
    getItemSpy.mockClear();
    useDeckStore.getState().showOwnDeck("sheet-1", 3);
    expect(deckReads(getItemSpy)).toBe(1);
    expect(useDeckStore.getState().deckView).toBe("own");
  });

  it("restores the viewer's deck and added cards after peeking at their own seat", async () => {
    localStorage.setItem("localFloats:sheet-1:3", JSON.stringify(["Wish"]));
    const own = createEmptyDeckState("sheet-1", 3);
    own.zones.sideboard["mv-0-1"] = ["Bolt"];
    own.basicLands.Island = 4;
    const ownJson = JSON.stringify(own);
    localStorage.setItem("localDeckState:sheet-1:3", ownJson);
    select("sheet-1", 3);
    await settle();
    showBoard([[3, "Bolt"]]);

    useDeckStore.getState().peekSeat("sheet-1", 3);
    expect(allCards()).toEqual(["Bolt"]);
    expect(deck().zones.deck["mv-0-1"]).toEqual(["Bolt"]);

    useDeckStore.getState().showOwnDeck("sheet-1", 3);

    expect(useDeckStore.getState().deckView).toBe("own");
    expect(useDeckStore.getState().floatedCards).toEqual(["Wish"]);
    expect(deck().zones.sideboard["mv-0-1"]).toEqual(["Bolt"]);
    expect(deck().basicLands.Island).toBe(4);
    expect(allCards()).toEqual(["Bolt", "Wish"]);
    expect(stored("localDeckState:sheet-1:3")).toBe(ownJson);
  });

  it("leaves a shared deck behind without saving it over the viewer's deck for that seat", async () => {
    const own = createEmptyDeckState("sheet-1", 3);
    own.basicLands.Island = 4;
    localStorage.setItem("localDeckState:sheet-1:3", JSON.stringify(own));
    const shared = createEmptyDeckState("sheet-1", 3);
    shared.basicLands.Island = 9;
    useDeckStore.getState().enterSharedView(shared);
    await settle();
    showBoard([]);
    expect(deck().basicLands.Island).toBe(9);

    useDeckStore.getState().peekSeat("sheet-1", 3);
    expect(useDeckStore.getState().deckView).toBe("peek");
    expect(deck().basicLands.Island).toBe(0);

    useDeckStore.getState().showOwnDeck("sheet-1", 3);
    expect(deck().basicLands.Island).toBe(4);
    expect(storedDeck("sheet-1", 3).basicLands.Island).toBe(4);
  });

  it("an edit made before peeking at another draft is already saved", async () => {
    select("sheet-1", 3);
    await settle();
    showBoard([]);
    setIslands(6);

    useDeckStore.getState().peekSeat("sheet-2", 5);

    expect(storedDeck("sheet-1", 3).basicLands.Island).toBe(6);
    expect(useDraftStore.getState().activeDraft).toBe("sheet-2");
    expect(useDraftStore.getState().selectedSeat).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// Seat changes within a draft
// ---------------------------------------------------------------------------
describe("deckStore — seat changes", () => {
  it("keeps a stored arrangement when the seat changes within a draft", async () => {
    select("d1", 3);
    await settle();
    knowCards([BOLT, COUNTERSPELL]);
    showBoard([
      [3, "Bolt"],
      [4, "Counterspell"],
    ]);
    const moveToSideboard = (cardName: string, fromColumn: string): DeckEdit => ({
      type: "MOVE_CARD",
      cardName,
      fromZone: "deck",
      fromColumn,
      toZone: "sideboard",
      toColumn: "mv-0-1",
      toIndex: 0,
    });
    useDeckStore.getState().editDeck(moveToSideboard("Bolt", "nc-mv-0-1"));
    setIslands(3);
    useDraftStore.getState().setSelectedSeat(4);
    useDeckStore.getState().editDeck(moveToSideboard("Counterspell", "nc-mv-2"));
    setIslands(4);
    const seat3 = stored("localDeckState:d1:3");
    const seat4 = stored("localDeckState:d1:4");

    useDraftStore.getState().setSelectedSeat(3);
    expect(deck().zones.sideboard["mv-0-1"]).toEqual(["Bolt"]);
    expect(deck().basicLands.Island).toBe(3);
    useDraftStore.getState().setSelectedSeat(4);
    expect(deck().zones.sideboard["mv-0-1"]).toEqual(["Counterspell"]);
    expect(deck().basicLands.Island).toBe(4);
    useDraftStore.getState().setSelectedSeat(3);
    expect(deck().zones.sideboard["mv-0-1"]).toEqual(["Bolt"]);

    expect(stored("localDeckState:d1:3")).toBe(seat3);
    expect(stored("localDeckState:d1:4")).toBe(seat4);
    expect(storedDeck("d1", 3).zones.sideboard["mv-0-1"]).toEqual(["Bolt"]);
    expect(storedDeck("d1", 4).zones.sideboard["mv-0-1"]).toEqual(["Counterspell"]);
  });
});

// ---------------------------------------------------------------------------
// Row migration
// ---------------------------------------------------------------------------
describe("deckStore — row migration", () => {
  function preSplitWithCounterspell(): DeckState {
    const state = createEmptyDeckState("draft-1", 1) as DeckState;
    delete state.version;
    state.zones.deck["mv-2"] = ["Counterspell"];
    return state;
  }

  it("splits a pre-split deck on screen when card data arrives, and storage is untouched until the user edits", async () => {
    const json = JSON.stringify(preSplitWithCounterspell());
    localStorage.setItem("localDeckState:draft-1:1", json);
    select("draft-1", 1);
    await settle();
    showBoard([[1, "Counterspell"]]);
    expect(deck().zones.deck["mv-2"]).toEqual(["Counterspell"]);

    knowCards([COUNTERSPELL]);

    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(deck().zones.deck["mv-2"]).toEqual([]);
    expect(deck().version).toBe(1);
    expect(stored("localDeckState:draft-1:1")).toBe(json);

    setIslands(1);
    expect(storedDeck("draft-1", 1).zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(storedDeck("draft-1", 1).version).toBe(1);
  });

  it("migrates rows and adds new picks in the same sync", async () => {
    localStorage.setItem("localDeckState:draft-1:1", JSON.stringify(preSplitWithCounterspell()));
    select("draft-1", 1);
    await settle();
    knowCards([COUNTERSPELL, BEARS]);
    showBoard([
      [1, "Counterspell"],
      [1, "Grizzly Bears"],
    ]);

    expect(deck().zones.deck["nc-mv-2"]).toEqual(["Counterspell"]);
    expect(deck().zones.deck["mv-2"]).toEqual(["Grizzly Bears"]);
  });

  it("keeps the same deck object when it is already at the current version", async () => {
    const current = createEmptyDeckState("draft-1", 1);
    current.zones.deck["nc-mv-2"] = ["Counterspell"];
    localStorage.setItem("localDeckState:draft-1:1", JSON.stringify(current));
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    select("draft-1", 1);
    await settle();
    showBoard([[1, "Counterspell"]]);
    const deckRef = deck();

    knowCards([COUNTERSPELL]);

    expect(deck()).toBe(deckRef);
    expect(storageWrites(setItemSpy)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// shareDeck
// ---------------------------------------------------------------------------
describe("deckStore — shareDeck", () => {
  beforeEach(() => {
    Object.defineProperty(window, "location", {
      value: new URL("http://localhost:3000/"),
      writable: true,
      configurable: true,
    });
  });

  it("POSTs the deck on screen to /api/deck and returns the share URL", async () => {
    const fetchSpy = vi
      .mocked(globalThis.fetch)
      .mockResolvedValue(new Response(JSON.stringify({ deckId: "abc123" }), { status: 200 }));
    const deckState = createEmptyDeckState("draft-1", 2);
    useDeckStore.setState({ deckState });

    const url = await useDeckStore.getState().shareDeck();

    expect(url).toBe("http://localhost:3000/?deck=abc123");
    expect(fetchSpy).toHaveBeenCalledWith("/api/deck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(deckState),
    });
  });

  it("throws when the server returns an error", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "Rate limited" }), { status: 429 })
    );

    await expect(useDeckStore.getState().shareDeck()).rejects.toThrow("Rate limited");
  });
});
