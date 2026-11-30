import { cardNameKey } from "../../../src/core/cardNames";
import type { DraftHistory } from "../../../src/core/db/queries/stats/draftHistories";
import { clipRange, lognormalRange } from "../../../src/core/pickTiming";
import type { TimingTable } from "../../../src/core/timingTable";
import { firstCopyPositions, spearman } from "./forecast";
import type { RangeMethod } from "./rangeCoverage";

export interface Mover {
  cardName: string;
  direction: "earlier" | "later";
  /** First-copy position in each complete-record pod; null when unpicked. */
  positions: (number | null)[];
  /** The usual range in the first pod. */
  range: { low: number; high: number };
}

const hasCompleteRecord = (draft: DraftHistory) => draft.optedOutSeats.size === 0;

/**
 * Cards that left their usual range the same way in every complete-record
 * pod: below the low end everywhere, or above the high end (or unpicked)
 * everywhere. Largest typical move first, by mean |ln(position / geomean)|
 * with an unpicked card at the pool size.
 */
export function biggestMovers(
  targets: DraftHistory[],
  table: TimingTable,
  method: RangeMethod
): Mover[] {
  const pods = targets.filter(hasCompleteRecord);
  if (pods.length < 2) return [];
  const podPositions = pods.map(firstCopyPositions);

  const ranked: { mover: Mover; size: number }[] = [];
  for (const [cardName, timing] of table.cards) {
    const inEveryPod = pods.every(
      (pod) => pod.pool.has(cardName) && !pod.bannedCardKeys.has(cardNameKey(cardName))
    );
    if (!inEveryPod) continue;

    const ranges = pods.map((pod) =>
      method === "empirical"
        ? timing.range && clipRange(timing.range, pod.totalPicks)
        : lognormalRange(timing.geomean, timing.sigma, pod.totalPicks)
    );
    if (ranges.some((range) => !range)) continue;

    const positions = podPositions.map((byCard) => byCard.get(cardName) ?? null);
    const allEarlier = positions.every(
      (position, index) => position !== null && position < ranges[index]!.low
    );
    const allLater = positions.every(
      (position, index) => position === null || position > ranges[index]!.high
    );
    if (!allEarlier && !allLater) continue;

    const deviations = positions.map((position, index) =>
      Math.abs(Math.log((position ?? pods[index].poolSize) / timing.geomean))
    );
    ranked.push({
      mover: {
        cardName,
        direction: allEarlier ? "earlier" : "later",
        positions,
        range: ranges[0]!,
      },
      size: deviations.reduce((sum, value) => sum + value, 0) / deviations.length,
    });
  }
  return ranked.sort((a, b) => b.size - a.size).map((entry) => entry.mover);
}

/**
 * How alike complete-record pods of one session ordered the cards they
 * both picked: mean pairwise Spearman of first-copy positions. Null with
 * fewer than two pods or no pair sharing three cards.
 */
export function crossPodAgreement(targets: DraftHistory[]): number | null {
  const positions = targets.filter(hasCompleteRecord).map(firstCopyPositions);
  const rhos: number[] = [];
  for (let first = 0; first < positions.length; first++) {
    for (let second = first + 1; second < positions.length; second++) {
      const shared = [...positions[first].keys()].filter((name) => positions[second].has(name));
      const rho = spearman(
        shared.map((name) => positions[first].get(name)!),
        shared.map((name) => positions[second].get(name)!)
      );
      if (!Number.isNaN(rho)) rhos.push(rho);
    }
  }
  return rhos.length > 0 ? rhos.reduce((sum, rho) => sum + rho, 0) / rhos.length : null;
}
