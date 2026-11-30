/**
 * Pick-timing table: for every card, when it tends to be taken (geomean) and
 * how much that varies (sigma), plus the pooled measures the model shares
 * across cards. Pure assembly over draft histories, no I/O.
 *
 * Model reference: docs/superpowers/specs/2026-11-30-pick-timing-board-design.md
 */

import type { DraftHistory } from "./db/queries/stats/draftHistories";
import { cardNameKey } from "./cardNames";
import { sessionsAgoByDraft } from "./draftSessions";
import { pickScore, type DraftObservation } from "./pickScore";
import {
  DEFAULT_TOTAL_PICKS,
  cardSpread,
  estimateOverdueHazard,
  pickQuantiles,
  pooledSpread,
} from "./pickTiming";

export interface CardTiming {
  geomean: number;
  sigma: number;
  /** Unclipped; null under five recorded positions. */
  range: { low: number; high: number } | null;
}

export interface TimingTable {
  /** Keyed by card name. */
  cards: Map<string, CardTiming>;
  pooledSigma: number;
  overdueHazard: number;
  /** The longest of the drafts the table was built from; DEFAULT_TOTAL_PICKS without any. */
  maxTotalPicks: number;
}

interface CardInDraft {
  cardName: string;
  /** Pick positions of each copy, ascending. Empty when nobody took it. */
  pickPositions: number[];
}

/**
 * Every card a draft can speak about: in the pool, not banned. A pick of a
 * name outside the pool is ignored.
 */
function cardsInDraft(draft: DraftHistory): CardInDraft[] {
  const positionsByName = new Map<string, number[]>();
  for (const pick of draft.picks) {
    if (!draft.pool.has(pick.cardName)) continue;
    if (!positionsByName.has(pick.cardName)) positionsByName.set(pick.cardName, []);
    positionsByName.get(pick.cardName)!.push(pick.pickN);
  }

  const cards: CardInDraft[] = [];
  for (const cardName of draft.pool.keys()) {
    if (draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
    const pickPositions = (positionsByName.get(cardName) ?? []).sort((a, b) => a - b);
    cards.push({ cardName, pickPositions });
  }
  return cards;
}

/**
 * The one place the observation rules live. Each draft contributes its real
 * picks of a card; a card nobody took adds an unpicked observation at the pool
 * size, except in a draft with an opted-out seat, where the missing picks may
 * simply be redacted rather than left on the table.
 */
export function cardObservations(
  drafts: DraftHistory[]
): Map<string, { observations: DraftObservation[]; pickedPositions: number[] }> {
  const sessionsAgo = sessionsAgoByDraft(drafts);
  const byCard = new Map<string, { observations: DraftObservation[]; pickedPositions: number[] }>();

  for (const draft of drafts) {
    const hasRedactedSeat = draft.optedOutSeats.size > 0;
    for (const { cardName, pickPositions } of cardsInDraft(draft)) {
      if (pickPositions.length === 0 && hasRedactedSeat) continue;

      if (!byCard.has(cardName)) byCard.set(cardName, { observations: [], pickedPositions: [] });
      const entry = byCard.get(cardName)!;
      entry.observations.push({
        sessionsAgo: sessionsAgo.get(draft.draftId)!,
        pickPositions,
        poolSize: draft.poolSize,
      });
      entry.pickedPositions.push(...pickPositions);
    }
  }
  return byCard;
}

/** Build the timing table across the given drafts. */
export function buildTimingTable(drafts: DraftHistory[], landNames: Set<string>): TimingTable {
  const observationsByCard = cardObservations(drafts);

  const nonLandPickedPositions = [...observationsByCard]
    .filter(([cardName]) => !landNames.has(cardName))
    .map(([, { pickedPositions }]) => pickedPositions);
  const pooledSigma = pooledSpread(nonLandPickedPositions);

  const cards = new Map<string, CardTiming>();
  for (const [cardName, { observations }] of observationsByCard) {
    cards.set(cardName, {
      geomean: pickScore(observations),
      sigma: cardSpread(observations, pooledSigma),
      range: pickQuantiles(observations),
    });
  }

  return {
    cards,
    pooledSigma,
    overdueHazard: overdueHazardFor(drafts, cards),
    maxTotalPicks:
      drafts.length > 0 ? Math.max(...drafts.map((draft) => draft.totalPicks)) : DEFAULT_TOTAL_PICKS,
  };
}

/**
 * Overdue exposure comes only from drafts with a complete pick record: with a
 * seat redacted, "not taken yet" cannot be told apart from "taken by someone
 * we cannot see".
 */
function overdueHazardFor(drafts: DraftHistory[], cards: Map<string, CardTiming>): number {
  const exposures: { geomean: number; firstPickPosition: number | null; totalPicks: number }[] = [];
  for (const draft of drafts) {
    if (draft.optedOutSeats.size > 0) continue;
    for (const { cardName, pickPositions } of cardsInDraft(draft)) {
      const geomean = cards.get(cardName)?.geomean ?? 0;
      if (geomean <= 0) continue;
      exposures.push({
        geomean,
        firstPickPosition: pickPositions[0] ?? null,
        totalPicks: draft.totalPicks,
      });
    }
  }
  return estimateOverdueHazard(exposures);
}
