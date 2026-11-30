/**
 * Pick-timing table: loads the stats-phase draft histories and fits the
 * per-card timing model (src/core/timingTable.ts), memoized on the drafts'
 * synced data.
 *
 * Model reference: docs/superpowers/specs/2026-11-30-pick-timing-board-design.md
 */

import type { Client } from "@libsql/client";
import { getClient } from "../../client";
import { statsPhaseFilter } from "../../../draftPhases";
import { DEFAULT_TOTAL_PICKS, clipRange } from "../../../pickTiming";
import { buildTimingTable, type TimingTable } from "../../../timingTable";
import { computeIngestionHash } from "../../sync/domains";
import { loadDraftHistories } from "./draftHistories";

export interface TimingCard {
  card_name: string;
  /** Rounded to 0.1. */
  geomean: number;
  sigma: number;
  /** The card's own 10th-90th percentile against DEFAULT_TOTAL_PICKS; null under five positions. */
  usual_range: { low: number; high: number } | null;
}

export interface TimingTableResult {
  cards: TimingCard[];
  model: { pooledSigma: number; overdueHazard: number };
}

interface TimingComputation {
  table: TimingTable;
  result: TimingTableResult;
}

// Module-level memo keyed by the ingestion hash of the stats-phase drafts'
// domain hashes — the table only changes when a draft's synced data does.
let timingCache: { key: string; computation: TimingComputation } | null = null;
let timingPending: { key: string; promise: Promise<TimingComputation> } | null = null;

/** @public Test hook: clears the module-level timing memo. */
export function _resetTimingCache(): void {
  timingCache = null;
  timingPending = null;
}

function roundToTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function toResult(table: TimingTable): TimingTableResult {
  const cards: TimingCard[] = [...table.cards.entries()]
    .sort(([nameA], [nameB]) => nameA.localeCompare(nameB))
    .map(([cardName, { geomean, sigma, range }]) => ({
      card_name: cardName,
      geomean: roundToTenth(geomean),
      sigma,
      usual_range: range && clipRange(range, DEFAULT_TOTAL_PICKS),
    }));
  return {
    cards,
    model: { pooledSigma: table.pooledSigma, overdueHazard: table.overdueHazard },
  };
}

async function computeTiming(client: Client): Promise<TimingComputation> {
  const { drafts, landNames } = await loadDraftHistories(client);
  const table = buildTimingTable(drafts, landNames);
  return { table, result: toResult(table) };
}

async function resolveTiming(): Promise<TimingComputation> {
  const client = await getClient();
  const phaseFilter = statsPhaseFilter("phase");
  const draftsResult = await client.execute({
    sql: `SELECT draft_id, draft_date, pool_hash, picks_hash, matches_hash
          FROM drafts WHERE ${phaseFilter.fragment} ORDER BY draft_id`,
    args: phaseFilter.args,
  });

  // Session ordinals derive from draft_date, which computeIngestionHash does
  // not cover; rows are ordered by draft_id so the join is deterministic.
  const datesFingerprint = draftsResult.rows
    .map((row) => `${row.draft_id}:${row.draft_date}`)
    .join(",");
  const cacheKey = `${computeIngestionHash(
    draftsResult.rows as unknown as Array<{
      pool_hash: unknown;
      picks_hash: unknown;
      matches_hash: unknown;
    }>
  )}|${datesFingerprint}`;

  if (timingCache?.key === cacheKey) return timingCache.computation;
  // Share one in-flight computation between concurrent cold callers.
  if (timingPending?.key === cacheKey) return timingPending.promise;

  const computation = computeTiming(client);
  timingPending = { key: cacheKey, promise: computation };
  try {
    const resolved = await computation;
    timingCache = { key: cacheKey, computation: resolved };
    return resolved;
  } finally {
    timingPending = null;
  }
}

/** The timing table as served to local tooling: rounded, sorted by name. */
export async function getTimingTable(): Promise<TimingTableResult> {
  return (await resolveTiming()).result;
}

/** Unrounded table for server-side callers. */
export async function getTimingModel(): Promise<TimingTable> {
  return (await resolveTiming()).table;
}
