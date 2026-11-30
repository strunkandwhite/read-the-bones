import { cardNameKey } from "../../../src/core/cardNames";
import { cardObservations } from "../../../src/core/timingTable";
import type { TimingTable } from "../../../src/core/timingTable";
import { empiricalRange, lognormalRange } from "../../../src/core/pickTiming";
import type { Fold } from "./folds";

export type RangeMethod = "lognormal" | "empirical";

interface MethodCounts {
  inside: number;
  ranged: number;
}

export interface RangeCoverageDetail {
  /** Picked first copies of cards in the table, ranged or not. */
  picked: number;
  lognormal: MethodCounts;
  empirical: MethodCounts;
  /** Cards both methods give a range. */
  common: { ranged: number; lognormalInside: number; empiricalInside: number };
}

/**
 * One pass over the target drafts' picked first copies, counting for each
 * method how many got a range and how many fell inside it.
 */
export function rangeCoverageDetail(fold: Fold, table: TimingTable): RangeCoverageDetail {
  const trainObservations = cardObservations(fold.train);
  const detail: RangeCoverageDetail = {
    picked: 0,
    lognormal: { inside: 0, ranged: 0 },
    empirical: { inside: 0, ranged: 0 },
    common: { ranged: 0, lognormalInside: 0, empiricalInside: 0 },
  };

  for (const draft of fold.targets) {
    const seen = new Set<string>();
    for (const pick of draft.picks) {
      const { cardName } = pick;
      if (seen.has(cardName)) continue;
      seen.add(cardName);
      if (!draft.pool.has(cardName) || draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
      const timing = table.cards.get(cardName);
      if (!timing) continue;

      detail.picked++;
      const lognormal = lognormalRange(timing.geomean, timing.sigma, draft.totalPicks);
      const empirical = empiricalRange(
        trainObservations.get(cardName)?.observations ?? [],
        draft.totalPicks
      );
      const lognormalInside =
        !!lognormal && pick.pickN >= lognormal.low && pick.pickN <= lognormal.high;
      const empiricalInside =
        !!empirical && pick.pickN >= empirical.low && pick.pickN <= empirical.high;

      if (lognormal) {
        detail.lognormal.ranged++;
        if (lognormalInside) detail.lognormal.inside++;
      }
      if (empirical) {
        detail.empirical.ranged++;
        if (empiricalInside) detail.empirical.inside++;
      }
      if (lognormal && empirical) {
        detail.common.ranged++;
        if (lognormalInside) detail.common.lognormalInside++;
        if (empiricalInside) detail.common.empiricalInside++;
      }
    }
  }
  return detail;
}

/**
 * Of the target drafts' picked first copies, how many fell inside the usual
 * range stated from the fold's training data. Cards with no range are left
 * out of both counts.
 */
export function rangeCoverage(
  fold: Fold,
  table: TimingTable,
  method: RangeMethod
): { inside: number; picked: number } {
  const { inside, ranged } = rangeCoverageDetail(fold, table)[method];
  return { inside, picked: ranged };
}
