import { goneByNextPick } from "@/core/pickTiming";

export interface TimingContext {
  /** The pick the table is evaluated at. */
  pick: number;
  /** From the selected seat; 2 × numSeats when no seat is selected. Null when the seat never picks again. */
  picksUntilNextTurn: number | null;
  totalPicks: number;
  overdueHazard: number;
}

const NO_VALUE_LABEL = "—";

/** A range already clipped to the draft, or a dash for a card without one. */
export function formatUsualRange(range: { low: number; high: number } | null): string {
  return range ? `${range.low}–${range.high}` : NO_VALUE_LABEL;
}

/**
 * The gone-by-next-pick cell. A dash when the card has no usable spread or
 * geomean, once a copy has been taken (the measure is for the first copy), or
 * when the seat has no further pick.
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

  const percent = `${Math.round(gone.probability * 100)}%`;
  return {
    value: gone.probability,
    label: gone.overdue ? `${percent} (overdue)` : percent,
  };
}
