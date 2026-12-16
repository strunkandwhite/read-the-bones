import type { SeasonPod } from "@/core/db/queries/seasons";
import { MatchMatrix } from "../draft-board/MatchMatrix";
import { StandingsTable } from "../draft-board/StandingsTable";

interface SeasonPodSectionProps {
  pod: SeasonPod;
  onSeatClick: (seat: number) => void;
}

/** What to say about a pod that has no results because it is not playing yet. */
function notPlayingYetLabel(pod: SeasonPod): string | null {
  if (pod.matches.length > 0) return null;
  if (pod.phase === "setup") return "Not started";
  if (pod.phase === "drafting") return "Still drafting";
  return null;
}

/** One pod's results: the full grid on desktop, a standings table on a phone. */
export function SeasonPodSection({ pod, onSeatClick }: SeasonPodSectionProps) {
  const notPlayingYet = notPlayingYetLabel(pod);

  return (
    <section aria-label={pod.name}>
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-sm font-semibold text-zinc-200">{pod.name}</h3>
        <span className="text-xs text-zinc-500">
          {notPlayingYet ?? `${pod.matches.length} of ${pod.totalMatches} played`}
        </span>
      </div>
      {!notPlayingYet && (
        <>
          <div className="hidden sm:block">
            <MatchMatrix
              matches={pod.matches}
              numSeats={pod.numSeats}
              seatNames={pod.seatNames}
              mySeat={null}
              phase={pod.phase}
              standings={pod.standings}
              onSeatClick={onSeatClick}
              redactedSeats={pod.redactedSeats}
            />
          </div>
          <div data-testid="season-standings" className="sm:hidden">
            <StandingsTable standings={pod.standings} seatNames={pod.seatNames} mySeat={null} />
          </div>
        </>
      )}
    </section>
  );
}
