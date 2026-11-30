import type { Client } from "@libsql/client";
import { statsPhaseFilter } from "../../../src/core/draftPhases";
import { isFrontFaceLand } from "../../../src/core/cardTypes";
import { inferSeatColors, parseScryfallJson } from "../../../src/core/db/queries/helpers";

export interface DeckOutcome {
  draftId: string;
  seat: number;
  /** Inferred deck colors, e.g. "UB". */
  label: string;
  wins: number;
  losses: number;
  cards: { name: string; qty: number; colorIdentity: string[]; isLand: boolean }[];
}

/**
 * Every stored maindeck of a stats-phase draft with the games its seat won
 * and lost. Seats with no stored deck (an opted-out seat's is never written)
 * simply do not appear. Three queries, however many drafts.
 */
export async function loadDeckOutcomes(client: Client): Promise<DeckOutcome[]> {
  const phaseFilter = statsPhaseFilter("phase");
  const statsDraftIds = `SELECT draft_id FROM drafts WHERE ${phaseFilter.fragment}`;

  const [deckResult, matchResult] = await Promise.all([
    client.execute({
      sql: `SELECT dc.draft_id, dc.seat, dc.qty, c.name, c.scryfall_json
            FROM deck_cards dc
            JOIN cards c ON c.card_id = dc.card_id
            WHERE dc.zone = 'deck' AND dc.draft_id IN (${statsDraftIds})`,
      args: phaseFilter.args,
    }),
    client.execute({
      sql: `SELECT draft_id, seat1, seat2, seat1_wins, seat2_wins
            FROM match_events WHERE draft_id IN (${statsDraftIds})`,
      args: phaseFilter.args,
    }),
  ]);
  const decklistDraftIds = [...new Set(deckResult.rows.map((row) => row.draft_id as string))];
  const labels = await inferSeatColors(client, decklistDraftIds);

  const record = new Map<string, { wins: number; losses: number }>();
  const addGames = (draftId: string, seat: number, wins: number, losses: number) => {
    const key = `${draftId}:${seat}`;
    const entry = record.get(key) ?? { wins: 0, losses: 0 };
    entry.wins += wins;
    entry.losses += losses;
    record.set(key, entry);
  };
  for (const row of matchResult.rows) {
    const draftId = row.draft_id as string;
    const seat1Wins = Number(row.seat1_wins);
    const seat2Wins = Number(row.seat2_wins);
    addGames(draftId, Number(row.seat1), seat1Wins, seat2Wins);
    addGames(draftId, Number(row.seat2), seat2Wins, seat1Wins);
  }

  const decks = new Map<string, DeckOutcome>();
  for (const row of deckResult.rows) {
    const draftId = row.draft_id as string;
    const seat = Number(row.seat);
    const key = `${draftId}:${seat}`;
    if (!decks.has(key)) {
      const games = record.get(key) ?? { wins: 0, losses: 0 };
      decks.set(key, {
        draftId,
        seat,
        label: labels.get(key) ?? "",
        wins: games.wins,
        losses: games.losses,
        cards: [],
      });
    }
    const scryfall = parseScryfallJson(row.scryfall_json as string | null);
    decks.get(key)!.cards.push({
      name: row.name as string,
      qty: Number(row.qty),
      colorIdentity: scryfall?.color_identity ?? [],
      isLand: isFrontFaceLand(scryfall?.type_line ?? ""),
    });
  }
  return [...decks.values()];
}
