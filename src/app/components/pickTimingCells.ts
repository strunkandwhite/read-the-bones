import { goneByNextPick } from "@/core/pickTiming";

export interface TimingContext {
  /** The pick the chances are measured from: the selected seat's timing pick, else the current pick. */
  pick: number;
  /** From `pick` to the seat's next turn; 2 × numSeats with no seat. Null when the seat has no turn left. */
  picksUntilNextTurn: number | null;
  totalPicks: number;
  overdueHazard: number;
}

const NO_VALUE_LABEL = "—";
const OVERDUE_LABEL = "overdue";

/** A range already clipped to the draft, or a dash for a card without one. */
export function formatUsualRange(range: { low: number; high: number } | null): string {
  return range ? `${range.low}–${range.high}` : NO_VALUE_LABEL;
}

/**
 * The gone-by-next-pick cell. A dash when the card has no usable spread or
 * geomean, once a copy has been taken (the measure is for the first copy), or
 * when the seat has no further pick. An overdue card is labeled "overdue"
 * and has no value, so it sorts after every card with a percentage.
 */
export function goneCell(
  card: { weightedGeomean: number; pickSpread?: number },
  firstCopyTaken: boolean,
  context: TimingContext | null
): { value: number | null; label: string } {
  const none = { value: null, label: NO_VALUE_LABEL };
  const { weightedGeomean, pickSpread } = card;
  if (context === null || firstCopyTaken) return none;
  if (pickSpread === undefined || !(pickSpread > 0)) return none;
  if (!Number.isFinite(weightedGeomean) || weightedGeomean <= 0) return none;

  if (context.picksUntilNextTurn !== null && context.picksUntilNextTurn <= 0) return none;

  const gone = goneByNextPick({
    pick: context.pick,
    picksUntilNextTurn: context.picksUntilNextTurn,
    geomean: weightedGeomean,
    sigma: pickSpread,
    overdueHazard: context.overdueHazard,
  });
  if (gone === null) return none;

  if (gone.overdue) return { value: null, label: OVERDUE_LABEL };
  return { value: gone.probability, label: `${Math.round(gone.probability * 100)}%` };
}
