import { cardNameKey } from "../../../src/core/cardNames";
import { goneByNextPick } from "../../../src/core/pickTiming";
import { derivePickSeat, picksUntilNextTurn } from "../../../src/core/snakeDraft";
import type { TimingTable } from "../../../src/core/timingTable";
import type { Fold } from "./folds";

export interface WheelRow {
  sessionDate: string;
  draftId: string;
  /** False when the draft has an opted-out seat, whose picks are missing. */
  completeRecord: boolean;
  seat: number;
  pick: number;
  /** Picks by other seats before this seat's next turn. */
  window: number;
  round: number;
  cardName: string;
  predicted: number;
  overdue: boolean;
  taken: boolean;
}

/**
 * Every (seat turn, available card) pair in the fold's target drafts, with the
 * model's chance that the card's first copy is taken before the seat's next
 * turn and whether it was.
 */
export function wheelRows(fold: Fold, table: TimingTable): WheelRow[] {
  const rows: WheelRow[] = [];

  for (const draft of fold.targets) {
    const snake = {
      numSeats: draft.numSeats,
      picksPerPlayer: draft.picksPerPlayer,
      doublePickAfterRound: draft.doublePickAfterRound,
    };
    const completeRecord = draft.optedOutSeats.size === 0;

    const firstTakenAt = new Map<string, number>();
    for (const pick of draft.picks) {
      if (!draft.pool.has(pick.cardName)) continue;
      if (!firstTakenAt.has(pick.cardName)) firstTakenAt.set(pick.cardName, pick.pickN);
    }

    const cards: { cardName: string; geomean: number; sigma: number; firstTaken: number }[] = [];
    for (const cardName of draft.pool.keys()) {
      if (draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
      const timing = table.cards.get(cardName);
      if (!timing) continue;
      cards.push({
        cardName,
        geomean: timing.geomean,
        sigma: timing.sigma,
        firstTaken: firstTakenAt.get(cardName) ?? Infinity,
      });
    }

    for (let pick = 1; pick <= draft.totalPicks; pick++) {
      const { seat, round } = derivePickSeat(pick, snake);
      if (draft.optedOutSeats.has(seat)) continue;
      const until = picksUntilNextTurn(pick, seat, snake);
      if (until === null || until - 1 < 1) continue;

      for (const card of cards) {
        if (card.firstTaken <= pick) continue;
        const gone = goneByNextPick({
          pick,
          picksUntilNextTurn: until,
          geomean: card.geomean,
          sigma: card.sigma,
          overdueHazard: table.overdueHazard,
        });
        if (!gone) continue;
        rows.push({
          sessionDate: fold.sessionDate,
          draftId: draft.draftId,
          completeRecord,
          seat,
          pick,
          window: until - 1,
          round,
          cardName: card.cardName,
          predicted: gone.probability,
          overdue: gone.overdue,
          taken: card.firstTaken <= pick + until - 1,
        });
      }
    }
  }
  return rows;
}
