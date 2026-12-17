"use client";

import { useEffect } from "react";
import type { BoardData, LiveDraftStatus } from "@/app/stores/draftStore";
import { useDraftStore } from "@/app/stores/draftStore";
import { MatchMatrix } from "./MatchMatrix";
import { StandingsTable } from "./StandingsTable";

interface StandingsSectionProps {
  board: BoardData;
  status: LiveDraftStatus | null;
}

function DraftProgress({ board, status }: { board: BoardData; status: LiveDraftStatus | null }) {
  if (!status || board.phase !== "drafting") return null;

  const nextPickNumber = (status.latestPickN ?? 0) + 1;
  const nextSeatName =
    status.nextSeat !== null
      ? (board.seatNames[String(status.nextSeat)] ?? `Seat ${status.nextSeat}`)
      : null;

  return (
    <div className="py-2 text-xs text-zinc-500">
      {nextSeatName ? (
        <span>
          Next pick: <span className="text-zinc-200">{nextSeatName}</span> (Pick #{nextPickNumber})
        </span>
      ) : null}
    </div>
  );
}

export function StandingsSection({ board, status }: StandingsSectionProps) {
  const phase = board.phase;
  const isDrafting = phase === "drafting";

  // During drafting: show pick count and whose turn. The "Draft Progress"
  // title comes from the CollapsibleSection header in DraftBoardModal.
  if (isDrafting) {
    return (
      <div className="py-1">
        <DraftProgress board={board} status={status} />
      </div>
    );
  }

  // Playing/complete: show standings
  return <StandingsAndResults board={board} status={status} />;
}

function StandingsAndResults({
  board,
  status,
}: {
  board: BoardData;
  status: LiveDraftStatus | null;
}) {
  const standings = useDraftStore((s) => s.standings);
  const standingsMatches = useDraftStore((s) => s.standingsMatches);
  const standingsLoading = useDraftStore((s) => s.standingsLoading);
  const fetchStandings = useDraftStore((s) => s.fetchStandings);

  // Fetches on mount, and again whenever a sync changes the number of recorded matches.
  useEffect(() => {
    void fetchStandings();
  }, [fetchStandings, status?.matchCount]);

  if (standingsLoading && standings.length === 0) {
    return <div className="py-3 text-xs text-zinc-500">Loading standings...</div>;
  }

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start gap-6">
        <div className="min-w-[480px] flex-1 basis-[calc(50%-0.75rem)]">
          <h3 className="mb-2 text-[13px] font-semibold text-zinc-200">Standings</h3>
          {standings.length > 0 ? (
            <StandingsTable standings={standings} seatNames={board.seatNames} />
          ) : (
            <p className="text-xs text-zinc-500">No match results yet.</p>
          )}
        </div>
        <div className="min-w-[480px] flex-1 basis-[calc(50%-0.75rem)]">
          <h3 className="mb-2 text-[13px] font-semibold text-zinc-200">
            Match Results
            <span
              className="ml-1.5 cursor-help text-zinc-500"
              title="Read left to right: each row shows that player's result against the column player"
            >
              ?
            </span>
          </h3>
          <MatchMatrix
            matches={standingsMatches}
            numSeats={board.numSeats}
            seatNames={board.seatNames}
          />
        </div>
      </div>
    </div>
  );
}
