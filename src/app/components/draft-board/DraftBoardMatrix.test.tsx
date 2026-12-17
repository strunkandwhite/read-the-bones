// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { DraftBoardMatrix } from "./DraftBoardMatrix";
import type { BoardData } from "@/app/stores/draftStore";

const board: BoardData = {
  picks: [],
  numSeats: 3,
  picksPerPlayer: 2,
  doublePickAfterRound: null,
  phase: "drafting",
  seatNames: { "1": "Alice", "3": "Carol" },
  bannedCards: [],
  redactedSeats: [],
};

afterEach(() => {
  cleanup();
});

describe("DraftBoardMatrix", () => {
  it("heads each column with the seat's name, or Seat N when it has none", () => {
    render(<DraftBoardMatrix board={board} nextPickN={null} latestPickN={null} />);

    const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual(["#", "Alice", "Seat 2", "Carol"]);
  });
});
