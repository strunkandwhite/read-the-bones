export interface MatchMatrixProps {
  matches: Array<{
    seat1: number;
    seat2: number;
    seat1Wins: number;
    seat2Wins: number;
  }>;
  numSeats: number;
  seatNames: Record<string, string>;
  /** Adds a W-L column after each player. */
  standings?: Array<{ seat: number; matchWins: number; matchLosses: number }>;
  /** Makes each player's name a button. */
  onSeatClick?: (seat: number) => void;
  /** Opted-out seats, whose names stay plain text: there are no picks to show. */
  redactedSeats?: number[];
}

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

export function MatchMatrix({
  matches,
  numSeats,
  seatNames,
  standings,
  onSeatClick,
  redactedSeats = [],
}: MatchMatrixProps) {
  const seats = Array.from({ length: numSeats }, (_, i) => i + 1);

  const displayName = (seat: number) => seatNames[String(seat)] || `Seat ${seat}`;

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
            const record = standings?.find((entry) => entry.seat === row);
            const isClickable = onSeatClick !== undefined && !redactedSeats.includes(row);
            return (
              <tr key={row}>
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

                  if (result) {
                    const isWin = result.wins > result.losses;
                    const colorClass = isWin ? "text-emerald-400" : "text-red-400";
                    return (
                      <td
                        key={col}
                        data-testid={`match-cell-${row}-${col}`}
                        className={`px-1.5 py-1 text-center ${colorClass}`}
                      >
                        {result.wins}-{result.losses}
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
