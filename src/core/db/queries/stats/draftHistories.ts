/**
 * Bulk loader for stats-phase draft histories: everything the pick-timing
 * model needs to know about each draft, in a fixed number of queries.
 */

import type { Client } from "@libsql/client";
import { statsPhaseFilter } from "../../../draftPhases";
import { cardNameKey } from "../../../cardNames";
import { isFrontFaceLand } from "../../../cardTypes";
import { getTotalPicks } from "../../../snakeDraft";
import { DEFAULT_POOL_SIZE } from "../../../types";
import { parseBannedCards, parseScryfallJson } from "../helpers";

export interface DraftHistory {
  draftId: string;
  draftDate: string;
  numSeats: number;
  picksPerPlayer: number;
  doublePickAfterRound: number | null;
  totalPicks: number;
  /** Cards in the cube snapshot, as Pick Score uses it. */
  poolSize: number;
  /** Card name → qty. */
  pool: Map<string, number>;
  /** cardNameKey of each banned card. */
  bannedCardKeys: Set<string>;
  optedOutSeats: Set<number>;
  /** Ascending pickN. */
  picks: { pickN: number; seat: number; cardName: string }[];
}

interface SnapshotPool {
  pool: Map<string, number>;
  poolSize: number;
}

/** Load every stats-phase draft with its pool, picks, bans and opt-outs. */
export async function loadDraftHistories(
  client: Client
): Promise<{ drafts: DraftHistory[]; landNames: Set<string> }> {
  const phaseFilter = statsPhaseFilter("phase");
  const statsDraftIds = `SELECT draft_id FROM drafts WHERE ${phaseFilter.fragment}`;
  const statsSnapshotIds = `SELECT cube_snapshot_id FROM drafts WHERE ${phaseFilter.fragment}`;

  const [draftsResult, poolResult, picksResult, optOutsResult] = await Promise.all([
    client.execute({
      sql: `SELECT draft_id, draft_date, num_seats, picks_per_player,
                   double_pick_after_round, banned_cards, cube_snapshot_id
            FROM drafts WHERE ${phaseFilter.fragment}
            ORDER BY draft_id`,
      args: phaseFilter.args,
    }),
    client.execute({
      sql: `SELECT csc.cube_snapshot_id, csc.qty, c.name, c.scryfall_json
            FROM cube_snapshot_cards csc
            JOIN cards c ON c.card_id = csc.card_id
            WHERE csc.cube_snapshot_id IN (${statsSnapshotIds})`,
      args: phaseFilter.args,
    }),
    client.execute({
      sql: `SELECT pe.draft_id, pe.pick_n, pe.seat, c.name
            FROM pick_events pe
            JOIN cards c ON c.card_id = pe.card_id
            WHERE pe.draft_id IN (${statsDraftIds})
            ORDER BY pe.draft_id, pe.pick_n`,
      args: phaseFilter.args,
    }),
    client.execute({
      sql: `SELECT draft_id, seat FROM privacy_opt_outs
            WHERE draft_id IN (${statsDraftIds})`,
      args: phaseFilter.args,
    }),
  ]);

  const landNames = new Set<string>();
  const snapshotPools = new Map<number, SnapshotPool>();
  for (const row of poolResult.rows) {
    const snapshotId = row.cube_snapshot_id as number;
    const name = row.name as string;
    const qty = row.qty as number;
    if (!snapshotPools.has(snapshotId)) {
      snapshotPools.set(snapshotId, { pool: new Map(), poolSize: 0 });
    }
    const snapshotPool = snapshotPools.get(snapshotId)!;
    snapshotPool.pool.set(name, (snapshotPool.pool.get(name) ?? 0) + qty);
    snapshotPool.poolSize += qty;

    if (!landNames.has(name)) {
      const scryfall = parseScryfallJson(row.scryfall_json as string | null);
      if (isFrontFaceLand(scryfall?.type_line ?? "")) landNames.add(name);
    }
  }

  const picksByDraft = new Map<string, DraftHistory["picks"]>();
  for (const row of picksResult.rows) {
    const draftId = row.draft_id as string;
    if (!picksByDraft.has(draftId)) picksByDraft.set(draftId, []);
    picksByDraft.get(draftId)!.push({
      pickN: row.pick_n as number,
      seat: row.seat as number,
      cardName: row.name as string,
    });
  }

  const optedOutByDraft = new Map<string, Set<number>>();
  for (const row of optOutsResult.rows) {
    const draftId = row.draft_id as string;
    if (!optedOutByDraft.has(draftId)) optedOutByDraft.set(draftId, new Set());
    optedOutByDraft.get(draftId)!.add(row.seat as number);
  }

  const drafts = draftsResult.rows.map((row): DraftHistory => {
    const draftId = row.draft_id as string;
    const numSeats = row.num_seats as number;
    const picks = picksByDraft.get(draftId) ?? [];
    const snapshotPool = snapshotPools.get(row.cube_snapshot_id as number);

    const storedPicksPerPlayer = row.picks_per_player as number | null;
    const highestPickN = picks.length > 0 ? picks[picks.length - 1].pickN : 0;
    const picksPerPlayer = storedPicksPerPlayer ?? Math.ceil(highestPickN / numSeats);

    const bannedCardKeys = new Set(
      [...parseBannedCards(row.banned_cards as string | null)].map(cardNameKey)
    );

    return {
      draftId,
      draftDate: row.draft_date as string,
      numSeats,
      picksPerPlayer,
      doublePickAfterRound: row.double_pick_after_round as number | null,
      totalPicks: getTotalPicks(numSeats, picksPerPlayer),
      poolSize: snapshotPool?.poolSize || DEFAULT_POOL_SIZE,
      pool: snapshotPool?.pool ?? new Map(),
      bannedCardKeys,
      optedOutSeats: optedOutByDraft.get(draftId) ?? new Set(),
      picks,
    };
  });

  return { drafts, landNames };
}
