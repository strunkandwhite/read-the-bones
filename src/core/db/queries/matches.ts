/**
 * Match result queries for live drafts.
 */

import type { Client } from "@libsql/client";

export interface SeatRecord {
  matchWins: number;
  matchLosses: number;
  gameWins: number;
  gameLosses: number;
}

/**
 * Aggregate match results from raw match_events rows into per-seat records.
 *
 * Each row must have draft_id, seat1, seat2, seat1_wins, seat2_wins columns.
 * Returns a Map keyed by "draftId:seat" with cumulative match/game win/loss counts.
 */
export function aggregateMatchRecords(
  rows: Array<Record<string, unknown>>
): Map<string, SeatRecord> {
  const seatRecords = new Map<string, SeatRecord>();

  for (const row of rows) {
    const draftId = row.draft_id as string;
    const seat1 = row.seat1 as number;
    const seat2 = row.seat2 as number;
    const s1Wins = row.seat1_wins as number;
    const s2Wins = row.seat2_wins as number;

    for (const seat of [seat1, seat2]) {
      const key = `${draftId}:${seat}`;
      if (!seatRecords.has(key)) {
        seatRecords.set(key, { matchWins: 0, matchLosses: 0, gameWins: 0, gameLosses: 0 });
      }
      const rec = seatRecords.get(key)!;
      if (seat === seat1) {
        rec.gameWins += s1Wins;
        rec.gameLosses += s2Wins;
        if (s1Wins > s2Wins) rec.matchWins++;
        else if (s2Wins > s1Wins) rec.matchLosses++;
      } else {
        rec.gameWins += s2Wins;
        rec.gameLosses += s1Wins;
        if (s2Wins > s1Wins) rec.matchWins++;
        else if (s1Wins > s2Wins) rec.matchLosses++;
      }
    }
  }

  return seatRecords;
}

/**
 * Get the number of reported matches for a draft.
 */
export async function getMatchCount(client: Client, draftId: string): Promise<number> {
  const result = await client.execute({
    sql: "SELECT COUNT(*) as cnt FROM match_events WHERE draft_id = ?",
    args: [draftId],
  });
  return result.rows[0].cnt as number;
}

export interface Tiebreakers {
  omwPct: number;
  ogwPct: number;
}

/**
 * Compute WotC Swiss tiebreakers (OMW% and OGW%) for all seats.
 *
 * OMW% = average of each opponent's match win percentage (floored at 1/3).
 * OGW% = average of each opponent's game win percentage (floored at 1/3).
 */
export function computeTiebreakers(
  stats: Map<number, SeatRecord>,
  matches: Array<{ seat1: number; seat2: number; seat1Wins: number; seat2Wins: number }>
): Map<number, Tiebreakers> {
  const result = new Map<number, Tiebreakers>();
  if (matches.length === 0) return result;

  // Build opponent adjacency: seat → set of opponent seats
  const opponents = new Map<number, Set<number>>();
  for (const m of matches) {
    if (!opponents.has(m.seat1)) opponents.set(m.seat1, new Set());
    if (!opponents.has(m.seat2)) opponents.set(m.seat2, new Set());
    opponents.get(m.seat1)!.add(m.seat2);
    opponents.get(m.seat2)!.add(m.seat1);
  }

  const FLOOR = 1 / 3;

  for (const [seat, opps] of opponents) {
    let omwSum = 0;
    let ogwSum = 0;
    let count = 0;

    for (const opp of opps) {
      const oppRec = stats.get(opp);
      if (!oppRec) continue;

      const totalMatches = oppRec.matchWins + oppRec.matchLosses;
      const mwr = totalMatches > 0 ? oppRec.matchWins / totalMatches : 0;
      omwSum += Math.max(mwr, FLOOR);

      const totalGames = oppRec.gameWins + oppRec.gameLosses;
      const gwr = totalGames > 0 ? oppRec.gameWins / totalGames : 0;
      ogwSum += Math.max(gwr, FLOOR);

      count++;
    }

    if (count > 0) {
      result.set(seat, {
        omwPct: omwSum / count,
        ogwPct: ogwSum / count,
      });
    }
  }

  return result;
}

/**
 * Determine the head-to-head winner between two seats.
 * Returns the winning seat, or null if the pair has no reported match
 * or their match was a draw.
 */
export function getHeadToHeadWinner(
  matches: Array<{ seat1: number; seat2: number; seat1Wins: number; seat2Wins: number }>,
  seatA: number,
  seatB: number
): number | null {
  for (const m of matches) {
    const isPair =
      (m.seat1 === seatA && m.seat2 === seatB) || (m.seat1 === seatB && m.seat2 === seatA);
    if (!isPair) continue;
    if (m.seat1Wins > m.seat2Wins) return m.seat1;
    if (m.seat2Wins > m.seat1Wins) return m.seat2;
    return null;
  }
  return null;
}

export interface StandingsEntry {
  seat: number;
  matchWins: number;
  matchLosses: number;
  gameWins: number;
  gameLosses: number;
  omwPct: number | null;
  ogwPct: number | null;
}

export interface MatchRecord {
  seat1: number;
  seat2: number;
  seat1Wins: number;
  seat2Wins: number;
}

export interface StandingsResult {
  standings: StandingsEntry[];
  matches: MatchRecord[];
}

/**
 * Compute one draft's standings from its raw match_events rows.
 *
 * Rows must all belong to the same draft. Pass numSeats to also list seats
 * that have not played yet. Seats still tied after every tiebreaker keep row
 * order, so callers should order rows by seat1, seat2.
 */
export function computeStandings(
  rows: Array<Record<string, unknown>>,
  numSeats?: number
): StandingsResult {
  const matches: MatchRecord[] = rows.map((row) => ({
    seat1: row.seat1 as number,
    seat2: row.seat2 as number,
    seat1Wins: row.seat1_wins as number,
    seat2Wins: row.seat2_wins as number,
  }));

  // Aggregate stats per seat using shared helper
  const aggregated = aggregateMatchRecords(rows);
  const stats = new Map<
    number,
    { matchWins: number; matchLosses: number; gameWins: number; gameLosses: number }
  >();
  for (const [key, rec] of aggregated) {
    const seat = Number(key.split(":")[1]);
    stats.set(seat, rec);
  }

  // Compute tiebreakers (OMW%, OGW%)
  const tiebreakers = computeTiebreakers(stats, matches);

  // Convert to array and sort.
  const entries: StandingsEntry[] = [];
  const seatsInStandings = new Set<number>();

  for (const [seat, s] of stats) {
    seatsInStandings.add(seat);
    const tb = tiebreakers.get(seat);
    entries.push({
      seat,
      matchWins: s.matchWins,
      matchLosses: s.matchLosses,
      gameWins: s.gameWins,
      gameLosses: s.gameLosses,
      omwPct: tb?.omwPct ?? null,
      ogwPct: tb?.ogwPct ?? null,
    });
  }

  // Quantize a tiebreaker percentage for comparison, treating null as
  // sorting last. OMW%/OGW% are averages of small fractions, so values that
  // genuinely differ do so by far more than 1e-12 — but float summation
  // order can leave ~1e-16 noise between values that are equal in exact
  // arithmetic (e.g. two seats whose opponent sets differ only by swapping
  // opponents with identical records). Rounding before comparing lets such
  // values tie so the next tiebreaker decides.
  const quantizePct = (pct: number | null): number => (pct === null ? -1 : Math.round(pct * 1e12));

  // Sort: match wins DESC → OMW% DESC (nulls last) → OGW% DESC (nulls last)
  entries.sort((a, b) => {
    if (b.matchWins !== a.matchWins) return b.matchWins - a.matchWins;
    const aOmw = quantizePct(a.omwPct);
    const bOmw = quantizePct(b.omwPct);
    if (bOmw !== aOmw) return bOmw - aOmw;
    const aOgw = quantizePct(a.ogwPct);
    const bOgw = quantizePct(b.ogwPct);
    return bOgw - aOgw;
  });

  // Final tiebreaker: when exactly two seats remain tied after OGW% and one
  // beat the other, the head-to-head winner ranks higher. Groups of three or
  // more keep their sorted order — pairwise results there can be cyclic, so
  // head-to-head is ill-defined.
  for (let i = 0; i < entries.length;) {
    let groupEnd = i + 1;
    while (
      groupEnd < entries.length &&
      entries[groupEnd].matchWins === entries[i].matchWins &&
      quantizePct(entries[groupEnd].omwPct) === quantizePct(entries[i].omwPct) &&
      quantizePct(entries[groupEnd].ogwPct) === quantizePct(entries[i].ogwPct)
    ) {
      groupEnd++;
    }
    if (groupEnd - i === 2) {
      const winner = getHeadToHeadWinner(matches, entries[i].seat, entries[i + 1].seat);
      if (winner === entries[i + 1].seat) {
        [entries[i], entries[i + 1]] = [entries[i + 1], entries[i]];
      }
    }
    i = groupEnd;
  }

  // Append seats with no matches (if numSeats provided)
  if (numSeats != null) {
    for (let seat = 1; seat <= numSeats; seat++) {
      if (!seatsInStandings.has(seat)) {
        entries.push({
          seat,
          matchWins: 0,
          matchLosses: 0,
          gameWins: 0,
          gameLosses: 0,
          omwPct: null,
          ogwPct: null,
        });
      }
    }
  }

  return {
    standings: entries,
    matches,
  };
}

/**
 * Report (or update) a match result between two seats.
 * Uses INSERT OR REPLACE to allow corrections.
 * seat1 must be less than seat2 (caller normalizes).
 */
export async function reportMatchResult(
  client: Client,
  draftId: string,
  seat1: number,
  seat2: number,
  seat1Wins: number,
  seat2Wins: number,
  reportedBySeat: number
): Promise<void> {
  await client.execute({
    sql: `INSERT OR REPLACE INTO match_events (draft_id, seat1, seat2, seat1_wins, seat2_wins, reported_by_seat)
          VALUES (?, ?, ?, ?, ?, ?)`,
    args: [draftId, seat1, seat2, seat1Wins, seat2Wins, reportedBySeat],
  });
}

/**
 * Delete a reported match result between two seats.
 * seat1 must be less than seat2 (caller normalizes).
 *
 * Returns true when a row was removed, false when the pairing had no result —
 * concurrent deletes from two devices make "already gone" an expected outcome
 * rather than an error.
 */
export async function deleteMatchResult(
  client: Client,
  draftId: string,
  seat1: number,
  seat2: number
): Promise<boolean> {
  const result = await client.execute({
    sql: "DELETE FROM match_events WHERE draft_id = ? AND seat1 = ? AND seat2 = ?",
    args: [draftId, seat1, seat2],
  });
  return result.rowsAffected > 0;
}
