import { cardNameKey } from "../../../src/core/cardNames";
import type { DraftHistory } from "../../../src/core/db/queries/stats/draftHistories";
import type { TimingTable } from "../../../src/core/timingTable";
import type { Fold } from "./folds";

/** Ranks from 1, tied values sharing their average rank. */
function rankWithTies(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = new Array<number>(values.length);
  let start = 0;
  while (start < order.length) {
    let end = start;
    while (end + 1 < order.length && order[end + 1].value === order[start].value) end++;
    const averageRank = (start + end) / 2 + 1;
    for (let position = start; position <= end; position++) {
      ranks[order[position].index] = averageRank;
    }
    start = end + 1;
  }
  return ranks;
}

/** Spearman rho with average-rank ties; NaN when either side is constant or there are under 3 pairs. */
export function spearman(xs: number[], ys: number[]): number {
  if (xs.length < 3 || xs.length !== ys.length) return NaN;
  const rankX = rankWithTies(xs);
  const rankY = rankWithTies(ys);
  const meanX = rankX.reduce((sum, rank) => sum + rank, 0) / rankX.length;
  const meanY = rankY.reduce((sum, rank) => sum + rank, 0) / rankY.length;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (let index = 0; index < rankX.length; index++) {
    const dx = rankX[index] - meanX;
    const dy = rankY[index] - meanY;
    covariance += dx * dy;
    varianceX += dx * dx;
    varianceY += dy * dy;
  }
  if (varianceX === 0 || varianceY === 0) return NaN;
  return covariance / Math.sqrt(varianceX * varianceY);
}

/** Pick position of the first copy of each card the draft's pool offers and its bans allow. */
export function firstCopyPositions(draft: DraftHistory): Map<string, number> {
  const positions = new Map<string, number>();
  for (const pick of draft.picks) {
    if (positions.has(pick.cardName)) continue;
    if (!draft.pool.has(pick.cardName)) continue;
    if (draft.bannedCardKeys.has(cardNameKey(pick.cardName))) continue;
    positions.set(pick.cardName, pick.pickN);
  }
  return positions;
}

/**
 * How well each target draft's first copies went where the fold's table
 * said they would. Errors are in ln(pick position) over picked cards
 * (bias = mean of ln(actual) - ln(geomean), negative when cards went early);
 * Spearman runs over every priced pool card with unpicked ones tied at the
 * worst rank.
 */
export function forecastScores(
  fold: Fold,
  table: TimingTable
): { draftId: string; maeLn: number; biasLn: number; spearman: number }[] {
  return fold.targets.map((draft) => {
    const positions = firstCopyPositions(draft);

    const errors: number[] = [];
    const geomeans: number[] = [];
    const outcomes: number[] = [];
    for (const cardName of draft.pool.keys()) {
      if (draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
      const timing = table.cards.get(cardName);
      if (!timing) continue;
      const position = positions.get(cardName);
      geomeans.push(timing.geomean);
      outcomes.push(position ?? Infinity);
      if (position !== undefined) errors.push(Math.log(position) - Math.log(timing.geomean));
    }

    const count = errors.length;
    return {
      draftId: draft.draftId,
      maeLn: count > 0 ? errors.reduce((sum, e) => sum + Math.abs(e), 0) / count : NaN,
      biasLn: count > 0 ? errors.reduce((sum, e) => sum + e, 0) / count : NaN,
      spearman: spearman(geomeans, outcomes),
    };
  });
}
