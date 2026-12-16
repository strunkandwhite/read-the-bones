// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MatchMatrix } from "./MatchMatrix";

describe("MatchMatrix", () => {
  const defaultProps = {
    matches: [],
    numSeats: 3,
    seatNames: { "1": "Alice", "2": "Bob", "3": "Carol" },
    mySeat: 1,
    phase: "playing",
    onReportMatch: vi.fn(),
    onDeleteMatch: vi.fn(),
    onMatchReported: vi.fn(),
    onMatchReverted: vi.fn(),
  };

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the editor open, shows the error, and re-enables the input when delete fails", async () => {
    const onDeleteMatch = vi.fn().mockResolvedValue("Network error");
    render(
      <MatchMatrix
        {...defaultProps}
        matches={[{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 1 }]}
        onDeleteMatch={onDeleteMatch}
      />
    );

    fireEvent.click(screen.getByTestId("match-cell-1-2"));
    fireEvent.click(screen.getByTestId("match-delete"));

    await waitFor(() => expect(onDeleteMatch).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.getByText("Network error")).toBeTruthy());

    // Editor stays open and the input is re-enabled, not left disabled from
    // the in-flight "saving" state.
    const input = screen.getByTestId("match-input") as HTMLInputElement;
    expect(input.disabled).toBe(false);
  });

  it("does not delete on Enter over an emptied input when the cell has no stored result", async () => {
    const onDeleteMatch = vi.fn();
    render(<MatchMatrix {...defaultProps} matches={[]} onDeleteMatch={onDeleteMatch} />);

    fireEvent.click(screen.getByTestId("match-cell-1-2"));
    const input = screen.getByTestId("match-input") as HTMLInputElement;
    expect(input.value).toBe("");

    // Type something then clear it, mirroring a user emptying the field.
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // Falls through to the save path, which rejects the empty value.
    await waitFor(() =>
      expect(screen.getByText("Format: W-L (e.g. 2-1), one side must be 2")).toBeTruthy()
    );
    expect(onDeleteMatch).not.toHaveBeenCalled();
  });

  it("shows the delete button only when the cell being edited has a stored result", () => {
    render(<MatchMatrix {...defaultProps} matches={[]} />);
    fireEvent.click(screen.getByTestId("match-cell-1-2"));
    expect(screen.queryByTestId("match-delete")).toBeNull();

    cleanup();

    render(
      <MatchMatrix
        {...defaultProps}
        matches={[{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }]}
      />
    );
    fireEvent.click(screen.getByTestId("match-cell-1-2"));
    expect(screen.getByTestId("match-delete")).toBeTruthy();
  });

  describe("read-only season grid", () => {
    const seasonProps = {
      matches: [
        { seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 1 },
        { seat1: 1, seat2: 3, seat1Wins: 0, seat2Wins: 2 },
      ],
      numSeats: 3,
      seatNames: { "1": "Alice" },
      mySeat: null,
      phase: "playing",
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
