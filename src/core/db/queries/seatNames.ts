import type { Client } from "@libsql/client";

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
