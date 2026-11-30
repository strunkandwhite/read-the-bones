import type { WheelRow } from "./wheelRows";

const MIN_BUCKET_ROWS = 200;

export function windowBucket(window: number): number {
  if (window < 5) return 0;
  if (window < 10) return 1;
  if (window < 15) return 2;
  if (window < 20) return 3;
  return 4;
}

export function stageBucket(round: number): number {
  return Math.ceil(round / 5);
}

function roundKey(row: WheelRow): string {
  return `${row.round}:${windowBucket(row.window)}`;
}

function stageKey(row: WheelRow): string {
  return `${stageBucket(row.round)}:${windowBucket(row.window)}`;
}

function countBy(rows: WheelRow[], key: (row: WheelRow) => string) {
  const totals = new Map<string, { rows: number; taken: number }>();
  for (const row of rows) {
    const bucket = totals.get(key(row)) ?? { rows: 0, taken: 0 };
    bucket.rows++;
    if (row.taken) bucket.taken++;
    totals.set(key(row), bucket);
  }
  return totals;
}

/**
 * The card-blind comparison: the take rate of earlier rows in the same round
 * with a similar window length. A thin round falls back to its five-round
 * stage, and a thin stage to the overall earlier rate.
 */
export function baseRatePredictor(earlierRows: WheelRow[]): (row: WheelRow) => number {
  const byRound = countBy(earlierRows, roundKey);
  const byStage = countBy(earlierRows, stageKey);
  const takenOverall = earlierRows.filter((row) => row.taken).length;
  const overallRate = earlierRows.length > 0 ? takenOverall / earlierRows.length : 0.5;

  return (row) => {
    for (const bucket of [byRound.get(roundKey(row)), byStage.get(stageKey(row))]) {
      if (bucket && bucket.rows >= MIN_BUCKET_ROWS) return bucket.taken / bucket.rows;
    }
    return overallRate;
  };
}
