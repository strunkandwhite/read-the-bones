// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createEmptyDeckState } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));
vi.mock("@/core/isLocal", () => ({ isLocalClient: () => false }));

const PICKS = [
  { name: "Counterspell", seat: 3 },
  { name: "Bolt", seat: 3 },
  { name: "Ponder", seat: 4 },
];
/** Priced away from the 0-1 column, where a card with unknown details is put. */
const PONDER = {
  cardName: "Ponder",
  scryfall: {
    name: "Ponder",
    imageUri: "",
    manaCost: "{4}{U}",
    manaValue: 5,
    typeLine: "Sorcery",
    colors: ["U"],
    colorIdentity: ["U"],
    oracleText: "",
  },
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function savedDeck(draftId: string): DeckState {
  const deck = createEmptyDeckState(draftId, 3);
  deck.zones.sideboard["mv-2"] = ["Counterspell"];
  deck.zones.deck["mv-0-1"] = ["Bolt"];
  deck.basicLands.Island = 8;
  return deck;
}
const names = (deck: DeckState, zone: "deck" | "sideboard") =>
  Object.values(deck.zones[zone]).flat().sort();

describe("deck load ordering", () => {
  let latency: Record<string, number>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    latency = { live: 200, cards: 600 };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/drafts/other/live")) {
        await delay(latency.other ?? 100);
        return json({
          latestPickN: 9,
          nextSeat: null,
          recentPicks: [],
          matchCount: 0,
          totalMatches: 0,
          picks: [
            {
              pickN: 1,
              seat: 3,
              cardName: "Other Pod Card",
              oracleId: "x",
              colorIdentity: [],
              manaCost: "",
            },
          ],
          numSeats: 4,
          picksPerPlayer: 2,
          phase: "playing",
          seatNames: {},
          bannedCards: [],
          redactedSeats: [],
        });
      }
      if (url.includes("/live")) {
        await delay(latency.live);
        return json({
          latestPickN: 3,
          nextSeat: null,
          recentPicks: [],
          matchCount: 0,
          totalMatches: 0,
          picks: PICKS.map((p, i) => ({
            pickN: i + 1,
            seat: p.seat,
            cardName: p.name,
            oracleId: p.name,
            colorIdentity: [],
            manaCost: "",
          })),
          numSeats: 4,
          picksPerPlayer: 2,
          phase: "playing",
          seatNames: {},
          bannedCards: [],
          redactedSeats: [],
        });
      }
      if (url.startsWith("/api/cards?")) {
        await delay(latency.cards);
        return json({
          // Only this pod's cube has the card, as with any older draft.
          cards: url.includes("activeDraft=d1") ? [PONDER] : [],
          takenCards: PICKS,
          cubeCopies: {},
          draftIds: [],
          draftMetadata: {},
          completedDraftIds: [],
          ingestionHash: "h",
          draftCount: 1,
        });
      }
      return new Response("{}", { status: 404 });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const stored = (seat = 3) =>
    JSON.parse(localStorage.getItem(`localDeckState:d1:${seat}`)!) as DeckState;

  async function stores() {
    const { useLiveStore } = await import("./liveStore");
    const { useDraftStore } = await import("./draftStore");
    return { live: useLiveStore, draft: useDraftStore };
  }
  /** Page load with the deck builder remembered as open. */
  async function loadPage(seat: number) {
    localStorage.setItem("activeDraft", "d1");
    localStorage.setItem("selectedSeats", JSON.stringify({ d1: seat }));
    const s = await stores();
    s.draft.getState().hydrate({ completedDraftIds: ["old"] });
    s.live.getState().setDeckBuilderActive(true);
    return s;
  }

  it("keeps and saves the arrangement in the browser", async () => {
    localStorage.setItem("localDeckState:d1:3", JSON.stringify(savedDeck("d1")));
    const { live } = await loadPage(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(names(live.getState().deckState, "sideboard")).toEqual(["Counterspell"]);

    setIslands(live, 5);
    await vi.advanceTimersByTimeAsync(2000);
    expect(stored().basicLands.Island).toBe(5);
    expect(names(stored(), "sideboard")).toEqual(["Counterspell"]);
  });

  it.each([{ live: 200 }, { live: 950 }])(
    "reload keeps the stored arrangement (%o)",
    async (timing) => {
      latency = { ...latency, ...timing };
      localStorage.setItem("localDeckState:d1:3", JSON.stringify(savedDeck("d1")));
      await loadPage(3);
      await vi.advanceTimersByTimeAsync(5000);
      expect(names(stored(), "sideboard")).toEqual(["Counterspell"]);
    }
  );

  it.each([{ live: 200 }, { live: 950 }, { live: 3000 }])(
    "season click on seat 4 of a pod, coming from no draft, saves nothing (%o)",
    async (timing) => {
      latency = { ...latency, ...timing };
      const { live, draft } = await stores();
      draft.getState().hydrate({ completedDraftIds: ["old"] });
      live.getState().peekSeat("d1", 4);
      live.getState().setDeckBuilderActive(true);
      await vi.advanceTimersByTimeAsync(6000);
      const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
      expect(keys.filter((key) => key?.startsWith("localDeckState:"))).toEqual([]);
      expect(live.getState().deckState.seat).toBe(4);
    }
  );

  function setIslands(live: { getState: () => { dispatchDeck: (a: never) => void } }, n: number) {
    live.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: n, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    } as never);
  }
  it("a quick look at seat 4 and back shows the edit just made", async () => {
    latency = { ...latency, cards: 10 };
    const { live, draft } = await loadPage(3);
    await vi.advanceTimersByTimeAsync(3000);
    setIslands(live, 6);
    draft.getState().setSelectedSeat(4);
    await vi.advanceTimersByTimeAsync(150);
    draft.getState().setSelectedSeat(3);
    await vi.advanceTimersByTimeAsync(3000);
    expect(live.getState().deckState.basicLands.Island).toBe(6);
    expect(stored().basicLands.Island).toBe(6);
  });

  const shown = (live: { getState: () => { deckState: DeckState } }) =>
    names(live.getState().deckState, "deck");

  it("season click shows the seat's picks when cards beat /live", async () => {
    latency = { ...latency, cards: 80, live: 300 };
    const { live, draft } = await stores();
    draft.getState().hydrate({ completedDraftIds: ["old"] });
    await vi.advanceTimersByTimeAsync(1000);
    live.getState().peekSeat("d1", 4);
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(shown(live)).toEqual(["Ponder"]);
  });

  it.each([
    { cards: 80, live: 300 },
    { cards: 600, live: 100 },
  ])(
    "coming from another pod, never shows a card the clicked player lacks (%o)",
    async (timing) => {
      latency = { ...latency, ...timing };
      localStorage.setItem("activeDraft", "other");
      localStorage.setItem("selectedSeats", JSON.stringify({ other: 3 }));
      const { live, draft } = await stores();
      draft.getState().hydrate({ completedDraftIds: ["old"] });
      await vi.advanceTimersByTimeAsync(2000);

      const everShown = new Set<string>();
      let emptiedAfterShowing = false;
      live.subscribe((state) => {
        const cards = names(state.deckState, "deck");
        if (everShown.size > 0 && cards.length === 0) emptiedAfterShowing = true;
        cards.forEach((card) => everShown.add(card));
      });
      live.getState().peekSeat("d1", 4);
      everShown.clear();
      live.getState().setDeckBuilderActive(true);
      const { getIsDeckLoading } = await import("./selectors");
      let wasLoadedButEmpty = false;
      for (let elapsed = 0; elapsed < 4000; elapsed += 5) {
        await vi.advanceTimersByTimeAsync(5);
        const isEmpty = names(live.getState().deckState, "deck").length === 0;
        if (!getIsDeckLoading() && isEmpty) wasLoadedButEmpty = true;
      }

      expect([...everShown]).toEqual(["Ponder"]);
      expect(wasLoadedButEmpty).toBe(false);
      expect(live.getState().deckState.zones.deck["nc-mv-5"]).toEqual(["Ponder"]);
      expect(emptiedAfterShowing).toBe(false);
    }
  );

  it("shared link, then season click on the same seat's name", async () => {
    latency = { ...latency, cards: 10 };
    const arrangement = JSON.stringify(savedDeck("d1"));
    localStorage.setItem("localDeckState:d1:3", arrangement);
    const { live, draft } = await stores();
    draft.getState().hydrate({ completedDraftIds: ["old"] });
    live.getState().enterSharedView("d1", 3, createEmptyDeckState("d1", 3));
    await vi.advanceTimersByTimeAsync(3000);
    live.getState().peekSeat("d1", 3);
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(live.getState().deckReady).toBe(true);
    expect(shown(live)).toEqual(["Bolt", "Counterspell"]);

    live.getState().leavePeek("d1", 3);
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(4000);
    expect(shown(live)).toEqual(["Bolt"]);
    expect(names(live.getState().deckState, "sideboard")).toEqual(["Counterspell"]);
    expect(localStorage.getItem("localDeckState:d1:3")).toBe(arrangement);
  });

  it("a peek shows the picks as drafted and leaves the saved arrangement alone", async () => {
    const arrangement = JSON.stringify(savedDeck("d1"));
    localStorage.setItem("localDeckState:d1:3", arrangement);
    const { live } = await loadPage(3);
    await vi.advanceTimersByTimeAsync(3000);
    live.getState().setDeckBuilderActive(false);

    live.getState().peekSeat("d1", 3);
    live.getState().setDeckBuilderActive(true);
    expect(shown(live)).toEqual(["Bolt", "Counterspell"]);
    setIslands(live, 7);
    await vi.advanceTimersByTimeAsync(3000);
    live.getState().setDeckBuilderActive(false);

    live.getState().leavePeek("d1", 3);
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(names(live.getState().deckState, "sideboard")).toEqual(["Counterspell"]);
    expect(live.getState().deckState.basicLands.Island).toBe(8);
    expect(localStorage.getItem("localDeckState:d1:3")).toBe(arrangement);
  });

  it("a slow /live for the pod just left does not replace the open pod's deck", async () => {
    latency = { ...latency, cards: 150, live: 100 };
    const deck = createEmptyDeckState("d1", 3);
    deck.zones.sideboard["mv-2"] = ["Counterspell"];
    deck.zones.deck["mv-0-1"] = ["Bolt"];
    localStorage.setItem("localDeckState:d1:3", JSON.stringify(deck));
    localStorage.setItem("activeDraft", "other");
    localStorage.setItem("selectedSeats", JSON.stringify({ other: 1 }));
    const { live, draft } = await stores();
    draft.getState().hydrate({ completedDraftIds: ["old"] });
    await vi.advanceTimersByTimeAsync(2000);
    latency.other = 800;
    draft.getState().setViewTarget(null, null);
    live.getState().leavePeek("other", 1); // builder closed: back on the viewer's pod
    await vi.advanceTimersByTimeAsync(300);
    live.getState().peekSeat("d1", 3); // next player clicked
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect([names(stored(), "deck"), names(stored(), "sideboard")]).toEqual([
      ["Bolt"],
      ["Counterspell"],
    ]);
  });
});
