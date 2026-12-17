import type { Client } from "@libsql/client";

export async function resolveToken(
  client: Client,
  token: string
): Promise<{
  draftId: string;
  seat: number;
  autoPick: boolean;
  displayName: string | null;
} | null> {
  const result = await client.execute({
    sql: `SELECT draft_id, seat, auto_pick, display_name FROM seat_tokens WHERE token = ?`,
    args: [token],
  });
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    draftId: row.draft_id as string,
    seat: row.seat as number,
    autoPick: row.auto_pick === 1,
    displayName: (row.display_name as string) ?? null,
  };
}

export async function updateDisplayName(
  client: Client,
  draftId: string,
  seat: number,
  displayName: string | null
): Promise<void> {
  await client.execute({
    sql: `UPDATE seat_tokens SET display_name = ? WHERE draft_id = ? AND seat = ?`,
    args: [displayName, draftId, seat],
  });
}

export async function updateAutoPick(
  client: Client,
  draftId: string,
  seat: number,
  enabled: boolean
): Promise<void> {
  await client.execute({
    sql: `UPDATE seat_tokens SET auto_pick = ? WHERE draft_id = ? AND seat = ?`,
    args: [enabled ? 1 : 0, draftId, seat],
  });
}

/**
 * Get seat-to-display-name mapping for a draft.
 * Only includes seats that have a non-null display name.
 */
export async function getSeatDisplayNames(
  client: Client,
  draftId: string
): Promise<Record<string, string>> {
  const result = await client.execute({
    sql: "SELECT seat, display_name FROM seat_tokens WHERE draft_id = ? ORDER BY seat",
    args: [draftId],
  });
  const names: Record<string, string> = {};
  for (const r of result.rows) {
    if (r.display_name) names[String(r.seat)] = r.display_name as string;
  }
  return names;
}

/**
 * Get settings for all seats in a draft as a map keyed by seat number.
 */
export async function getAllSeatSettings(
  client: Client,
  draftId: string
): Promise<Map<number, { autoPick: boolean; displayName: string | null }>> {
  const result = await client.execute({
    sql: "SELECT seat, auto_pick, display_name FROM seat_tokens WHERE draft_id = ?",
    args: [draftId],
  });
  const map = new Map<number, { autoPick: boolean; displayName: string | null }>();
  for (const row of result.rows) {
    map.set(row.seat as number, {
      autoPick: row.auto_pick === 1,
      displayName: row.display_name as string | null,
    });
  }
  return map;
}

/**
 * Get settings for a specific seat in a draft.
 * Returns null if the seat doesn't exist.
 */
export async function getSeatSettings(
  client: Client,
  draftId: string,
  seat: number
): Promise<{ autoPick: boolean; displayName: string | null } | null> {
  const result = await client.execute({
    sql: "SELECT auto_pick, display_name FROM seat_tokens WHERE draft_id = ? AND seat = ?",
    args: [draftId, seat],
  });
  if (result.rows.length === 0) return null;
  const row = result.rows[0];
  return {
    autoPick: row.auto_pick === 1,
    displayName: row.display_name as string | null,
  };
}
