import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Client } from "@libsql/client";
import { getPicksWithCardDetails, getLiveStateSig } from "./picks";
import {
  createMemDb,
  insertDraft,
  insertSeatToken,
  insertMatch,
  insertPickEvent,
} from "../__tests__/testDb";

function createMockClient() {
  return { execute: vi.fn() } as unknown as Client & { execute: ReturnType<typeof vi.fn> };
}

// Mock getClient so existing functions don't fail if accidentally called
vi.mock("../client", () => ({
  getClient: vi.fn(() => Promise.resolve({ execute: vi.fn() })),
}));

describe("getPicksWithCardDetails", () => {
  let client: ReturnType<typeof createMockClient>;
  beforeEach(() => {
    client = createMockClient();
  });

  // The query now uses json_extract to pull color_identity and mana_cost from
  // scryfall_json rather than fetching the full blob. Mock rows must use the
  // aliased column names: color_identity_json (serialized JSON array) and mana_cost.
  it("returns picks with slim json_extract fields", async () => {
    client.execute.mockResolvedValueOnce({
      rows: [
        {
          pick_n: 1,
          seat: 1,
          name: "Lightning Bolt",
          oracle_id: "abc-123",
          color_identity_json: JSON.stringify(["R"]),
          mana_cost: "{R}",
        },
      ],
    });

    const result = await getPicksWithCardDetails(client, "draft-1");

    expect(result).toEqual([
      {
        pickN: 1,
        seat: 1,
        cardName: "Lightning Bolt",
        oracleId: "abc-123",
        colorIdentity: ["R"],
        manaCost: "{R}",
      },
    ]);
    // Verify the query uses json_extract and the new aliases
    expect(client.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("json_extract"),
        args: ["draft-1"],
      })
    );
  });

  it("handles null color_identity_json gracefully", async () => {
    client.execute.mockResolvedValueOnce({
      rows: [
        {
          pick_n: 1,
          seat: 1,
          name: "Mystery Card",
          oracle_id: "xyz",
          color_identity_json: null,
          mana_cost: null,
        },
      ],
    });

    const result = await getPicksWithCardDetails(client, "draft-1");

    expect(result[0].colorIdentity).toEqual([]);
    expect(result[0].manaCost).toBe("");
  });

  it("handles invalid color_identity_json gracefully", async () => {
    client.execute.mockResolvedValueOnce({
      rows: [
        {
          pick_n: 1,
          seat: 1,
          name: "Mystery Card",
          oracle_id: "xyz",
          color_identity_json: "not valid json",
          mana_cost: null,
        },
      ],
    });

    const result = await getPicksWithCardDetails(client, "draft-1");

    expect(result[0].colorIdentity).toEqual([]);
    expect(result[0].manaCost).toBe("");
  });
});

// ---------------------------------------------------------------------------
// getLiveStateSig
//
// These tests run the production SQL against an in-memory libsql database
// rather than mocking client.execute, so a SQL dialect error fails here
// instead of on every /live request.
// ---------------------------------------------------------------------------

// Seeds a draft that exercises every input to the sig at once: a pick
// history (latestPickN) and phase + a match (phase|matchCount).
async function seedDraftForSig(): Promise<Client> {
  const db = await createMemDb();
  await insertDraft(db, "d1", { phase: "drafting" });
  await insertMatch(db, "d1", 1, 2, 2, 1);
  for (let pickN = 1; pickN <= 5; pickN++) {
    await insertPickEvent(db, "d1", pickN, ((pickN - 1) % 3) + 1, 100 + pickN);
  }
  return db;
}

describe("getLiveStateSig", () => {
  it("returns latestPickN and a sig of phase and match count", async () => {
    const db = await createMemDb();
    await insertDraft(db, "draft-1", { phase: "drafting" });
    await insertSeatToken(db, "draft-1", 1, { displayName: "Alice" });
    await insertSeatToken(db, "draft-1", 2, { displayName: "Bob" });
    await insertMatch(db, "draft-1", 1, 2, 2, 1);
    await insertMatch(db, "draft-1", 1, 3, 2, 0);
    for (let pickN = 1; pickN <= 7; pickN++) {
      await insertPickEvent(db, "draft-1", pickN, ((pickN - 1) % 2) + 1, 100 + pickN);
    }

    const result = await getLiveStateSig(db, "draft-1");

    expect(result.latestPickN).toBe(7);
    expect(result.sig).toBe("drafting|2");
  });

  it("returns pickN=0 and an empty phase when the draft does not exist", async () => {
    const db = await createMemDb();

    const result = await getLiveStateSig(db, "draft-1");

    expect(result.latestPickN).toBe(0);
    expect(result.sig).toBe("|0");
  });

  it("produces a stable signature for a fixed draft state", async () => {
    const client = await seedDraftForSig();
    const sig = await getLiveStateSig(client, "d1");
    expect(sig).toEqual(await getLiveStateSig(client, "d1"));
    // Pin the literal so a reordering that changes composition is caught.
    expect(sig.sig).toMatchInlineSnapshot(`"drafting|1"`);
  });

  it("produces distinct sigs for phase and match-count changes", async () => {
    const db = await createMemDb();
    await insertDraft(db, "draft-1", { phase: "drafting" });

    const sigs = new Set<string>();
    sigs.add((await getLiveStateSig(db, "draft-1")).sig);

    await db.execute({
      sql: "UPDATE drafts SET phase = 'playing' WHERE draft_id = ?",
      args: ["draft-1"],
    });
    sigs.add((await getLiveStateSig(db, "draft-1")).sig);

    await insertMatch(db, "draft-1", 1, 2, 2, 1);
    sigs.add((await getLiveStateSig(db, "draft-1")).sig);

    expect(sigs.size).toBe(3);
  });
});
