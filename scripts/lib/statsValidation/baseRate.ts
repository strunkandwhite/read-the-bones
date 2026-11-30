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

function bucketKey(row: WheelRow): string {
  return `${stageBucket(row.round)}:${windowBucket(row.window)}`;
}

/**
 * The card-blind comparison: the take rate of earlier rows at the same draft
 * stage and window length. Thin buckets fall back to the overall earlier rate.
 */
export function baseRatePredictor(earlierRows: WheelRow[]): (row: WheelRow) => number {
  const totals = new Map<string, { rows: number; taken: number }>();
  let takenOverall = 0;
  for (const row of earlierRows) {
    const key = bucketKey(row);
    const bucket = totals.get(key) ?? { rows: 0, taken: 0 };
    bucket.rows++;
    if (row.taken) {
      bucket.taken++;
      takenOverall++;
    }
    totals.set(key, bucket);
  }
  const overallRate = earlierRows.length > 0 ? takenOverall / earlierRows.length : 0.5;

  return (row) => {
    const bucket = totals.get(bucketKey(row));
    if (!bucket || bucket.rows < MIN_BUCKET_ROWS) return overallRate;
    return bucket.taken / bucket.rows;
  };
}
