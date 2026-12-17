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
  /** `live` and `cards` apply to every draft; `live:<draft>` overrides one. */
  let latency: Record<string, number>;
  /** Picks by draft; a draft not listed has PICKS. */
  let podPicks: Record<string, { name: string; seat: number }[]>;
  /** Copies of each card in a draft's cube; a card not listed has one. */
  let cubeCopies: Record<string, Record<string, number>>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    latency = { live: 200, cards: 600 };
    podPicks = {};
    cubeCopies = {};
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
        const draftId = url.split("/")[3];
        await delay(latency[`live:${draftId}`] ?? latency.live);
        const picks = podPicks[draftId] ?? PICKS;
        return json({
          latestPickN: picks.length,
          nextSeat: null,
          recentPicks: [],
          matchCount: 0,
          totalMatches: 0,
          picks: picks.map((p, i) => ({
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
        const draftId = new URLSearchParams(url.split("?")[1]).get("activeDraft") ?? "";
        await delay(latency.cards);
        return json({
          // Only this pod's cube has the card, as with any older draft.
          cards: draftId === "d1" ? [PONDER] : [],
          takenCards: podPicks[draftId] ?? PICKS,
          cubeCopies: cubeCopies[draftId] ?? {},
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
  const storedFloats = (draftId: string, seat: number): string[] | null =>
    JSON.parse(localStorage.getItem(`localFloats:${draftId}:${seat}`) ?? "null");
  const storedKeys = () =>
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "");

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
      const deckKeys = storedKeys().filter(
        (key) => key.startsWith("localDeckState:") || key.startsWith("localFloats:")
      );
      expect(deckKeys).toEqual([]);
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

  describe("added cards", () => {
    /** Opens draft `draftId`, with seat 3 remembered for each draft used here. */
    async function openDraft(draftId: string) {
      localStorage.setItem("activeDraft", draftId);
      localStorage.setItem("selectedSeats", JSON.stringify({ a: 3, b: 3, d1: 3 }));
      const s = await stores();
      s.draft.getState().hydrate({ completedDraftIds: ["old"] });
      return s;
    }

    it("switching drafts keeps the new draft's added cards until its own board arrives", async () => {
      podPicks = { a: [{ name: "Wish", seat: 1 }], b: [{ name: "Lotus", seat: 2 }] };
      latency = { ...latency, cards: 100 };
      localStorage.setItem("localFloats:b:3", JSON.stringify(["Wish", "Lotus"]));
      const { live, draft } = await openDraft("a");
      await vi.advanceTimersByTimeAsync(2000);

      draft.getState().setActiveDraft("b");
      expect(storedFloats("b", 3)).toEqual(["Wish", "Lotus"]);
      expect(live.getState().floatedCards).toEqual(["Wish", "Lotus"]);

      // B's own board takes Lotus; Wish was only taken in A.
      await vi.advanceTimersByTimeAsync(2000);
      expect(storedFloats("b", 3)).toEqual(["Wish"]);
      expect(live.getState().floatedCards).toEqual(["Wish"]);
    });

    it("the card data of the pod just left, arriving late, does not drop added cards", async () => {
      podPicks = { a: [{ name: "Wish", seat: 1 }], b: [{ name: "Lotus", seat: 2 }] };
      latency = { ...latency, live: 100, cards: 600, "live:b": 2000 };
      localStorage.setItem("localFloats:b:3", JSON.stringify(["Wish", "Lotus"]));
      const { live, draft } = await openDraft("a");
      await vi.advanceTimersByTimeAsync(300);

      // A's /api/cards is still in flight, and lands while B has no board.
      draft.getState().setActiveDraft("b");
      await vi.advanceTimersByTimeAsync(500);
      expect(storedFloats("b", 3)).toEqual(["Wish", "Lotus"]);
      expect(live.getState().floatedCards).toEqual(["Wish", "Lotus"]);

      await vi.advanceTimersByTimeAsync(3000);
      expect(storedFloats("b", 3)).toEqual(["Wish"]);
      expect(live.getState().floatedCards).toEqual(["Wish"]);
    });

    it("a season peek at another pod shows no added cards and drops none", async () => {
      podPicks = { b: [{ name: "Lotus", seat: 2 }], c: [{ name: "Wish", seat: 1 }] };
      localStorage.setItem("localFloats:b:3", JSON.stringify(["Wish"]));
      localStorage.setItem("localFloats:c:4", JSON.stringify(["Brainstorm"]));
      const { live } = await openDraft("b");
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual(["Wish"]);

      live.getState().peekSeat("c", 4);
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual([]);

      live.getState().leavePeek("b", 3);
      expect(storedFloats("b", 3)).toEqual(["Wish"]);
      expect(live.getState().floatedCards).toEqual(["Wish"]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(storedFloats("b", 3)).toEqual(["Wish"]);
      expect(storedFloats("c", 4)).toEqual(["Brainstorm"]);
      expect(live.getState().floatedCards).toEqual(["Wish"]);
    });

    it("a peek at another seat of the same pod shows no added cards and stores none", async () => {
      localStorage.setItem("localFloats:d1:3", JSON.stringify(["Wish"]));
      localStorage.setItem("localFloats:d1:4", JSON.stringify(["Lotus"]));
      const { live } = await openDraft("d1");
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual(["Wish"]);

      live.getState().peekSeat("d1", 4);
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual([]);
      live.getState().addFloat("Brainstorm");
      live.getState().removeFloat("Lotus");
      expect(live.getState().floatedCards).toEqual([]);
      expect(storedFloats("d1", 4)).toEqual(["Lotus"]);
      expect(storedFloats("d1", 3)).toEqual(["Wish"]);

      live.getState().leavePeek("d1", 3);
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual(["Wish"]);
    });

    it("Add and Remove in a shared view of another draft write nothing", async () => {
      localStorage.setItem("selectedSeats", JSON.stringify({ d1: 3, d2: 5 }));
      localStorage.setItem("localFloats:d2:5", JSON.stringify(["Wish"]));
      localStorage.setItem("activeDraft", "d1");
      const { live, draft } = await stores();
      draft.getState().hydrate({ completedDraftIds: ["old"] });
      await vi.advanceTimersByTimeAsync(1000);

      live.getState().enterSharedView("d2", 2, createEmptyDeckState("d2", 2));
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual([]);

      live.getState().addFloat("Lotus");
      live.getState().removeFloat("Wish");
      expect(live.getState().floatedCards).toEqual([]);
      expect(storedFloats("d2", 2)).toBeNull();
      expect(storedFloats("d2", 5)).toEqual(["Wish"]);
    });

    it("a shared link to the viewer's own draft shows no added cards and stores none", async () => {
      localStorage.setItem("localFloats:d1:3", JSON.stringify(["Wish"]));
      localStorage.setItem("localFloats:d1:4", JSON.stringify(["Lotus"]));
      const { live } = await openDraft("d1");
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual(["Wish"]);

      live.getState().enterSharedView("d1", 4, createEmptyDeckState("d1", 4));
      expect(live.getState().floatedCards).toEqual([]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(live.getState().floatedCards).toEqual([]);
      expect(storedFloats("d1", 3)).toEqual(["Wish"]);
      expect(storedFloats("d1", 4)).toEqual(["Lotus"]);
    });

    /**
     * B's cube has two copies of X and one is taken; A's cube has none, so
     * until B's card data lands X counts as a single, taken copy.
     */
    function xHalfTakenInB() {
      podPicks = { a: [{ name: "Wish", seat: 1 }], b: [{ name: "X", seat: 2 }] };
      cubeCopies = { b: { X: 2 } };
      latency = { ...latency, live: 100, cards: 600 };
      localStorage.setItem("localFloats:b:3", JSON.stringify(["X"]));
    }

    /** Advances time in small steps, checking X is kept in storage and on screen. */
    async function expectXKeptFor(
      live: { getState: () => { floatedCards: string[] } },
      ms: number
    ) {
      for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        await vi.advanceTimersByTimeAsync(10);
        expect(storedFloats("b", 3)).toEqual(["X"]);
        expect(live.getState().floatedCards).toEqual(["X"]);
      }
    }

    it("switching drafts keeps a card whose other copy is free in the new draft", async () => {
      xHalfTakenInB();
      const { live, draft } = await openDraft("a");
      await vi.advanceTimersByTimeAsync(2000);

      draft.getState().setActiveDraft("b");
      await expectXKeptFor(live, 3000);
    });

    it("page load keeps a card whose other copy is free, before the draft's card data lands", async () => {
      xHalfTakenInB();
      const { live } = await openDraft("b");
      await expectXKeptFor(live, 3000);
    });

    it("drops the card once the new draft's card data shows every copy taken", async () => {
      xHalfTakenInB();
      podPicks.b = [
        { name: "X", seat: 2 },
        { name: "X", seat: 4 },
      ];
      const { live, draft } = await openDraft("a");
      await vi.advanceTimersByTimeAsync(2000);

      draft.getState().setActiveDraft("b");
      await vi.advanceTimersByTimeAsync(3000);
      expect(storedFloats("b", 3)).toEqual([]);
      expect(live.getState().floatedCards).toEqual([]);
    });
  });
});
