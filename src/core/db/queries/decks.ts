/**
 * Shared deck snapshot queries: immutable decks behind share links.
 */

import type { Client } from "@libsql/client";
import { generateDeckId, migrateDeckState } from "../../deckBuilder";
import type { DeckState } from "../../types";

export interface SnapshotResult {
  deckId: string;
  draftId: string;
  seat: number;
  deckState: DeckState;
  createdAt: string;
}

/**
 * Create an immutable shared deck snapshot.
 * Returns the generated deck ID.
 */
export async function createSnapshot(
  client: Client,
  deckState: DeckState
): Promise<{ deckId: string }> {
  const deckId = generateDeckId();
  await client.execute({
    sql: `INSERT INTO decks (id, draft_id, seat, deck_state, kind)
          VALUES (?, ?, ?, ?, 'snapshot')`,
    args: [deckId, deckState.draftId, deckState.seat, JSON.stringify(deckState)],
  });
  return { deckId };
}

/**
 * Retrieve a shared deck snapshot by ID.
 * Returns null if not found.
 */
export async function getSnapshot(client: Client, deckId: string): Promise<SnapshotResult | null> {
  const result = await client.execute({
    sql: `SELECT id, draft_id, seat, deck_state, created_at
          FROM decks
          WHERE id = ? AND kind = 'snapshot'`,
    args: [deckId],
  });

  if (result.rows.length === 0) return null;

  const row = result.rows[0];
  return {
    deckId: row.id as string,
    draftId: row.draft_id as string,
    seat: row.seat as number,
    deckState: migrateDeckState(JSON.parse(row.deck_state as string) as DeckState),
    createdAt: row.created_at as string,
  };
}
