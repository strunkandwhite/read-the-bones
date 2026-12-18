// @vitest-environment jsdom
/**
 * The next pick comes from latestPickN (MAX(pick_n), from draftStatus), not
 * board.picks.length: opted-out seats' picks are never stored, so pick_n has
 * gaps and the row count would put the wrong seat on the clock.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, cleanup } from "@testing-library/react";
import { DraftBoardModal } from "./DraftBoardModal";
import { useDraftStore } from "@/app/stores/draftStore";
import type { BoardData, DraftStatus } from "@/app/stores/draftStore";

// The matrix is irrelevant to the next-pick derivation under test; its mock
// surfaces the prop we care about.
vi.mock("./DraftBoardMatrix", () => ({
  DraftBoardMatrix: ({ nextPickN }: { nextPickN: number | null }) => (
    <div data-testid="next-pick-n">{String(nextPickN)}</div>
  ),
}));

const { fetchStandings: realFetchStandings } = useDraftStore.getState();

afterEach(() => {
  cleanup();
  useDraftStore.getState().stopPolling();
  useDraftStore.setState({
    activeDraft: null,
    board: null,
    draftStatus: null,
    fetchStandings: realFetchStandings,
  });
  vi.restoreAllMocks();
});

function makePicks(count: number): BoardData["picks"] {
  return Array.from({ length: count }, (_, i) => ({
    pickN: i + 1,
    seat: 1,
    cardName: `Card ${i + 1}`,
    oracleId: `oracle-${i + 1}`,
    colorIdentity: [],
    manaCost: "",
  }));
}

function makeBoard(overrides: Partial<BoardData> = {}): BoardData {
  return {
    picks: makePicks(16),
    numSeats: 10,
    picksPerPlayer: 45,
    doublePickAfterRound: 25,
    phase: "drafting",
    seatNames: {},
    bannedCards: [],
    redactedSeats: [],
    ...overrides,
  };
}

function makeStatus(overrides: Partial<DraftStatus> = {}): DraftStatus {
  return {
    latestPickN: 16,
    nextSeat: null,
    matchCount: 0,
    ...overrides,
  };
}

describe("DraftBoardModal next-pick derivation", () => {
  it("derives the next pick from latestPickN, not board.picks.length, when redacted picks leave gaps", () => {
    // 16 stored pick rows, but MAX(pick_n) is 20 — 4 picks were made by
    // opted-out seats and were never stored. numSeats=10, picksPerPlayer=45,
    // doublePickAfterRound=25 puts pick 21 in the single-pick region:
    // round 3 (odd/forward), posInRound 0 -> seat 1, pickNumber 21.
    // A `.picks.length`-based implementation would instead compute pick 17
    // (round 2, even/backward, posInRound 6 -> seat 4).
    useDraftStore.setState({
      board: makeBoard({ picks: makePicks(16) }),
      draftStatus: makeStatus({ latestPickN: 20 }),
    });

    render(<DraftBoardModal draftId="d1" onOpenSeason={() => {}} onClose={() => {}} />);

    expect(screen.getByTestId("next-pick-n").textContent).toBe("21");
  });

  it("matches board.picks.length when there are no opted-out seats (sanity check)", () => {
    useDraftStore.setState({
      board: makeBoard({ picks: makePicks(16) }),
      draftStatus: makeStatus({ latestPickN: 16 }),
    });

    render(<DraftBoardModal draftId="d1" onOpenSeason={() => {}} onClose={() => {}} />);

    // 16 picks made, single-pick region: round 2 (even/backward), pick 17
    // is posInRound 6 -> seat 10-6=4.
    expect(screen.getByTestId("next-pick-n").textContent).toBe("17");
  });
});

describe("DraftBoardModal standings", () => {
  it("fetches standings again after switching drafts, though the match count is the same", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}));
    const fetchStandings = vi.fn(async () => {});
    useDraftStore.setState({ activeDraft: "d1" });
    useDraftStore.setState({
      board: makeBoard({ phase: "playing" }),
      draftStatus: makeStatus({ matchCount: 3 }),
      fetchStandings,
    });

    render(<DraftBoardModal draftId="d1" onOpenSeason={() => {}} onClose={() => {}} />);
    expect(fetchStandings).toHaveBeenCalledTimes(1);

    // Switching clears the board, which unmounts the standings until the new
    // draft's board arrives.
    act(() => useDraftStore.setState({ activeDraft: "d2" }));
    expect(screen.getByText("Loading draft board...")).toBeTruthy();
    act(() =>
      useDraftStore.setState({
        board: makeBoard({ phase: "playing" }),
        draftStatus: makeStatus({ matchCount: 3 }),
      })
    );

    expect(fetchStandings).toHaveBeenCalledTimes(2);
  });
});
