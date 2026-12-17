// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { StandingsSection } from "./StandingsSection";
import { useDraftStore } from "@/app/stores/draftStore";
import type { BoardData, LiveDraftStatus } from "@/app/stores/draftStore";

const board: BoardData = {
  picks: [],
  numSeats: 2,
  picksPerPlayer: 45,
  doublePickAfterRound: null,
  phase: "playing",
  seatNames: { "1": "Alice", "2": "Bob" },
  bannedCards: [],
  isSheetDraft: true,
  redactedSeats: [],
};

function statusWithMatchCount(matchCount: number): LiveDraftStatus {
  return {
    latestPickN: 90,
    nextSeat: null,
    recentPicks: [],
    matchCount,
    totalMatches: 1,
  };
}

describe("StandingsSection", () => {
  const fetchStandings = vi.fn(async () => {});

  beforeEach(() => {
    fetchStandings.mockClear();
    useDraftStore.setState({
      standings: [],
      standingsMatches: [],
      standingsLoading: false,
      fetchStandings,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("fetches standings once on mount", () => {
    render(<StandingsSection board={board} status={statusWithMatchCount(0)} />);

    expect(fetchStandings).toHaveBeenCalledTimes(1);
  });

  it("fetches again when the match count changes, and not when it stays the same", () => {
    const { rerender } = render(
      <StandingsSection board={board} status={statusWithMatchCount(0)} />
    );
    rerender(<StandingsSection board={board} status={statusWithMatchCount(0)} />);
    expect(fetchStandings).toHaveBeenCalledTimes(1);

    rerender(<StandingsSection board={board} status={statusWithMatchCount(1)} />);
    expect(fetchStandings).toHaveBeenCalledTimes(2);
  });
});
