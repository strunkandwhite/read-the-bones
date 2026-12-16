/**
 * Season queries. A season is every draft that shares a draft date.
 */

import type { Client } from "@libsql/client";
import { computeStandings, type MatchRecord, type StandingsEntry } from "./matches";

export interface SeasonPod {
  draftId: string;
  name: string;
  phase: string;
  numSeats: number;
  /** Matches in a full round robin. */
  totalMatches: number;
  /** Display names by seat. Seats without one are absent. */
  seatNames: Record<string, string>;
  /** Opted-out seats: they have a record but no stored picks. */
  redactedSeats: number[];
  standings: StandingsEntry[];
  matches: MatchRecord[];
}

export interface SeasonResult {
  date: string;
  /** Every season's date, newest first. */
  dates: string[];
  pods: SeasonPod[];
}

type Row = Record<string, unknown>;

function groupByDraft(rows: Row[]): Map<string, Row[]> {
  const rowsByDraft = new Map<string, Row[]>();
  for (const row of rows) {
    const draftId = row.draft_id as string;
    const draftRows = rowsByDraft.get(draftId);
    if (draftRows) draftRows.push(row);
    else rowsByDraft.set(draftId, [row]);
  }
  return rowsByDraft;
}

/**
 * Get every pod in a season with its results.
 *
 * @param date A draft date (YYYY-MM-DD), or "latest" for the newest season.
 * @returns null when no draft ran on that date.
 */
export async function getSeason(client: Client, date: string): Promise<SeasonResult | null> {
  const datesResult = await client.execute(
    `SELECT DISTINCT draft_date FROM drafts ORDER BY draft_date DESC`
  );
  const dates = datesResult.rows.map((row) => row.draft_date as string);
  const seasonDate = date === "latest" ? dates[0] : date;
  if (!seasonDate || !dates.includes(seasonDate)) return null;

  const seasonDrafts = `draft_id IN (SELECT draft_id FROM drafts WHERE draft_date = ?)`;
  const [draftsResult, matchesResult, optOutsResult, namesResult] = await Promise.all([
    client.execute({
      sql: `SELECT draft_id, draft_name, phase, num_seats
            FROM drafts WHERE draft_date = ? ORDER BY draft_name`,
      args: [seasonDate],
    }),
    client.execute({
      sql: `SELECT draft_id, seat1, seat2, seat1_wins, seat2_wins
            FROM match_events WHERE ${seasonDrafts}
            ORDER BY draft_id, seat1, seat2`,
      args: [seasonDate],
    }),
    client.execute({
      sql: `SELECT draft_id, seat FROM privacy_opt_outs WHERE ${seasonDrafts} ORDER BY seat`,
      args: [seasonDate],
    }),
    client.execute({
      sql: `SELECT draft_id, seat, display_name FROM seat_tokens
            WHERE ${seasonDrafts} AND COALESCE(display_name, '') != ''`,
      args: [seasonDate],
    }),
  ]);

  const matchesByDraft = groupByDraft(matchesResult.rows);
  const optOutsByDraft = groupByDraft(optOutsResult.rows);
  const namesByDraft = groupByDraft(namesResult.rows);

  const pods = draftsResult.rows.map((draft): SeasonPod => {
    const draftId = draft.draft_id as string;
    const numSeats = draft.num_seats as number;
    const seatNames = Object.fromEntries(
      (namesByDraft.get(draftId) ?? []).map((row) => [String(row.seat), row.display_name as string])
    );

    return {
      draftId,
      name: draft.draft_name as string,
      phase: draft.phase as string,
      numSeats,
      totalMatches: (numSeats * (numSeats - 1)) / 2,
      seatNames,
      redactedSeats: (optOutsByDraft.get(draftId) ?? []).map((row) => row.seat as number),
      ...computeStandings(matchesByDraft.get(draftId) ?? [], numSeats),
    };
  });

  return { date: seasonDate, dates, pods };
}
