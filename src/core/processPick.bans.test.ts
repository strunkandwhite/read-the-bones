import { describe, it, expect } from "vitest";
import type { Client } from "@libsql/client";
import { processPick, triggerAutoPickOnDemand, resumeAutoPickForCurrentSeat } from "./processPick";
import {
  createMemDb,
  insertCard,
  insertCubeSnapshot,
  insertCubeCard,
  insertDraft,
  insertSeatToken,
} from "./db/__tests__/testDb";

const DRAFT = "d1";
const BANNED_ID = 11;
const BANNED_NAME = "Brazen Borrower // Petty Theft";
const FALLBACK_ID = 12;

interface QueueEntryJson {
  mode: "pause" | "flow-through";
  cards: Array<{ id: number; name: string }>;
}

const bannedThenFallbackGroup: QueueEntryJson[] = [
  {
    mode: "pause",
    cards: [
      { id: BANNED_ID, name: BANNED_NAME },
      { id: FALLBACK_ID, name: "Fallback" },
    ],
  },
];

const bannedOnly: QueueEntryJson[] = [
  { mode: "pause", cards: [{ id: BANNED_ID, name: BANNED_NAME }] },
];

/**
 * 3 seats, 3 picks each, nothing picked yet. The draft bans a double-faced card
 * by its front-face name only, the way ban lists are usually written.
 */
async function seed(queues: {
  seat1?: QueueEntryJson[];
  seat2?: QueueEntryJson[];
}): Promise<Client> {
  const client = await createMemDb();
  await insertCubeSnapshot(client, 1);
  const cards: Array<[number, string]> = [
    [1, "Manual Card"],
    [BANNED_ID, BANNED_NAME],
    [FALLBACK_ID, "Fallback"],
  ];
  for (const [id, name] of cards) {
    await insertCard(client, id, name);
    await insertCubeCard(client, 1, id, 1);
  }
  await insertDraft(client, DRAFT, {
    phase: "drafting",
    numSeats: 3,
    cubeSnapshotId: 1,
    bannedCards: ["Brazen Borrower"],
  });
  await client.execute({
    sql: `UPDATE drafts SET picks_per_player = 3, double_pick_after_round = 3, in_app = 1 WHERE draft_id = ?`,
    args: [DRAFT],
  });
  await insertSeatToken(client, DRAFT, 1, {
    autoPick: true,
    queueJson: JSON.stringify(queues.seat1 ?? []),
  });
  await insertSeatToken(client, DRAFT, 2, {
    autoPick: true,
    queueJson: JSON.stringify(queues.seat2 ?? []),
  });
  await insertSeatToken(client, DRAFT, 3, { autoPick: false, queueJson: "[]" });
  return client;
}

async function pickedCardIds(client: Client): Promise<number[]> {
  const result = await client.execute({
    sql: `SELECT card_id FROM pick_events WHERE draft_id = ? ORDER BY pick_n`,
    args: [DRAFT],
  });
  return result.rows.map((row) => row.card_id as number);
}

describe("auto-pick never takes a banned card", () => {
  it("an on-demand auto-pick skips a queued banned card for the next alternative", async () => {
    const client = await seed({ seat1: bannedThenFallbackGroup });

    const result = await triggerAutoPickOnDemand(client, DRAFT, 1);

    expect(result.pickedCard?.cardName).toBe("Fallback");
    expect(await pickedCardIds(client)).toEqual([FALLBACK_ID]);
  });

  it("an on-demand auto-pick with only a banned card queued picks nothing", async () => {
    const client = await seed({ seat1: bannedOnly });

    const result = await triggerAutoPickOnDemand(client, DRAFT, 1);

    expect(result.pickedCard).toBeNull();
    expect(await pickedCardIds(client)).toEqual([]);
  });

  it("the cascade after a manual pick skips a queued banned card", async () => {
    const client = await seed({ seat2: bannedThenFallbackGroup });

    await processPick(client, { draftId: DRAFT, seat: 1, cardId: 1, cardName: "Manual Card" });

    expect(await pickedCardIds(client)).toEqual([1, FALLBACK_ID]);
  });

  it("the cascade stops at a seat whose only queued card is banned", async () => {
    const client = await seed({ seat2: bannedOnly });

    await processPick(client, { draftId: DRAFT, seat: 1, cardId: 1, cardName: "Manual Card" });

    expect(await pickedCardIds(client)).toEqual([1]);
  });

  it("a resume skips a queued banned card", async () => {
    const client = await seed({ seat1: bannedThenFallbackGroup });

    await resumeAutoPickForCurrentSeat(client, DRAFT);

    expect(await pickedCardIds(client)).toEqual([FALLBACK_ID]);
  });
});
