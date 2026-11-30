import type { DraftHistory } from "../../../src/core/db/queries/stats/draftHistories";

export function makeDraft(overrides: Partial<DraftHistory> = {}): DraftHistory {
  const numSeats = overrides.numSeats ?? 4;
  const picksPerPlayer = overrides.picksPerPlayer ?? 4;
  return {
    draftId: "d1",
    draftDate: "2026-01-01",
    numSeats,
    picksPerPlayer,
    doublePickAfterRound: picksPerPlayer,
    totalPicks: numSeats * picksPerPlayer,
    poolSize: 20,
    pool: new Map(),
    bannedCardKeys: new Set(),
    optedOutSeats: new Set(),
    picks: [],
    ...overrides,
  };
}
