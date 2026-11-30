import type { WheelRow } from "./wheelRows";

const PROBABILITY_FLOOR = 1e-6;

export function rowLogLoss(predicted: number, taken: boolean): number {
  const p = Math.min(Math.max(predicted, PROBABILITY_FLOOR), 1 - PROBABILITY_FLOOR);
  return -Math.log(taken ? p : 1 - p);
}

export function logLoss(rows: { predicted: number; taken: boolean }[]): number {
  if (rows.length === 0) return NaN;
  let total = 0;
  for (const row of rows) total += rowLogLoss(row.predicted, row.taken);
  return total / rows.length;
}

/** Bands of width 0.1; `band` is the index 0-9 of the band's lower edge. */
export function calibrationBands(
  rows: WheelRow[]
): { band: number; rows: number; predicted: number; observed: number }[] {
  const bands = Array.from({ length: 10 }, () => ({ rows: 0, predicted: 0, taken: 0 }));
  for (const row of rows) {
    const band = bands[Math.min(Math.floor(row.predicted * 10), 9)];
    band.rows++;
    band.predicted += row.predicted;
    if (row.taken) band.taken++;
  }
  return bands
    .map((band, index) => ({
      band: index,
      rows: band.rows,
      predicted: band.rows > 0 ? band.predicted / band.rows : 0,
      observed: band.rows > 0 ? band.taken / band.rows : 0,
    }))
    .filter((band) => band.rows > 0);
}

/** mulberry32: tiny deterministic PRNG (Math.random is banned here). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 95% percentile interval of mean(a) − mean(b) when whole drafts are
 * resampled with replacement. Each draft is reduced to its sums once, so an
 * iteration costs one pass over the drafts, not over the rows.
 */
export function pairedBootstrap(
  byDraft: Map<string, { a: number[]; b: number[] }>,
  iterations: number,
  seed: number
): { low: number; high: number } {
  const sums = [...byDraft.values()].map(({ a, b }) => ({
    sumA: a.reduce((total, value) => total + value, 0),
    countA: a.length,
    sumB: b.reduce((total, value) => total + value, 0),
    countB: b.length,
  }));
  const random = mulberry32(seed);

  const differences: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration++) {
    let sumA = 0;
    let countA = 0;
    let sumB = 0;
    let countB = 0;
    for (let draw = 0; draw < sums.length; draw++) {
      const sample = sums[Math.floor(random() * sums.length)];
      sumA += sample.sumA;
      countA += sample.countA;
      sumB += sample.sumB;
      countB += sample.countB;
    }
    if (countA === 0 || countB === 0) continue;
    differences.push(sumA / countA - sumB / countB);
  }
  differences.sort((x, y) => x - y);
  const at = (quantile: number) =>
    differences[Math.min(differences.length - 1, Math.floor(quantile * differences.length))];
  return { low: at(0.025), high: at(0.975) };
}
