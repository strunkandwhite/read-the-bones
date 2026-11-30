// @vitest-environment jsdom
/**
 * CardTable tests, in two groups:
 *
 * 1. Card-status subscriptions: a minimal probe component around
 *    useCardStatuses verifies the reactive contract without the table.
 * 2. The dev-only usual-range and gone-by-next-pick columns: the FULL CardTable rendered through a
 *    virtualizer stub (the real @tanstack/react-virtual renders zero rows in
 *    jsdom's layout-less DOM), exercising the real TanStack table — column
 *    gating, pick-1 fallback, and the tableData clone memo that busts
 *    TanStack's per-row accessor value caches.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { useCardStatuses } from "@/app/stores/selectors";
import { useCardStore, EMPTY_CARD_DATA } from "@/app/stores/cardStore";
import { useDraftStore } from "@/app/stores/draftStore";
import { useLiveStore } from "@/app/stores/liveStore";
import { createEmptyDeckState } from "@/core/deckBuilder";
import { CardTable } from "./CardTable";
import { goneByNextPick } from "@/core/pickTiming";
import { picksUntilNextTurn } from "@/core/snakeDraft";
import type { EnrichedCardStats } from "@/core/types";

const isLocalClientMock = vi.fn<() => boolean>(() => false);
vi.mock("@/core/isLocal", () => ({
  isLocalClient: () => isLocalClientMock(),
}));

vi.mock("@vercel/analytics/react", () => ({
  track: vi.fn(),
}));

// The real virtualizer renders zero rows in jsdom (no layout engine). This
// stub renders every row so the full CardTable — real TanStack table, real
// columns, real accessor caching — can be exercised.
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 48,
        end: (index + 1) * 48,
        size: 48,
      })),
    getTotalSize: () => count * 48,
    measureElement: () => {},
  }),
}));

// jsdom has no ResizeObserver; CardTable's breakpoint observer needs a stub.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// Thin component that renders status for a single card via the hook CardTable uses.
// Renders a <span title={status}> so tests can assert the status without the virtualizer.
function StatusProbe({ cardName }: { cardName: string }) {
  const statusMap = useCardStatuses([cardName]);
  const status = statusMap.get(cardName)?.status ?? "none";
  const queuePosition = statusMap.get(cardName)?.queuePosition;
  const title = status === "queued" ? `Queue position ${queuePosition}` : status;
  return <span data-testid="status" title={title} />;
}

beforeEach(() => {
  useDraftStore.setState({
    selectedDrafts: new Set(),
    activeDraft: null,
    selectedSeat: 1,
    hideTaken: false,
    completedDraftIds: [],
    hydrated: true,
    dataVersion: 0,
    liveDraftStatus: null,
    board: null,
    poolAsOfDraft: null,
    syncStatus: { lastSyncedAt: "0", syncInProgress: false, activeDrafts: [] },
  });
  useCardStore.setState({
    cardData: { ...EMPTY_CARD_DATA, cubeCopies: { "Lightning Bolt": 1 } },
    colorFilter: [],
    colorFilterMode: "inclusive",
    scryfallDataMap: new Map(),
    takenCardNamesSet: undefined,
    takenCardCounts: undefined,
    seatCardNames: undefined,
    seatCardList: undefined,
    bannedCardNamesSet: undefined,
    selectedCard: null,
    cardStatsDetail: null,
    cardStatsLoading: false,
    cardStatsMap: new Map(),
    isLoading: false,
    searchQuery: "",
    scryfallMatchNames: null,
    displayCards: [],
    searchFilteredCards: [],
    availableCount: 0,
    drafts: [],
    timingModel: null,
    timingPickOverride: null,
  });
  useLiveStore.setState({
    seatToken: "test-token",
    mySeat: 1,
    autoPick: false,
    displayName: null,
    queue: [],
    queuedCardCounts: new Map(),
    queueLoading: false,
    queueError: null,
    floatedCards: [],
    floatedCardsSet: new Set<string>(),
    pickError: null,
    isMyTurn: false,
    deckState: createEmptyDeckState("", 0),
    deckReady: false,
    deckSaveStatus: "idle",
    deckBuilderActive: false,
    viewingSharedDeck: false,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function getStatus(): string | null {
  const el = document.querySelector("[data-testid='status']");
  return el ? el.getAttribute("title") : null;
}

describe("useCardStatuses reactive subscriptions (used by CardTable)", () => {
  it("returns none when card has no status", () => {
    render(<StatusProbe cardName="Lightning Bolt" />);
    expect(getStatus()).toBe("none");
  });

  it("updates to queued when queue store changes — without a parent re-render", async () => {
    // Render the probe in isolation (no parent wrapper drives re-renders)
    render(<StatusProbe cardName="Lightning Bolt" />);
    expect(getStatus()).toBe("none");

    // Directly mutate the live store (simulates server confirming the queue).
    // The StatusProbe must re-render from its own useCardStatuses subscription.
    await act(async () => {
      useLiveStore.setState({
        queuedCardCounts: new Map([["Lightning Bolt", 1]]),
        queue: [
          {
            mode: "pause",
            cards: [{ cardId: 1, cardName: "Lightning Bolt" }],
          },
        ],
      });
    });

    expect(getStatus()).toBe("Queue position 1");
  });

  it("updates to floated when float store changes — without a parent re-render", async () => {
    render(<StatusProbe cardName="Lightning Bolt" />);
    expect(getStatus()).toBe("none");

    await act(async () => {
      useLiveStore.setState({
        floatedCards: ["Lightning Bolt"],
        floatedCardsSet: new Set(["Lightning Bolt"]),
      });
    });

    expect(getStatus()).toBe("floated");
  });

  it("updates to picked when seatCardNames changes — without a parent re-render", async () => {
    render(<StatusProbe cardName="Lightning Bolt" />);
    expect(getStatus()).toBe("none");

    await act(async () => {
      useCardStore.setState({
        seatCardNames: new Set(["Lightning Bolt"]),
      });
    });

    expect(getStatus()).toBe("picked");
  });

  it("clears queued status when card is removed from queue", async () => {
    render(<StatusProbe cardName="Lightning Bolt" />);

    await act(async () => {
      useLiveStore.setState({
        queuedCardCounts: new Map([["Lightning Bolt", 1]]),
        queue: [{ mode: "pause", cards: [{ cardId: 1, cardName: "Lightning Bolt" }] }],
      });
    });

    expect(getStatus()).toBe("Queue position 1");

    await act(async () => {
      useLiveStore.setState({
        queuedCardCounts: new Map(),
        queue: [],
      });
    });

    expect(getStatus()).toBe("none");
  });

  it("does not show queued status when user is not authed (mySeat !== selectedSeat)", async () => {
    useDraftStore.setState({ selectedSeat: 1 });
    useLiveStore.setState({ mySeat: 2 });

    render(<StatusProbe cardName="Lightning Bolt" />);

    await act(async () => {
      useLiveStore.setState({
        queuedCardCounts: new Map([["Lightning Bolt", 1]]),
        queue: [{ mode: "pause", cards: [{ cardId: 1, cardName: "Lightning Bolt" }] }],
      });
    });

    // mySeat(2) !== selectedSeat(1) → not authed → no queued status
    expect(getStatus()).not.toBe("Queue position 1");
  });
});

// ---------------------------------------------------------------------------
// Usual range and gone-by-next-pick columns (dev-only) — rendered through the
// real table via the virtualizer stub above.
// ---------------------------------------------------------------------------

const OVERDUE_HAZARD = 0.03;
const SIGMA = 0.5;

function tableCardFixture(
  name: string,
  geomean: number,
  extra: Partial<EnrichedCardStats> = {}
): EnrichedCardStats {
  return {
    cardName: name,
    colors: ["R"],
    weightedGeomean: geomean,
    timesAvailable: 2,
    pickSpread: SIGMA,
    ...extra,
  } as unknown as EnrichedCardStats;
}

function expectedGoneLabel(
  pick: number,
  picksUntilNextTurn: number | null,
  geomean: number
): string {
  const gone = goneByNextPick({
    pick,
    picksUntilNextTurn,
    geomean,
    sigma: SIGMA,
    overdueHazard: OVERDUE_HAZARD,
  });
  if (gone === null) return "—";
  const percent = `${Math.round(gone.probability * 100)}%`;
  return gone.overdue ? `${percent} (overdue)` : percent;
}

function rowText(cardName: string): string {
  const row = [...document.querySelectorAll("tbody tr")].find((tr) =>
    tr.textContent?.includes(cardName)
  );
  return row?.textContent ?? "";
}

function draftBoard(overrides: Record<string, unknown> = {}) {
  return {
    picks: [],
    numSeats: 10,
    picksPerPlayer: 45,
    doublePickAfterRound: 25,
    phase: "drafting",
    seatNames: {},
    bannedCards: [],
    isSheetDraft: false,
    redactedSeats: [],
    ...overrides,
  } as unknown as NonNullable<ReturnType<typeof useDraftStore.getState>["board"]>;
}

function liveStatus(latestPickN: number) {
  return {
    latestPickN,
    nextSeat: null,
    recentPicks: [],
    matchCount: 0,
    totalMatches: 0,
  };
}

describe("CardTable usual range and gone columns (dev-only)", () => {
  const cards = [
    tableCardFixture("Early Bird", 5, { pickRange: { low: 3.2, high: 9.4 } }),
    tableCardFixture("Late Bloomer", 300, { pickRange: { low: 150, high: 480 } }),
  ];

  beforeEach(() => {
    isLocalClientMock.mockReturnValue(true);
    useCardStore.setState({
      timingModel: { overdueHazard: OVERDUE_HAZARD, maxTotalPicks: 450 },
      timingPickOverride: null,
    });
  });

  it("renders the range and gone columns at pick 1 when no draft is active", () => {
    render(<CardTable cards={cards} />);

    expect(screen.getByText("Usual range")).toBeTruthy();
    expect(screen.getByText(/Gone by next pick \(1\)/)).toBeTruthy();
    // No draft: 10 seats, a window of two snake turns, 450 picks.
    expect(rowText("Early Bird")).toContain("3–9");
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(1, 20, 5));
    // The range is clipped to the draft's size.
    expect(rowText("Late Bloomer")).toContain("150–450");
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(1, 20, 300));
  });

  it("clips ranges to the longest measured draft when no draft is active", () => {
    useCardStore.setState({ timingModel: { overdueHazard: OVERDUE_HAZARD, maxTotalPicks: 540 } });
    render(<CardTable cards={cards} />);

    expect(rowText("Late Bloomer")).toContain("150–480");
  });

  it("measures from the selected seat's next pick when another seat is on the clock", () => {
    useDraftStore.setState({
      selectedSeat: 6,
      board: draftBoard({ numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: 25 }),
      liveDraftStatus: liveStatus(4),
    });

    render(<CardTable cards={cards} />);

    // Seat 5 is on the clock at pick 5; seat 6 picks at 6 and again at 15.
    expect(screen.getByText(/Gone by next pick \(6\)/)).toBeTruthy();
    expect(document.querySelector("thead")!.textContent).toContain(
      "between your pick 6 and your following turn"
    );
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(6, 9, 300));
    expect(expectedGoneLabel(6, 9, 5)).not.toMatch(/^0%/);
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(6, 9, 5));
  });

  it("measures back-to-back picks from the second of the pair", () => {
    useDraftStore.setState({
      selectedSeat: 10,
      board: draftBoard({ numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: 25 }),
      liveDraftStatus: liveStatus(9),
    });

    render(<CardTable cards={cards} />);

    // Seat 10 picks 10 and 11 at the snake turn, then next at 30.
    expect(screen.getByText(/Gone by next pick \(11\)/)).toBeTruthy();
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(11, 19, 300));
    expect(expectedGoneLabel(11, 19, 5)).not.toMatch(/^0%/);
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(11, 19, 5));
  });

  it("applies the seat's timing pick after the pick override", () => {
    useDraftStore.setState({
      selectedSeat: 6,
      board: draftBoard({ numSeats: 10, picksPerPlayer: 45, doublePickAfterRound: 25 }),
      liveDraftStatus: liveStatus(0),
    });
    useCardStore.setState({ timingPickOverride: 5 });

    render(<CardTable cards={cards} />);

    expect(screen.getByText(/Gone by next pick \(6\)/)).toBeTruthy();
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(6, 9, 300));
  });

  it("hides both timing columns off localhost", () => {
    isLocalClientMock.mockReturnValue(false);
    render(<CardTable cards={cards} />);

    expect(screen.queryByText("Usual range")).toBeNull();
    expect(screen.queryByText(/Gone by next pick/)).toBeNull();
  });

  it("shows no Worth, PVI or Desire column, even on localhost", () => {
    render(<CardTable cards={cards} />);

    expect(screen.queryByText("Worth")).toBeNull();
    expect(screen.queryByText("PVI")).toBeNull();
    expect(screen.queryByText(/Desire/)).toBeNull();
  });

  it("shows a dash in the gone column until the timing model arrives", () => {
    useCardStore.setState({ timingModel: null });
    render(<CardTable cards={cards} />);

    expect(rowText("Early Bird")).toContain("3–9");
    expect(rowText("Early Bird")).not.toMatch(/\d+%/);
  });

  it("keeps the two columns independent", () => {
    render(
      <CardTable
        cards={[
          tableCardFixture("No Range", 5),
          tableCardFixture("No Spread", 5, {
            pickRange: { low: 3, high: 9 },
            pickSpread: undefined,
          }),
        ]}
      />
    );

    expect(rowText("No Range")).not.toContain("–");
    expect(rowText("No Range")).toContain(expectedGoneLabel(1, 20, 5));
    expect(rowText("No Spread")).toContain("3–9");
    expect(rowText("No Spread")).not.toMatch(/\d+%/);
  });

  it("recomputes the gone column when the pick override changes (row cache-bust regression)", async () => {
    // TanStack caches each row's accessor values keyed by data identity only,
    // so without the tableData clone the header would update while the cells
    // served stale pre-override values.
    render(<CardTable cards={cards} />);
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(1, 20, 300));

    await act(async () => {
      useCardStore.setState({ timingPickOverride: 250 });
    });

    expect(screen.getByText(/Gone by next pick \(250\)/)).toBeTruthy();
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(250, 20, 300));
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(250, 20, 5));
    expect(rowText("Early Bird")).toContain("(overdue)");

    await act(async () => {
      useCardStore.setState({ timingPickOverride: null });
    });

    expect(screen.getByText(/Gone by next pick \(1\)/)).toBeTruthy();
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(1, 20, 300));
  });

  it("uses an 8-seat draft's own window and total", () => {
    useDraftStore.setState({
      selectedSeat: 1,
      board: draftBoard({ numSeats: 8, picksPerPlayer: 30, doublePickAfterRound: null }),
      liveDraftStatus: liveStatus(0),
    });

    render(<CardTable cards={cards} />);

    const eightSeatWindow = picksUntilNextTurn(1, 1, {
      numSeats: 8,
      picksPerPlayer: 30,
      doublePickAfterRound: null,
    });
    const tenSeatWindow = picksUntilNextTurn(1, 1, {
      numSeats: 10,
      picksPerPlayer: 45,
      doublePickAfterRound: 25,
    });
    expect(eightSeatWindow).not.toBe(tenSeatWindow);
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(1, eightSeatWindow, 5));
    // 8 × 30 = 240 picks: the range clips to the draft, not to 450.
    expect(rowText("Late Bloomer")).toContain("150–240");
  });

  it("shows a dash for the gone column when the selected seat has no further pick", () => {
    useDraftStore.setState({
      selectedSeat: 1,
      board: draftBoard({ numSeats: 2, picksPerPlayer: 2, doublePickAfterRound: null }),
      liveDraftStatus: liveStatus(3),
    });

    render(<CardTable cards={[tableCardFixture("Early Bird", 5)]} />);

    // Pick 4 is seat 1's last pick; picksUntilNextTurn(4, 1) is null.
    expect(rowText("Early Bird")).not.toMatch(/\d+%/);
  });

  it("falls back to the default draft for an unconfigured draft with 0 seats", () => {
    useDraftStore.setState({
      selectedSeat: null,
      board: draftBoard({ numSeats: 0, picksPerPlayer: null, doublePickAfterRound: null }),
      liveDraftStatus: liveStatus(10),
    });

    render(<CardTable cards={cards} />);

    expect(rowText("Late Bloomer")).toContain("150–450");
    expect(rowText("Early Bird")).toContain(expectedGoneLabel(11, 20, 5));
    expect(rowText("Early Bird")).not.toMatch(/-\d+%/);
    expect(rowText("Early Bird")).not.toContain("0–0");
  });

  it("shows a dash once any copy of the card has been taken", () => {
    useCardStore.setState({ takenCardCounts: new Map([["Early Bird", 1]]) });

    render(<CardTable cards={cards} />);

    expect(rowText("Early Bird")).not.toMatch(/\d+%/);
    expect(rowText("Late Bloomer")).toContain(expectedGoneLabel(1, 20, 300));
  });

  it("evaluates at latestPickN + 1, not board.picks.length + 1, when redacted picks leave gaps", () => {
    // 16 stored pick rows, but MAX(pick_n) is 20: 4 picks by opted-out seats
    // were never stored. The header must read pick 21.
    useDraftStore.setState({
      board: draftBoard({
        picks: Array.from({ length: 16 }, (_, i) => ({
          pickN: i + 1,
          seat: 1,
          cardName: `Card ${i + 1}`,
          oracleId: `oracle-${i + 1}`,
          colorIdentity: [],
          manaCost: "",
        })),
      }),
      liveDraftStatus: liveStatus(20),
    });

    render(<CardTable cards={cards} />);

    expect(screen.getByText(/Gone by next pick \(21\)/)).toBeTruthy();
    expect(screen.queryByText(/Gone by next pick \(17\)/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Cost column — prepared cards show the front face only.
// ---------------------------------------------------------------------------

function multiFaceCardFixture(
  name: string,
  manaCost: string,
  oracleText: string
): EnrichedCardStats {
  return {
    cardName: name,
    colors: ["B"],
    weightedGeomean: 100,
    timesAvailable: 2,
    scryfall: {
      manaCost,
      oracleText,
      manaValue: 2,
      typeLine: "Creature",
      colorIdentity: ["B"],
    },
  } as unknown as EnrichedCardStats;
}

// ColorPills and the card-name cell also render <img> elements, so the symbols
// are read from the Cost cell specifically — which doubles as a check that the
// Cost column is visible at the rendered breakpoint.
function costSymbols(cardName: string): string[] {
  const headers = [...document.querySelectorAll("thead th")];
  const costIndex = headers.findIndex((th) => th.textContent?.includes("Cost"));
  expect(costIndex).toBeGreaterThanOrEqual(0);

  const row = [...document.querySelectorAll("tbody tr")].find((tr) =>
    tr.textContent?.includes(cardName)
  );
  const cell = row?.querySelectorAll("td")[costIndex];
  return [...(cell?.querySelectorAll("img") ?? [])].map((img) => img.getAttribute("alt") ?? "");
}

describe("CardTable cost column", () => {
  beforeEach(() => {
    isLocalClientMock.mockReturnValue(false);
  });

  const cards = [
    multiFaceCardFixture(
      "Scheming Silvertongue",
      "{1}{B} // {B}{B}",
      "When this creature enters, it becomes prepared. (While it's prepared, you may cast a copy of the other half.)"
    ),
    multiFaceCardFixture(
      "Bonecrusher Giant",
      "{2}{R} // {1}{R}",
      "Whenever this creature becomes the target of a spell, Bonecrusher Giant deals 2 damage to that spell's controller."
    ),
  ];

  it("shows only the front face of a prepared card's cost", () => {
    render(<CardTable cards={cards} />);

    expect(costSymbols("Scheming Silvertongue")).toEqual(["{1}", "{B}"]);
  });

  it("keeps both halves of an Adventure's cost", () => {
    render(<CardTable cards={cards} />);

    expect(costSymbols("Bonecrusher Giant")).toEqual(["{2}", "{R}", "{1}", "{R}"]);
  });
});
