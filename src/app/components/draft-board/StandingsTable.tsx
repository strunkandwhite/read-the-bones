import type { StandingsRow } from "@/app/stores/draftStore";

interface StandingsTableProps {
  standings: StandingsRow[];
  seatNames: Record<string, string>;
  /** Seat whose row is highlighted as the viewer's own. */
  mySeat: number | null;
}

const COLUMN_HEADING_CLASS =
  "px-1 py-1 text-center font-normal whitespace-nowrap text-zinc-500 sm:px-1.5";
const CELL_CLASS = "px-1 py-1 text-center whitespace-nowrap tabular-nums sm:px-1.5";

function formatPercent(fraction: number | null): string {
  return fraction === null ? "—" : `${(fraction * 100).toFixed(1)}%`;
}

/** A pod's standings: match and game records with the tiebreakers behind the order. */
export function StandingsTable({ standings, seatNames, mySeat }: StandingsTableProps) {
  return (
    <table className="w-full table-fixed border-collapse text-sm text-zinc-300">
      <thead>
        <tr className="border-b border-zinc-700">
          <th className="w-[30%] px-1 py-1 text-left font-normal whitespace-nowrap text-zinc-500 sm:w-auto sm:px-1.5">
            Player
          </th>
          <th className={COLUMN_HEADING_CLASS}>
            Match<span className="hidden sm:inline"> W-L</span>
          </th>
          <th className={COLUMN_HEADING_CLASS}>
            Game<span className="hidden sm:inline"> W-L</span>
          </th>
          <th className={COLUMN_HEADING_CLASS}>OMW%</th>
          <th className={COLUMN_HEADING_CLASS}>OGW%</th>
        </tr>
      </thead>
      <tbody>
        {standings.map((row) => {
          const playerName = seatNames[String(row.seat)] || `Seat ${row.seat}`;
          return (
            <tr key={row.seat} className={row.seat === mySeat ? "bg-blue-500/10" : ""}>
              <td className="truncate px-1 py-1 sm:px-1.5" title={playerName}>
                {playerName}
              </td>
              <td className={CELL_CLASS}>
                {row.matchWins}-{row.matchLosses}
              </td>
              <td className={CELL_CLASS}>
                {row.gameWins}-{row.gameLosses}
              </td>
              <td className={`${CELL_CLASS} text-zinc-400`}>{formatPercent(row.omwPct)}</td>
              <td className={`${CELL_CLASS} text-zinc-400`}>{formatPercent(row.ogwPct)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
