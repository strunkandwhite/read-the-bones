/**
 * Ranked available cards query — bulk-ranks available cards by historical performance.
 */

import type { Client } from "@libsql/client";
import { getClient } from "../../client";
import {
  getDraftIdsWithOptOuts,
  getSeatsMatchingColors,
  parseBannedCards,
  placeholders,
} from "../helpers";
import { getAvailableCards } from "../picks";
import { getDraftMeta } from "../drafts";
import { statsPhaseFilter } from "../../../draftPhases";
import { getTimingModel } from "./timing";
import { round3 } from "../../../utils";
import { pickScore, type DraftObservation } from "../../../pickScore";
import { sessionsAgoByDraft } from "../../../draftSessions";
import { wilsonInterval } from "../../../wilsonInterval";
import { DEFAULT_POOL_SIZE } from "../../../types";
import { MIN_SAMPLE_SIZE } from "../../../constants";
import { clipRange, goneByNextPick, timingWindow } from "../../../pickTiming";
import type { CardTiming } from "../../../timingTable";
import { cardNameKey } from "../../../cardNames";
import { getTotalPicks } from "../../../snakeDraft";

export interface RankAvailableCardsParams {
  draft_id: string;
  before_pick_n: number;
  color?: string;
  type_contains?: string;
  deck_colors?: string;
  limit?: number;
  sort_by?: "geomean_pick" | "win_rate" | "play_rate" | "gone_by_next_pick";
  /** Seat whose snake schedule defines the window to its next turn. */
  seat?: number;
  /** Dev-only timing fields (same gating shape as the /api/cards/timing env gate). */
  include_timing?: boolean;
}

/**
 * Flat shape for ranked card output (vs CardStatsResult which nests filtered inside play/wins).
 * play_rate_filtered / win_rate_filtered correspond to CardStatsResult's play.filtered / wins.filtered.
 */
export interface RankedCard {
  card_name: string;
  geomean_pick: number;
  drafts_in_pool: number;
  times_picked: number;
  play_rate: number | null;
  play_rate_filtered: boolean;
  win_rate: number | null;
  win_rate_ci: { lower: number; center: number; upper: number } | null;
  low_sample: boolean;
  win_rate_filtered: boolean;
  // Timing fields (dev-only) — present only when include_timing is set.
  /** The card's usual pick range (10th–90th percentile), clipped to the draft. */
  usual_range?: { low: number; high: number } | null;
  /** Chance another seat takes the card between timing_pick and the asking seat's following turn. */
  gone_by_next_pick?: number | null;
  /** True when the card is past its usual pick position. */
  overdue?: boolean | null;
}

export interface RankAvailableCardsResult {
  draft_id: string;
  before_pick_n: number;
  total_available: number;
  /**
   * The asking seat's pick the chances are measured from: its next pick, or
   * the last of a run of back-to-back picks; before_pick_n without a seat.
   * Null when the seat has no turn after that run. Present only when
   * include_timing is set.
   */
  timing_pick?: number | null;
  /** Picks from timing_pick until the seat's next turn. Present only when include_timing is set. */
  horizon?: number;
  cards: RankedCard[];
}

interface TimingContext {
  timingByKey: Map<string, CardTiming>;
  overdueHazard: number;
  totalPicks: number;
  /** The pick the chances are measured from; null when the seat has no turn left to wait for. */
  timingPick: number | null;
  /** Picks from the timing pick to the seat's next turn; null with no timing pick. */
  picksUntilNextTurn: number | null;
  /** Reported as `horizon`: picks until the next turn, or the picks left when there is none. */
  horizon: number;
}

/**
 * Assemble what the timing row fields need: the unrounded timing model keyed
 * for tolerant name lookup, and the seat's timing pick and window (the same
 * timingWindow the card table reads). A draft not yet configured (0 seats or
 * no picks per player, before its first sync or after a reset) falls back to
 * the default draft as the card table does. Returns null when the draft has no
 * metadata row (defensive — available cards for a nonexistent draft already
 * short-circuit earlier).
 */
async function buildTimingContext(
  client: Client,
  params: RankAvailableCardsParams
): Promise<TimingContext | null> {
  const meta = await getDraftMeta(client, params.draft_id);
  if (!meta) return null;

  const timingTable = await getTimingModel();
  const timingByKey = new Map<string, CardTiming>();
  for (const [cardName, timing] of timingTable.cards) {
    timingByKey.set(cardNameKey(cardName), timing);
  }

  const draftSettings =
    meta.numSeats > 0 && meta.picksPerPlayer > 0
      ? {
          numSeats: meta.numSeats,
          picksPerPlayer: meta.picksPerPlayer,
          doublePickAfterRound: meta.doublePickAfterRound,
        }
      : null;
  const totalPicks = draftSettings
    ? getTotalPicks(draftSettings.numSeats, draftSettings.picksPerPlayer)
    : timingTable.maxTotalPicks;

  // before_pick_n is the pick ABOUT to be made. The chance a card is gone asks
  // "if the seat passes it at its timing pick, does it survive until the seat
  // acts again?" Seat 1 at pick 1 with 10 seats next acts at pick 20, 19 picks
  // away. Without a seat, any seat acts again within one full snake turn.
  const window = timingWindow({
    currentPick: params.before_pick_n,
    seat: params.seat ?? null,
    draft: draftSettings,
  });

  return {
    timingByKey,
    overdueHazard: timingTable.overdueHazard,
    totalPicks,
    timingPick: window?.timingPick ?? null,
    picksUntilNextTurn: window?.picksUntilNextTurn ?? null,
    horizon: window?.picksUntilNextTurn ?? Math.max(totalPicks - params.before_pick_n, 0),
  };
}

/**
 * Get available cards before a pick, ranked by historical performance.
 * Combines getAvailableCards + batch pick/play/win stats in one efficient call.
 */
export async function rankAvailableCards(
  params: RankAvailableCardsParams
): Promise<RankAvailableCardsResult> {
  const limit = params.limit ?? 20;
  const sortBy = params.sort_by ?? "geomean_pick";

  const client = await getClient();

  // Step 1: Get available cards
  const available = await getAvailableCards(client, {
    draft_id: params.draft_id,
    before_pick_n: params.before_pick_n,
    color: params.color,
    type_contains: params.type_contains,
  });

  if (available.cards.length === 0) {
    return {
      draft_id: params.draft_id,
      before_pick_n: params.before_pick_n,
      total_available: 0,
      cards: [],
    };
  }

  const timingContext = params.include_timing ? await buildTimingContext(client, params) : null;

  const cardNames = available.cards.map((c) => c.card_name);

  // Step 2: Batch resolve all card IDs
  const cardsResult = await client.execute({
    sql: `SELECT card_id, name FROM cards WHERE name IN (${placeholders(cardNames.length)})`,
    args: cardNames,
  });

  const cardIdMap = new Map<number, string>();
  const nameToId = new Map<string, number>();
  for (const row of cardsResult.rows) {
    const id = row.card_id as number;
    const name = row.name as string;
    cardIdMap.set(id, name);
    nameToId.set(name, id);
  }

  const cardIds = [...cardIdMap.keys()];
  if (cardIds.length === 0) {
    return {
      draft_id: params.draft_id,
      before_pick_n: params.before_pick_n,
      total_available: available.cards.length,
      cards: [],
    };
  }

  const idPlaceholderStr = placeholders(cardIds.length);

  // Timing describes a card's first copy. A card still available with a copy
  // already taken is a later copy, which the timing model does not cover.
  const cardIdsWithCopyTaken = new Set<number>();
  if (timingContext) {
    const takenResult = await client.execute({
      sql: `SELECT DISTINCT card_id FROM pick_events
            WHERE draft_id = ? AND pick_n < ? AND card_id IN (${idPlaceholderStr})`,
      args: [params.draft_id, params.before_pick_n, ...cardIds],
    });
    for (const row of takenResult.rows) cardIdsWithCopyTaken.add(row.card_id as number);
  }

  // Step 3: Batch pick stats — get all drafts where these cards appear.
  // Both queries are restricted to stats-complete drafts (complete/playing):
  // an in-progress draft otherwise contributes an "unpicked at pool size"
  // observation for every card that simply hasn't come up yet, including
  // the very draft being ranked. statsPhaseFilter is pure, so sharing one
  // call's result between both queries would be equally correct — each gets
  // its own call here only so that each query's args stay in the order that
  // query's own placeholders expect, not because the filter itself is
  // stateful.
  const draftPhase = statsPhaseFilter("d.phase");
  const pickPhase = statsPhaseFilter("d.phase");
  const allDraftsPhase = statsPhaseFilter("d.phase");
  const bannedPhase = statsPhaseFilter("d.phase");

  const [
    draftsResult,
    picksResult,
    cubeSizesResult,
    allDraftsPhaseResult,
    bannedResult,
    draftIdsWithOptOuts,
  ] = await Promise.all([
    client.execute({
      sql: `SELECT DISTINCT d.draft_id, d.cube_snapshot_id, d.draft_date, csc.card_id
            FROM drafts d
            JOIN cube_snapshot_cards csc ON d.cube_snapshot_id = csc.cube_snapshot_id
            WHERE csc.card_id IN (${idPlaceholderStr}) AND ${draftPhase.fragment}`,
      args: [...cardIds, ...draftPhase.args],
    }),
    client.execute({
      sql: `SELECT pe.card_id, pe.draft_id, pe.pick_n, pe.seat
            FROM pick_events pe
            JOIN drafts d ON d.draft_id = pe.draft_id
            WHERE pe.card_id IN (${idPlaceholderStr}) AND ${pickPhase.fragment}
            ORDER BY pe.draft_id, pe.pick_n`,
      args: [...cardIds, ...pickPhase.args],
    }),
    client.execute({
      sql: `SELECT cube_snapshot_id, SUM(qty) as total_cards
            FROM cube_snapshot_cards
            WHERE cube_snapshot_id IN (
              SELECT DISTINCT d.cube_snapshot_id FROM drafts d
              JOIN cube_snapshot_cards csc ON d.cube_snapshot_id = csc.cube_snapshot_id
              WHERE csc.card_id IN (${idPlaceholderStr})
            )
            GROUP BY cube_snapshot_id`,
      args: cardIds,
    }),
    client.execute({
      sql: `SELECT draft_id, draft_date FROM drafts d WHERE ${allDraftsPhase.fragment}`,
      args: [...allDraftsPhase.args],
    }),
    client.execute({
      sql: `SELECT draft_id, banned_cards FROM drafts d
            WHERE d.banned_cards IS NOT NULL AND ${bannedPhase.fragment}`,
      args: [...bannedPhase.args],
    }),
    getDraftIdsWithOptOuts(client),
  ]);

  const bannedCardsByDraft = new Map<string, Set<string>>();
  for (const row of bannedResult.rows) {
    bannedCardsByDraft.set(
      row.draft_id as string,
      new Set([...parseBannedCards(row.banned_cards as string)].map(cardNameKey))
    );
  }

  // Step 4: Batch play/win stats
  const [playResult, winResult] = await Promise.all([
    client.execute({
      sql: `SELECT dc.card_id, dc.draft_id, dc.seat, dc.zone
            FROM deck_cards dc
            WHERE dc.card_id IN (${idPlaceholderStr})`,
      args: cardIds,
    }),
    client.execute({
      // See getAllCardWinStats for why the seat totals are pre-aggregated:
      // the direct `(me.seat1 = dc.seat OR me.seat2 = dc.seat)` join cannot
      // use an index and re-reads a draft's whole match set per deck-card row.
      sql: `WITH seat_totals AS (
              SELECT draft_id, seat, SUM(w) AS game_wins, SUM(l) AS game_losses
              FROM (
                SELECT draft_id, seat1 AS seat, seat1_wins AS w, seat2_wins AS l FROM match_events
                UNION ALL
                SELECT draft_id, seat2 AS seat, seat2_wins AS w, seat1_wins AS l FROM match_events
              )
              GROUP BY draft_id, seat
            )
            SELECT dc.card_id, dc.draft_id, dc.seat, st.game_wins, st.game_losses
            FROM deck_cards dc
            JOIN seat_totals st ON st.draft_id = dc.draft_id AND st.seat = dc.seat
            WHERE dc.card_id IN (${idPlaceholderStr}) AND dc.zone = 'deck'`,
      args: cardIds,
    }),
  ]);

  // Collect all draft IDs for color filtering.
  const allDraftIds = new Set<string>();
  for (const row of picksResult.rows) allDraftIds.add(row.draft_id as string);
  for (const row of playResult.rows) allDraftIds.add(row.draft_id as string);
  for (const row of winResult.rows) allDraftIds.add(row.draft_id as string);

  // If deck_colors is set, get matching seats across all relevant drafts
  let matchingSeats: Set<string> | null = null;
  if (params.deck_colors) {
    matchingSeats = await getSeatsMatchingColors(client, [...allDraftIds], params.deck_colors);
  }

  // Build lookup structures for pick stats
  const cubeSizes = new Map<number, number>();
  for (const row of cubeSizesResult.rows) {
    cubeSizes.set(row.cube_snapshot_id as number, row.total_cards as number);
  }

  // Map: cardId -> draftId -> { cubeSnapshotId, draftDate }, where card was in pool
  const cardDrafts = new Map<number, Map<string, { cubeSnapshotId: number; draftDate: string }>>();
  for (const row of draftsResult.rows) {
    const cardId = row.card_id as number;
    const draftId = row.draft_id as string;
    const draftDate = row.draft_date as string;
    if (!cardDrafts.has(cardId)) cardDrafts.set(cardId, new Map());
    cardDrafts.get(cardId)!.set(draftId, {
      cubeSnapshotId: row.cube_snapshot_id as number,
      draftDate,
    });
  }

  // Session ordinals span every stats-phase draft, not just those whose cube
  // held one of the ranked cards. A card that sat out a session must keep the
  // real gap on either side of it, and the gap is a fact about the drafting
  // history rather than about this query's filters.
  const sessionsAgo = sessionsAgoByDraft(
    allDraftsPhaseResult.rows.map((row) => ({
      draftId: row.draft_id as string,
      draftDate: row.draft_date as string,
    }))
  );

  // Map: cardId -> draftId -> pick positions
  const cardPicks = new Map<number, Map<string, number[]>>();
  for (const row of picksResult.rows) {
    const cardId = row.card_id as number;
    const draftId = row.draft_id as string;
    const pickN = row.pick_n as number;
    if (!cardPicks.has(cardId)) cardPicks.set(cardId, new Map());
    const byDraft = cardPicks.get(cardId)!;
    if (!byDraft.has(draftId)) byDraft.set(draftId, []);
    byDraft.get(draftId)!.push(pickN);
  }

  // Aggregate play stats per card, skipping non-matching seats
  // When deck_colors is set, also compute overall stats as fallback for sparse archetypes
  const cardPlayStats = new Map<number, { maindecked: number; total: number }>();
  const cardPlayStatsOverall = new Map<number, { maindecked: number; total: number }>();
  for (const row of playResult.rows) {
    const cardId = row.card_id as number;
    const draftId = row.draft_id as string;
    const seat = row.seat as number;
    const seatKey = `${draftId}:${seat}`;

    // Overall stats (always computed when filtering)
    if (matchingSeats) {
      if (!cardPlayStatsOverall.has(cardId))
        cardPlayStatsOverall.set(cardId, { maindecked: 0, total: 0 });
      const overall = cardPlayStatsOverall.get(cardId)!;
      overall.total++;
      if ((row.zone as string) === "deck") overall.maindecked++;
    }

    // Filtered stats
    if (matchingSeats && !matchingSeats.has(seatKey)) continue;
    if (!cardPlayStats.has(cardId)) cardPlayStats.set(cardId, { maindecked: 0, total: 0 });
    const stats = cardPlayStats.get(cardId)!;
    stats.total++;
    if ((row.zone as string) === "deck") stats.maindecked++;
  }

  // Aggregate win stats per card, skipping non-matching seats
  const cardWinStats = new Map<number, { wins: number; losses: number; seats: number }>();
  const cardWinStatsOverall = new Map<number, { wins: number; losses: number; seats: number }>();
  for (const row of winResult.rows) {
    const cardId = row.card_id as number;
    const draftId = row.draft_id as string;
    const seat = row.seat as number;
    const seatKey = `${draftId}:${seat}`;

    // Overall stats (always computed when filtering)
    if (matchingSeats) {
      if (!cardWinStatsOverall.has(cardId))
        cardWinStatsOverall.set(cardId, { wins: 0, losses: 0, seats: 0 });
      const overall = cardWinStatsOverall.get(cardId)!;
      overall.wins += row.game_wins as number;
      overall.losses += row.game_losses as number;
      overall.seats++;
    }

    // Filtered stats
    if (matchingSeats && !matchingSeats.has(seatKey)) continue;
    if (!cardWinStats.has(cardId)) cardWinStats.set(cardId, { wins: 0, losses: 0, seats: 0 });
    const stats = cardWinStats.get(cardId)!;
    stats.wins += row.game_wins as number;
    stats.losses += row.game_losses as number;
    stats.seats++;
  }

  // Step 5: Compute per-card stats
  const rankedCards: RankedCard[] = [];

  for (const cardName of cardNames) {
    const cardId = nameToId.get(cardName);
    if (cardId === undefined) continue;

    // Pick stats: weighted score over every draft the card was in the pool for
    const drafts = cardDrafts.get(cardId) ?? new Map();
    const picks = cardPicks.get(cardId) ?? new Map();
    const observations: DraftObservation[] = [];
    let timesPicked = 0;

    for (const [draftId, { cubeSnapshotId }] of drafts) {
      if (bannedCardsByDraft.get(draftId)?.has(cardNameKey(cardName))) continue;

      const draftPicks = picks.get(draftId) ?? [];
      timesPicked += draftPicks.length;

      // An opted-out seat's picks are not stored, so an untaken card here may
      // have been taken by that seat.
      if (draftPicks.length === 0 && draftIdsWithOptOuts.has(draftId)) continue;

      observations.push({
        sessionsAgo: sessionsAgo.get(draftId)!,
        pickPositions: draftPicks,
        poolSize: cubeSizes.get(cubeSnapshotId) || DEFAULT_POOL_SIZE,
      });
    }

    const geomean = observations.length > 0 ? Math.round(pickScore(observations) * 10) / 10 : 0;

    // Play stats — use filtered when available, fall back to overall
    const play = cardPlayStats.get(cardId);
    const playOverall = cardPlayStatsOverall.get(cardId);
    let playRate: number | null = null;
    let playFiltered = false;

    if (play && play.total > 0) {
      playRate = round3(play.maindecked / play.total);
      playFiltered = !!matchingSeats;
    } else if (matchingSeats && playOverall && playOverall.total > 0) {
      playRate = round3(playOverall.maindecked / playOverall.total);
      playFiltered = false;
    }

    // Win stats — use filtered when available, fall back to overall
    const win = cardWinStats.get(cardId);
    const winOverall = cardWinStatsOverall.get(cardId);
    let winRate: number | null = null;
    let winRateCi: { lower: number; center: number; upper: number } | null = null;
    let lowSample = false;
    let winFiltered = false;

    if (win && win.wins + win.losses > 0) {
      const total = win.wins + win.losses;
      winRate = round3(win.wins / total);
      winRateCi = wilsonInterval(win.wins, total);
      lowSample = win.seats < MIN_SAMPLE_SIZE;
      winFiltered = !!matchingSeats;
    } else if (matchingSeats && winOverall && winOverall.wins + winOverall.losses > 0) {
      const total = winOverall.wins + winOverall.losses;
      winRate = round3(winOverall.wins / total);
      winRateCi = wilsonInterval(winOverall.wins, total);
      lowSample = winOverall.seats < MIN_SAMPLE_SIZE;
      winFiltered = false;
    }

    const rankedCard: RankedCard = {
      card_name: cardName,
      geomean_pick: geomean,
      drafts_in_pool: drafts.size,
      times_picked: timesPicked,
      play_rate: playRate,
      play_rate_filtered: playFiltered,
      win_rate: winRate,
      win_rate_ci: winRateCi,
      low_sample: lowSample,
      win_rate_filtered: winFiltered,
    };

    if (timingContext) {
      const timing = timingContext.timingByKey.get(cardNameKey(cardName));
      const gone =
        timing && !cardIdsWithCopyTaken.has(cardId)
          ? goneByNextPick({
              pick: timingContext.timingPick ?? params.before_pick_n,
              picksUntilNextTurn: timingContext.picksUntilNextTurn,
              geomean: timing.geomean,
              sigma: timing.sigma,
              overdueHazard: timingContext.overdueHazard,
            })
          : null;
      rankedCard.usual_range = timing?.range
        ? clipRange(timing.range, timingContext.totalPicks)
        : null;
      rankedCard.gone_by_next_pick = gone?.probability ?? null;
      rankedCard.overdue = gone?.overdue ?? null;
    }

    rankedCards.push(rankedCard);
  }

  // Sort
  rankedCards.sort((a, b) => {
    if (sortBy === "gone_by_next_pick") {
      // Likeliest to be gone first, nulls (and rows computed without timing)
      // last. Overdue cards share one rate, so ties are common: the card
      // usually taken earlier comes first, and a card with no score last.
      const aGone = a.gone_by_next_pick ?? null;
      const bGone = b.gone_by_next_pick ?? null;
      if (aGone === null && bGone === null) return a.geomean_pick - b.geomean_pick;
      if (aGone === null) return 1;
      if (bGone === null) return -1;
      if (aGone !== bGone) return bGone - aGone;
      if (a.geomean_pick === 0 || b.geomean_pick === 0) {
        return (a.geomean_pick === 0 ? 1 : 0) - (b.geomean_pick === 0 ? 1 : 0);
      }
      return a.geomean_pick - b.geomean_pick;
    }
    if (sortBy === "win_rate") {
      // Higher win rate first, nulls last
      if (a.win_rate === null && b.win_rate === null) return a.geomean_pick - b.geomean_pick;
      if (a.win_rate === null) return 1;
      if (b.win_rate === null) return -1;
      return b.win_rate - a.win_rate;
    }
    if (sortBy === "play_rate") {
      if (a.play_rate === null && b.play_rate === null) return a.geomean_pick - b.geomean_pick;
      if (a.play_rate === null) return 1;
      if (b.play_rate === null) return -1;
      return b.play_rate - a.play_rate;
    }
    // Default: geomean_pick (lower = better)
    return a.geomean_pick - b.geomean_pick;
  });

  const result: RankAvailableCardsResult = {
    draft_id: params.draft_id,
    before_pick_n: params.before_pick_n,
    total_available: available.cards.length,
    cards: rankedCards.slice(0, limit),
  };
  if (timingContext) {
    result.timing_pick = timingContext.timingPick;
    result.horizon = timingContext.horizon;
  }
  return result;
}
