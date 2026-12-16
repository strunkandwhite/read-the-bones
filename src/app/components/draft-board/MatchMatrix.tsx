"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type { MatchReportParams } from "@/app/stores/liveStore";

export interface MatchMatrixProps {
  matches: Array<{
    seat1: number;
    seat2: number;
    seat1Wins: number;
    seat2Wins: number;
  }>;
  numSeats: number;
  seatNames: Record<string, string>;
  mySeat: number | null;
  phase: string;
  /**
   * Store action that POSTs the match result and refreshes standings.
   * Returns an error message string on failure, or null on success.
   */
  onReportMatch?: (params: MatchReportParams) => Promise<string | null>;
  /**
   * Store action that DELETEs the match result and refreshes standings.
   * Returns an error message string on failure, or null on success.
   */
  onDeleteMatch?: (opponentSeat: number) => Promise<string | null>;
  onMatchReported?: (data: {
    mySeat: number;
    opponent: number;
    wins: number;
    losses: number;
  }) => void;
  onMatchReverted?: () => void;
  /** Adds a W-L column after each player. */
  standings?: Array<{ seat: number; matchWins: number; matchLosses: number }>;
  /** Makes each player's name a button. */
  onSeatClick?: (seat: number) => void;
  /** Opted-out seats, whose names stay plain text: there are no picks to show. */
  redactedSeats?: number[];
}

// Editing needs mySeat, so a grid rendered without one never calls these.
const noopReport = async () => null;
const noop = () => {};

/** Look up the result for row vs col from the matches array. */
function findMatch(
  matches: MatchMatrixProps["matches"],
  row: number,
  col: number
): { wins: number; losses: number } | null {
  for (const m of matches) {
    if (m.seat1 === row && m.seat2 === col) {
      return { wins: m.seat1Wins, losses: m.seat2Wins };
    }
    if (m.seat1 === col && m.seat2 === row) {
      return { wins: m.seat2Wins, losses: m.seat1Wins };
    }
  }
  return null;
}

const RESULT_PATTERN = /^[012]-[012]$/;

function isValidResult(value: string): boolean {
  if (!RESULT_PATTERN.test(value)) return false;
  const [a, b] = value.split("-").map(Number);
  // Exactly one side must reach 2 wins (2-2 is impossible in best-of-3)
  return (a === 2) !== (b === 2);
}

interface EditingState {
  row: number;
  col: number;
  value: string;
  error: string | null;
  saving: boolean;
}

export function MatchMatrix({
  matches,
  numSeats,
  seatNames,
  mySeat,
  phase,
  onReportMatch = noopReport,
  onDeleteMatch = noopReport,
  onMatchReported = noop,
  onMatchReverted = noop,
  standings,
  onSeatClick,
  redactedSeats = [],
}: MatchMatrixProps) {
  const [editing, setEditing] = useState<EditingState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const seats = Array.from({ length: numSeats }, (_, i) => i + 1);
  const canEdit = (phase === "playing" || phase === "complete") && mySeat !== null;

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing?.row, editing?.col]); // eslint-disable-line react-hooks/exhaustive-deps

  const displayName = useCallback(
    (seat: number) => {
      const name = seatNames[String(seat)];
      return name || `Seat ${seat}`;
    },
    [seatNames]
  );

  const startEditing = useCallback(
    (row: number, col: number) => {
      if (!canEdit || row !== mySeat) return;
      const existing = findMatch(matches, row, col);
      const initialValue = existing ? `${existing.wins}-${existing.losses}` : "";
      setEditing({ row, col, value: initialValue, error: null, saving: false });
    },
    [canEdit, mySeat, matches]
  );

  const cancelEditing = useCallback(() => {
    setEditing(null);
  }, []);

  const saveResult = useCallback(
    async (state: EditingState) => {
      if (!isValidResult(state.value)) {
        setEditing((prev) =>
          prev ? { ...prev, error: "Format: W-L (e.g. 2-1), one side must be 2" } : null
        );
        return;
      }

      const [wins, losses] = state.value.split("-").map(Number);
      const existing = findMatch(matches, state.row, state.col);
      const isCorrection = existing !== null;

      setEditing((prev) => (prev ? { ...prev, saving: true, error: null } : null));

      // Optimistic update for new reports only
      if (!isCorrection) {
        onMatchReported({ mySeat: state.row, opponent: state.col, wins, losses });
      }

      const errorMsg = await onReportMatch({
        opponentSeat: state.col,
        wins,
        losses,
      });

      if (errorMsg === null) {
        setEditing(null);
        // For corrections, trigger a revert (standings already refreshed by the action)
        if (isCorrection) {
          onMatchReverted();
        }
      } else {
        setEditing((prev) => (prev ? { ...prev, saving: false, error: errorMsg } : null));
        onMatchReverted();
      }
    },
    [matches, onReportMatch, onMatchReported, onMatchReverted]
  );

  const deleteResult = useCallback(
    async (state: EditingState) => {
      setEditing((prev) => (prev ? { ...prev, saving: true, error: null } : null));

      // The store action applies its own optimistic removal and reverts on
      // failure, so there is nothing to undo here beyond reopening the editor.
      const errorMsg = await onDeleteMatch(state.col);

      if (errorMsg === null) {
        setEditing(null);
      } else {
        setEditing((prev) => (prev ? { ...prev, saving: false, error: errorMsg } : null));
      }
    },
    [onDeleteMatch]
  );

  // The result (if any) stored for the cell currently being edited. Computed
  // once per render and shared by handleKeyDown and the ✕ button below —
  // both need to know whether this pairing has a stored result to act on.
  const editingResult = editing ? findMatch(matches, editing.row, editing.col) : null;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        cancelEditing();
        return;
      }
      if (e.key !== "Enter" || !editing || editing.saving) return;

      const hasStoredResult = editingResult !== null;
      if (editing.value.trim() === "" && hasStoredResult) {
        deleteResult(editing);
      } else {
        saveResult(editing);
      }
    },
    [editing, editingResult, cancelEditing, saveResult, deleteResult]
  );

  const handleBlur = useCallback(() => {
    if (editing && !editing.saving) {
      if (editing.value.trim() === "") {
        cancelEditing();
      } else {
        saveResult(editing);
      }
    }
  }, [editing, cancelEditing, saveResult]);

  return (
    <div data-testid="match-matrix" className="overflow-x-auto">
      <table className="w-full table-fixed border-collapse text-sm text-zinc-300">
        <thead>
          <tr className="border-b border-zinc-700">
            <th className="w-[4.5rem] px-1.5 py-1" />
            {standings && (
              <th className="px-1.5 py-1 text-center font-normal whitespace-nowrap text-zinc-500">
                W-L
              </th>
            )}
            {seats.map((col) => (
              <th
                key={col}
                className="overflow-hidden px-1.5 py-1 text-center font-normal text-ellipsis whitespace-nowrap text-zinc-500"
                title={displayName(col)}
              >
                {seatNames[String(col)] || col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {seats.map((row) => {
            const isMyRow = row === mySeat;
            const record = standings?.find((entry) => entry.seat === row);
            const isClickable = onSeatClick !== undefined && !redactedSeats.includes(row);
            return (
              <tr key={row} className={isMyRow ? "bg-blue-500/10" : ""}>
                <td
                  className="overflow-hidden px-1.5 py-1 text-ellipsis whitespace-nowrap"
                  title={displayName(row)}
                >
                  {isClickable ? (
                    <button
                      type="button"
                      onClick={() => onSeatClick(row)}
                      className="max-w-full cursor-pointer overflow-hidden text-ellipsis text-blue-400 hover:text-blue-300 hover:underline"
                    >
                      {displayName(row)}
                    </button>
                  ) : (
                    displayName(row)
                  )}
                </td>
                {standings && (
                  <td
                    data-testid={`match-record-${row}`}
                    className="px-1.5 py-1 text-center font-medium whitespace-nowrap text-zinc-200"
                  >
                    {record ? `${record.matchWins}-${record.matchLosses}` : "0-0"}
                  </td>
                )}
                {seats.map((col) => {
                  const isDiagonal = row === col;
                  const isEditing = editing !== null && editing.row === row && editing.col === col;

                  if (isDiagonal) {
                    return (
                      <td
                        key={col}
                        data-testid={`match-cell-${row}-${col}`}
                        className="px-1.5 py-1 text-center text-zinc-600"
                      >
                        X
                      </td>
                    );
                  }

                  const result = findMatch(matches, row, col);
                  const isMyCell = isMyRow && canEdit;

                  if (isEditing) {
                    return (
                      <td
                        key={col}
                        data-testid={`match-cell-${row}-${col}`}
                        className="px-0.5 py-0.5"
                      >
                        <div className="flex flex-col items-center">
                          <div className="flex items-center gap-0.5">
                            <input
                              ref={inputRef}
                              data-testid="match-input"
                              type="text"
                              value={editing.value}
                              onChange={(e) =>
                                setEditing((prev) =>
                                  prev ? { ...prev, value: e.target.value, error: null } : null
                                )
                              }
                              onKeyDown={handleKeyDown}
                              onBlur={handleBlur}
                              disabled={editing.saving}
                              className="w-10 rounded border border-zinc-500 bg-zinc-800 px-0.5 py-0.5 text-center text-[11px] text-zinc-200 focus:border-blue-500 focus:outline-none"
                              placeholder="W-L"
                            />
                            {editingResult && (
                              <button
                                type="button"
                                data-testid="match-delete"
                                title="Delete this result"
                                aria-label="Delete this result"
                                disabled={editing.saving}
                                // Keep focus in the input: a blur here would fire
                                // handleBlur with the pre-filled value and re-save
                                // the result this click is meant to remove.
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => deleteResult(editing)}
                                className="rounded px-1 text-[11px] leading-none text-zinc-500 hover:bg-red-500/20 hover:text-red-400 disabled:opacity-50"
                              >
                                &times;
                              </button>
                            )}
                          </div>
                          {editing.error && (
                            <span className="mt-0.5 text-[9px] whitespace-nowrap text-red-500">
                              {editing.error}
                            </span>
                          )}
                        </div>
                      </td>
                    );
                  }

                  if (result) {
                    const isWin = result.wins > result.losses;
                    const colorClass = isWin ? "text-emerald-400" : "text-red-400";
                    return (
                      <td
                        key={col}
                        data-testid={`match-cell-${row}-${col}`}
                        className={`px-1.5 py-1 text-center ${colorClass} ${
                          isMyCell ? "cursor-pointer hover:bg-zinc-700/50" : ""
                        }`}
                        onClick={isMyCell ? () => startEditing(row, col) : undefined}
                      >
                        {result.wins}-{result.losses}
                      </td>
                    );
                  }

                  // Unplayed cell
                  if (isMyCell) {
                    return (
                      <td
                        key={col}
                        data-testid={`match-cell-${row}-${col}`}
                        className="cursor-pointer px-1.5 py-1 text-center hover:bg-zinc-700/50"
                        onClick={() => startEditing(row, col)}
                      >
                        <span className="inline-block h-5 w-6 rounded border border-dashed border-zinc-600 leading-5 text-zinc-600">
                          &mdash;
                        </span>
                      </td>
                    );
                  }

                  return (
                    <td
                      key={col}
                      data-testid={`match-cell-${row}-${col}`}
                      className="px-1.5 py-1 text-center text-zinc-600"
                    >
                      &mdash;
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
