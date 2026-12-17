// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MatchMatrix } from "./MatchMatrix";

describe("MatchMatrix", () => {
  const defaultProps = {
    matches: [],
    numSeats: 3,
    seatNames: { "1": "Alice", "2": "Bob", "3": "Carol" },
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows a win in green, a loss in red, and an unplayed pairing as a dash", () => {
    render(
      <MatchMatrix
        {...defaultProps}
        matches={[{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 1 }]}
      />
    );

    const win = screen.getByTestId("match-cell-1-2");
    expect(win.textContent).toBe("2-1");
    expect(win.className).toContain("text-emerald-400");

    const loss = screen.getByTestId("match-cell-2-1");
    expect(loss.textContent).toBe("1-2");
    expect(loss.className).toContain("text-red-400");

    expect(screen.getByTestId("match-cell-1-3").textContent).toBe("\u2014");
    expect(screen.getByTestId("match-cell-1-1").textContent).toBe("X");
  });

  describe("read-only season grid", () => {
    const seasonProps = {
      matches: [
        { seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 1 },
        { seat1: 1, seat2: 3, seat1Wins: 0, seat2Wins: 2 },
      ],
      numSeats: 3,
      seatNames: { "1": "Alice" },
      standings: [
        { seat: 3, matchWins: 1, matchLosses: 0 },
        { seat: 1, matchWins: 1, matchLosses: 1 },
        { seat: 2, matchWins: 0, matchLosses: 1 },
      ],
    };

    it("shows each player's record on their own row", () => {
      render(<MatchMatrix {...seasonProps} />);

      expect(screen.getByTestId("match-record-1").textContent).toBe("1-1");
      expect(screen.getByTestId("match-record-2").textContent).toBe("0-1");
      expect(screen.getByTestId("match-record-3").textContent).toBe("1-0");
    });

    it("heads unnamed seats' columns with just the number, so they are not cut off", () => {
      render(<MatchMatrix {...seasonProps} />);

      const headers = screen.getAllByRole("columnheader").map((th) => th.textContent);
      expect(headers).toEqual(["", "W-L", "Alice", "2", "3"]);
      expect(screen.getByRole("cell", { name: "Seat 2" })).toBeTruthy();
    });

    it("has no record column in the pod view", () => {
      render(<MatchMatrix {...defaultProps} />);
      expect(screen.queryByTestId("match-record-1")).toBeNull();
    });

    it("reports which player was clicked", () => {
      const onSeatClick = vi.fn();
      render(<MatchMatrix {...seasonProps} onSeatClick={onSeatClick} />);

      fireEvent.click(screen.getByRole("button", { name: "Alice" }));
      fireEvent.click(screen.getByRole("button", { name: "Seat 2" }));

      expect(onSeatClick.mock.calls).toEqual([[1], [2]]);
    });

    it("does not make an opted-out player clickable", () => {
      render(<MatchMatrix {...seasonProps} onSeatClick={vi.fn()} redactedSeats={[2]} />);

      expect(screen.getByRole("button", { name: "Alice" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Seat 2" })).toBeNull();
      expect(screen.getByTestId("match-record-2").textContent).toBe("0-1");
    });
  });
});
