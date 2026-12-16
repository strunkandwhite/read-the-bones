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
  let server: DeckState;
  let puts: DeckState[];
  let sheet: boolean;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    latency = { deck: 100, put: 100, me: 150, live: 200, cards: 600 };
    server = savedDeck("d1");
    puts = [];
    sheet = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/deck-state") && init?.method === "PUT") {
        const body = JSON.parse(init.body as string) as DeckState;
        puts.push(body);
        await delay(latency.put);
        server = body;
        return json({ ok: true });
      }
      if (url.endsWith("/deck-state")) {
        const atRequest = server;
        await delay(latency.deck);
        return json(atRequest);
      }
      if (url.endsWith("/me")) {
        await delay(latency.me);
        return json({ seat: 3, autoPick: false, displayName: null });
      }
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
          isSheetDraft: true,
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
          isSheetDraft: sheet,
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

  it("sheet draft: reload keeps the stored arrangement", async () => {
    sheet = true;
    localStorage.setItem("localDeckState:d1:3", JSON.stringify(savedDeck("d1")));
    await loadPage(3);
    await vi.advanceTimersByTimeAsync(5000);
    const stored = JSON.parse(localStorage.getItem("localDeckState:d1:3")!) as DeckState;
    expect(names(stored, "sideboard")).toEqual(["Counterspell"]);
  });

  it("live draft: reload keeps the server arrangement", async () => {
    localStorage.setItem("seatToken:d1", "tok");
    await loadPage(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(names(server, "sideboard")).toEqual(["Counterspell"]);
  });

  it("live draft: reload, /me and /live after the cards", async () => {
    latency = { ...latency, me: 900, live: 950 };
    localStorage.setItem("seatToken:d1", "tok");
    await loadPage(3);
    await vi.advanceTimersByTimeAsync(5000);
    expect(names(server, "sideboard")).toEqual(["Counterspell"]);
  });

  it.each([
    { me: 150, live: 200 },
    { me: 900, live: 950 },
    { me: 3000, live: 3000 },
  ])("season click on seat 4 of my own pod, coming from another draft (%o)", async (timing) => {
    latency = { ...latency, ...timing };
    localStorage.setItem("seatToken:d1", "tok");
    const { live, draft } = await stores();
    draft.getState().hydrate({ completedDraftIds: ["old"] });
    live.getState().peekSeat("d1", 4);
    live.getState().setDeckBuilderActive(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(puts.map((p) => [p.seat, names(p, "deck")])).toEqual([]);
    expect(live.getState().deckState.seat).toBe(4);
  });

  function setIslands(live: { getState: () => { dispatchDeck: (a: never) => void } }, n: number) {
    live.getState().dispatchDeck({
      type: "SET_BASICS",
      basics: { Plains: 0, Island: n, Swamp: 0, Mountain: 0, Forest: 0 },
      scryfallData: new Map(),
    } as never);
  }
  async function settledOnOwnSeat() {
    latency = { ...latency, cards: 10 };
    localStorage.setItem("seatToken:d1", "tok");
    const s = await loadPage(3);
    await vi.advanceTimersByTimeAsync(3000);
    puts.length = 0;
    return s;
  }

  it("an edit made during an in-flight save survives switching seat", async () => {
    const { live, draft } = await settledOnOwnSeat();
    latency.put = 300;
    setIslands(live, 5);
    await vi.advanceTimersByTimeAsync(1100);
    setIslands(live, 6);
    draft.getState().setSelectedSeat(4);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.basicLands.Island).toBe(6);
  });

  it("an edit made during an in-flight save is saved with no switch", async () => {
    const { live } = await settledOnOwnSeat();
    latency.put = 300;
    setIslands(live, 5);
    await vi.advanceTimersByTimeAsync(1100);
    setIslands(live, 6);
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.basicLands.Island).toBe(6);
  });

  it("a quick look at seat 4 and back shows the edit just made", async () => {
    const { live, draft } = await settledOnOwnSeat();
    latency.put = 300;
    setIslands(live, 6);
    draft.getState().setSelectedSeat(4);
    await vi.advanceTimersByTimeAsync(150);
    draft.getState().setSelectedSeat(3);
    await vi.advanceTimersByTimeAsync(3000);
    expect(live.getState().deckState.basicLands.Island).toBe(6);
  });

  const shown = (live: { getState: () => { deckState: DeckState } }) =>
    names(live.getState().deckState, "deck");

  it.each([true, false])(
    "season click shows the seat's picks when cards beat /live (sheet=%s)",
    async (isSheet) => {
      sheet = isSheet;
      latency = { ...latency, cards: 80, live: 300 };
      const { live, draft } = await stores();
      draft.getState().hydrate({ completedDraftIds: ["old"] });
      await vi.advanceTimersByTimeAsync(1000);
      live.getState().peekSeat("d1", 4);
      live.getState().setDeckBuilderActive(true);
      await vi.advanceTimersByTimeAsync(4000);
      expect(shown(live)).toEqual(["Ponder"]);
    }
  );

  it.each([
    { sheet: true, cards: 80, live: 300 },
    { sheet: true, cards: 600, live: 100 },
    { sheet: false, cards: 80, live: 300 },
    { sheet: false, cards: 600, live: 100 },
  ])(
    "coming from another pod, never shows a card the clicked player lacks (%o)",
    async ({ sheet: isSheet, ...timing }) => {
      sheet = isSheet;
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

  it("a deck that fails to load is retried, not replaced with an empty one", async () => {
    localStorage.setItem("seatToken:d1", "tok");
    const respond = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let failures = 1;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith("/deck-state") && !init?.method && failures-- > 0) {
        return new Response("{}", { status: 500 });
      }
      return respond(input, init);
    });
    const { live } = await loadPage(3);
    await vi.advanceTimersByTimeAsync(10000);
    expect(names(live.getState().deckState, "sideboard")).toEqual(["Counterspell"]);
    expect(names(server, "sideboard")).toEqual(["Counterspell"]);
  });

  it("a slow /me for the pod just left does not give the viewer a seat in the open pod", async () => {
    latency = { ...latency, me: 800 };
    localStorage.setItem("seatToken:d1", "tok");
    const { live, draft } = await loadPage(3);
    draft.getState().setViewTarget("other", 3);
    await vi.advanceTimersByTimeAsync(3000);
    expect(live.getState().mySeat).toBeNull();
  });

  it("own live seat: shared link, then season click on my own name", async () => {
    latency = { ...latency, cards: 10 };
    localStorage.setItem("seatToken:d1", "tok");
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
    expect(puts).toEqual([]);
  });

  it.each([true, false])(
    "a peek shows the picks as drafted and leaves the saved arrangement alone (sheet=%s)",
    async (isSheet) => {
      sheet = isSheet;
      const arrangement = JSON.stringify(savedDeck("d1"));
      if (isSheet) localStorage.setItem("localDeckState:d1:3", arrangement);
      else localStorage.setItem("seatToken:d1", "tok");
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
      expect(puts).toEqual([]);
    }
  );

  it("a slow /live for the pod just left does not replace the open pod's deck", async () => {
    sheet = true;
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
    const stored = JSON.parse(localStorage.getItem("localDeckState:d1:3")!) as DeckState;
    expect([names(stored, "deck"), names(stored, "sideboard")]).toEqual([
      ["Bolt"],
      ["Counterspell"],
    ]);
  });
});
