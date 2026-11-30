/**
 * Card partners: the cards most often maindecked alongside each card, from
 * one deck per (draft, seat) across stats-phase drafts. Opted-out seats have
 * no stored deck, so they contribute nothing and nothing here can rebuild one.
 */

import type { Client } from "@libsql/client";
import { getClient } from "../client";
import { parseScryfallJson, inferSeatColors } from "./helpers";
import { statsPhaseFilter } from "../../draftPhases";
import { isFrontFaceLand } from "../../cardTypes";
import { cardNameKey } from "../../cardNames";
import { computePartners, type PartnerDeck, type PartnerEntry } from "../../partners";

export type { PartnerEntry };

// Keyed by the stats-phase drafts' deck hashes — the same per-seat decklist
// content hash winStats.ts fingerprints. Joining drafts means a draft moving
// into a stats phase also invalidates the memo.
let partnersCache: { key: string; table: Map<string, PartnerEntry[]> } | null = null;
let partnersPending: { key: string; promise: Promise<Map<string, PartnerEntry[]>> } | null = null;

/** @public Test hook: clears the module-level partners memo. */
export function _resetPartnersCache(): void {
  partnersCache = null;
  partnersPending = null;
}

async function computeFingerprint(client: Client): Promise<string> {
  const phaseFilter = statsPhaseFilter("d.phase");
  const result = await client.execute({
    sql: `SELECT dh.draft_id, dh.seat, dh.hash
          FROM deck_hashes dh
          JOIN drafts d ON d.draft_id = dh.draft_id
          WHERE ${phaseFilter.fragment}
          ORDER BY dh.draft_id, dh.seat`,
    args: phaseFilter.args,
  });
  return result.rows.map((row) => `${row.draft_id}:${row.seat}:${row.hash}`).join(",");
}

async function loadDecks(client: Client): Promise<PartnerDeck[]> {
  const phaseFilter = statsPhaseFilter("d.phase");
  const result = await client.execute({
    sql: `SELECT dc.draft_id, dc.seat, c.name, c.scryfall_json
          FROM deck_cards dc
          JOIN drafts d ON d.draft_id = dc.draft_id
          JOIN cards c ON c.card_id = dc.card_id
          WHERE dc.zone = 'deck' AND ${phaseFilter.fragment}`,
    args: phaseFilter.args,
  });

  const draftIds = [...new Set(result.rows.map((row) => row.draft_id as string))];
  const colorsBySeat = await inferSeatColors(client, draftIds);

  const cardsBySeat = new Map<string, Set<string>>();
  for (const row of result.rows) {
    const typeLine = parseScryfallJson(row.scryfall_json as string | null)?.type_line ?? "";
    if (isFrontFaceLand(typeLine)) continue;
    const seatKey = `${row.draft_id}:${row.seat}`;
    const cards = cardsBySeat.get(seatKey) ?? new Set<string>();
    cards.add(row.name as string);
    cardsBySeat.set(seatKey, cards);
  }

  return [...cardsBySeat].map(([seatKey, cards]) => ({
    label: colorsBySeat.get(seatKey) ?? "",
    cards: [...cards],
  }));
}

async function buildPartnersTable(client: Client): Promise<Map<string, PartnerEntry[]>> {
  const byName = computePartners(await loadDecks(client));
  return new Map([...byName].map(([cardName, partners]) => [cardNameKey(cardName), partners]));
}

async function resolvePartnersTable(): Promise<Map<string, PartnerEntry[]>> {
  const client = await getClient();
  const key = await computeFingerprint(client);
  if (partnersCache?.key === key) return partnersCache.table;
  if (partnersPending?.key === key) return partnersPending.promise;

  const promise = buildPartnersTable(client);
  partnersPending = { key, promise };
  try {
    const table = await promise;
    partnersCache = { key, table };
    return table;
  } finally {
    partnersPending = null;
  }
}

/** The cards most often maindecked with the given card; empty when there are none. */
export async function getPartners(cardName: string): Promise<PartnerEntry[]> {
  const table = await resolvePartnersTable();
  return table.get(cardNameKey(cardName)) ?? [];
}
