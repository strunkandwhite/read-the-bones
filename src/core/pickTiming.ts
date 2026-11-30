/**
 * Pick-timing math: when a card tends to be taken, how much that varies,
 * and how likely it is to be gone by a seat's next turn. Pure math, no I/O.
 *
 * Model reference: docs/superpowers/specs/2026-11-30-pick-timing-board-design.md
 */

import { DEFAULT_NUM_SEATS } from "./constants";
import { weightedPositions, type DraftObservation } from "./pickScore";
import { picksUntilNextTurn, timingPickForSeat, type DerivePickSeatOptions } from "./snakeDraft";

/** Weight of the pooled spread when shrinking a card's own spread toward it. */
export const SPREAD_SHRINK_WEIGHT = 3;

export const DEFAULT_TOTAL_PICKS = 450;

// z-score of the 90th percentile of the lognormal comparison range.
const USUAL_RANGE_Z = 1.2816;

/** Fewest recorded positions a card needs before its own range is stated. */
export const RANGE_MIN_POSITIONS = 5;
const LOW_QUANTILE = 0.1;
const HIGH_QUANTILE = 0.9;

/**
 * Error function via Abramowitz & Stegun 7.1.26 (max abs error 1.5e-7),
 * extended to negative x by odd symmetry.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * absX);
  const poly =
    t *
    (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign * (1 - poly * Math.exp(-absX * absX));
}

/**
 * Standard normal CDF Φ(x) = ½(1 + erf(x/√2)).
 * Inherits the A&S 7.1.26 accuracy: absolute error under 1e-7.
 */
export function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

/**
 * Lognormal pick-position CDF: F(x) = Φ((ln x − ln geo)/σ).
 * The probability the card has been taken by pick position x.
 */
export function pickCdf(x: number, geo: number, sigma: number): number {
  if (x <= 0) return 0;
  return normalCdf((Math.log(x) - Math.log(geo)) / sigma);
}

/**
 * danger(n, h) = [F(n+h) − F(n)] / [1 − F(n)]: the probability the card is
 * taken within the next h picks given it is still available at pick n.
 * When survival to n is essentially impossible (denominator < 1e-9) the
 * conditional is vacuous and we report certain loss: 1.0.
 */
export function danger(n: number, h: number, geo: number, sigma: number): number {
  const survival = 1 - pickCdf(n, geo, sigma);
  if (survival < 1e-9) return 1.0;
  return (pickCdf(n + h, geo, sigma) - pickCdf(n, geo, sigma)) / survival;
}

/**
 * Pooled spread of ln(pick position) across cards: residuals around each
 * card's own mean, divided by (events − cards). Centering consumes one
 * degree of freedom per card, so a card picked once contributes a zero
 * residual and zero degrees of freedom and drops out naturally. Returns 0
 * when no degrees of freedom remain. Callers pass non-land cards only.
 */
export function pooledSpread(pickedPositionsByCard: Iterable<number[]>): number {
  let residualSquaredSum = 0;
  let eventCount = 0;
  let cardCount = 0;
  for (const positions of pickedPositionsByCard) {
    if (positions.length === 0) continue;
    cardCount++;
    const meanLogPosition =
      positions.reduce((sum, position) => sum + Math.log(position), 0) / positions.length;
    for (const position of positions) {
      const residual = Math.log(position) - meanLogPosition;
      residualSquaredSum += residual * residual;
      eventCount++;
    }
  }
  const degreesOfFreedom = eventCount - cardCount;
  return degreesOfFreedom > 0 ? Math.sqrt(residualSquaredSum / degreesOfFreedom) : 0;
}

/**
 * A card's own ln-pick spread, shrunk toward the pooled spread so a card
 * seen once or twice still gets a usable estimate:
 *   sqrt((k·pooled² + W·s_c²) / (k + W))
 * where s_c² is the weighted population variance of ln(position) and W the
 * total observation weight. 0 when there is no pooled spread or no data.
 */
export function cardSpread(observations: DraftObservation[], pooledSigma: number): number {
  if (pooledSigma <= 0) return 0;

  const items = weightedPositions(observations).filter((item) => item.position > 0);
  const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight === 0) return 0;

  const meanLogPosition =
    items.reduce((sum, item) => sum + item.weight * Math.log(item.position), 0) / totalWeight;
  const ownVariance =
    items.reduce((sum, item) => {
      const deviation = Math.log(item.position) - meanLogPosition;
      return sum + item.weight * deviation * deviation;
    }, 0) / totalWeight;

  const shrunkVariance =
    (SPREAD_SHRINK_WEIGHT * pooledSigma * pooledSigma + totalWeight * ownVariance) /
    (SPREAD_SHRINK_WEIGHT + totalWeight);
  return Math.sqrt(shrunkVariance);
}

function weightedQuantile(sorted: { position: number; weight: number }[], quantile: number) {
  const totalWeight = sorted.reduce((sum, item) => sum + item.weight, 0);
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative >= quantile * totalWeight) return item.position;
  }
  return sorted[sorted.length - 1].position;
}

/**
 * Weighted 10th and 90th percentiles of a card's own recorded pick positions,
 * unrounded and unclipped. Null under RANGE_MIN_POSITIONS positions.
 */
export function pickQuantiles(
  observations: DraftObservation[]
): { low: number; high: number } | null {
  const items = weightedPositions(observations);
  if (items.length < RANGE_MIN_POSITIONS) return null;
  const sorted = [...items].sort((a, b) => a.position - b.position);
  return {
    low: weightedQuantile(sorted, LOW_QUANTILE),
    high: weightedQuantile(sorted, HIGH_QUANTILE),
  };
}

/** Whole pick positions, clipped to the draft. */
export function clipRange(
  range: { low: number; high: number },
  totalPicks: number
): { low: number; high: number } {
  const clip = (position: number) => Math.min(Math.max(Math.round(position), 1), totalPicks);
  return { low: clip(range.low), high: clip(range.high) };
}

/**
 * The usual range the app shows: the card's own 10th to 90th percentile,
 * as whole pick positions clipped to the draft. Null under five positions.
 */
export function empiricalRange(
  observations: DraftObservation[],
  totalPicks: number
): { low: number; high: number } | null {
  const quantiles = pickQuantiles(observations);
  return quantiles && clipRange(quantiles, totalPicks);
}

/**
 * The 10th to 90th percentile implied by a lognormal fit, as whole pick
 * positions clipped to the draft. Null without a usable geomean or spread.
 */
export function lognormalRange(
  geomean: number,
  sigma: number,
  totalPicks: number
): { low: number; high: number } | null {
  if (sigma <= 0 || geomean <= 0) return null;
  return clipRange(
    {
      low: geomean * Math.exp(-USUAL_RANGE_Z * sigma),
      high: geomean * Math.exp(USUAL_RANGE_Z * sigma),
    },
    totalPicks
  );
}

/**
 * Per-pick take rate of overdue cards. A card is exposed at every pick n
 * with ceil(geomean) ≤ n ≤ (firstPickPosition ?? totalPicks) and contributes
 * one event when it was actually taken inside that span. A card taken before
 * its usual position is never exposed.
 */
export function estimateOverdueHazard(
  exposures: { geomean: number; firstPickPosition: number | null; totalPicks: number }[]
): number {
  let exposedPicks = 0;
  let events = 0;
  for (const { geomean, firstPickPosition, totalPicks } of exposures) {
    const firstExposedPick = Math.ceil(geomean);
    const lastExposedPick = firstPickPosition ?? totalPicks;
    if (lastExposedPick < firstExposedPick) continue;
    exposedPicks += lastExposedPick - firstExposedPick + 1;
    if (firstPickPosition !== null) events++;
  }
  return exposedPicks > 0 ? events / exposedPicks : 0;
}

/**
 * Probability a card is gone by the seat's next turn, with whether the card
 * is overdue (current pick at or past its geomean). Before the geomean this
 * is the lognormal hazard; once overdue the lognormal says nothing useful,
 * so the measured per-pick rate of overdue cards takes over. Null when the
 * seat never picks again or the card has no usable geomean or spread.
 */
export function goneByNextPick(input: {
  pick: number;
  picksUntilNextTurn: number | null;
  geomean: number;
  sigma: number;
  overdueHazard: number;
}): { probability: number; overdue: boolean } | null {
  const { pick, picksUntilNextTurn, geomean, sigma, overdueHazard } = input;
  if (picksUntilNextTurn === null || geomean <= 0 || sigma <= 0) return null;

  const window = picksUntilNextTurn - 1;
  const overdue = pick >= geomean;
  const probability = overdue
    ? 1 - Math.pow(1 - overdueHazard, window)
    : danger(pick, window, geomean, sigma);
  return { probability, overdue };
}

/**
 * The pick gone-by-next-pick is measured from, and how many picks pass from
 * it until the seat acts again. With a seat in a configured draft that is the
 * seat's timing pick (timingPickForSeat); null when the seat has no turn left
 * to wait for. Without a seat, or without a configured draft, it is the
 * current pick and a window of two snake turns of the draft (or of the default
 * draft). The card table and the ranked endpoint both read their window here.
 */
export function timingWindow(input: {
  currentPick: number;
  seat: number | null;
  draft: DerivePickSeatOptions | null;
}): { timingPick: number; picksUntilNextTurn: number } | null {
  const { currentPick, seat, draft } = input;
  if (draft === null || seat === null) {
    return {
      timingPick: currentPick,
      picksUntilNextTurn: 2 * (draft?.numSeats ?? DEFAULT_NUM_SEATS),
    };
  }
  const timingPick = timingPickForSeat(currentPick, seat, draft);
  if (timingPick === null) return null;
  return { timingPick, picksUntilNextTurn: picksUntilNextTurn(timingPick, seat, draft)! };
}
