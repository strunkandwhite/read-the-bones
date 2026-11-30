import { cardNameKey } from "../../../src/core/cardNames";
import { cardObservations } from "../../../src/core/timingTable";
import type { TimingTable } from "../../../src/core/timingTable";
import { usualRange } from "../../../src/core/pickTiming";
import { weightedPositions, type DraftObservation } from "../../../src/core/pickScore";
import type { Fold } from "./folds";

export type RangeMethod = "lognormal" | "empirical";

const MIN_EMPIRICAL_OBSERVATIONS = 5;
const LOW_QUANTILE = 0.1;
const HIGH_QUANTILE = 0.9;

function weightedQuantile(sorted: { position: number; weight: number }[], quantile: number) {
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative >= quantile * totalWeight) return item.position;
  }
  return sorted[sorted.length - 1].position;
}

/** Weighted 10th and 90th percentiles of the card's pick positions. */
export function empiricalRange(
  observations: DraftObservation[],
  totalPicks: number
): { low: number; high: number } | null {
  const items = weightedPositions(observations);
  if (items.length < MIN_EMPIRICAL_OBSERVATIONS) return null;
  const sorted = [...items].sort((a, b) => a.position - b.position);
  const clip = (position: number) => Math.min(Math.max(Math.round(position), 1), totalPicks);
  return {
    low: clip(weightedQuantile(sorted, LOW_QUANTILE)),
    high: clip(weightedQuantile(sorted, HIGH_QUANTILE)),
  };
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
  const trainObservations = method === "empirical" ? cardObservations(fold.train) : null;
  let inside = 0;
  let picked = 0;

  for (const draft of fold.targets) {
    const seen = new Set<string>();
    for (const pick of draft.picks) {
      const { cardName } = pick;
      if (seen.has(cardName)) continue;
      seen.add(cardName);
      if (!draft.pool.has(cardName) || draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
      const timing = table.cards.get(cardName);
      if (!timing) continue;

      const range =
        method === "lognormal"
          ? usualRange(timing.geomean, timing.sigma, draft.totalPicks)
          : empiricalRange(trainObservations!.get(cardName)?.observations ?? [], draft.totalPicks);
      if (!range) continue;

      picked++;
      if (pick.pickN >= range.low && pick.pickN <= range.high) inside++;
    }
  }
  return { inside, picked };
}
