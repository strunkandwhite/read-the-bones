import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Client } from "@libsql/client";
import {
  createMemDb,
  insertCard,
  insertCubeSnapshot,
  insertCubeCard,
  insertDraft,
  insertPickEvent,
  insertPrivacyOptOut,
} from "../../__tests__/testDb";
import { loadDraftHistories } from "./draftHistories";

let db: Client;

beforeEach(async () => {
  db = await createMemDb();
  await insertCard(db, 1, "Bolt", {
    scryfallJson: { type_line: "Instant", color_identity: ["R"] },
  });
  await insertCard(db, 2, "Island", {
    scryfallJson: { type_line: "Basic Land — Island", color_identity: ["U"] },
  });
  await insertCard(db, 3, "Swords", {
    scryfallJson: { type_line: "Instant", color_identity: ["W"] },
  });
  await insertCubeSnapshot(db, 1);
  await insertCubeCard(db, 1, 1, 2);
  await insertCubeCard(db, 1, 2, 1);
  await insertCubeCard(db, 1, 3, 1);
});

describe("loadDraftHistories", () => {
  it("loads stats-phase drafts only", async () => {
    await insertDraft(db, "done", { phase: "complete" });
    await insertDraft(db, "playing", { phase: "playing" });
    await insertDraft(db, "live", { phase: "drafting" });
    const { drafts } = await loadDraftHistories(db);
    expect(drafts.map((draft) => draft.draftId).sort()).toEqual(["done", "playing"]);
  });

  it("returns pool, pool size, picks in pick order, and draft metadata", async () => {
    await insertDraft(db, "d1", { date: "2026-03-04", numSeats: 8 });
    await insertPickEvent(db, "d1", 9, 2, 3);
    await insertPickEvent(db, "d1", 2, 1, 1);
    const { drafts } = await loadDraftHistories(db);
    expect(drafts).toHaveLength(1);
    const [draft] = drafts;
    expect(draft.draftDate).toBe("2026-03-04");
    expect(draft.numSeats).toBe(8);
    expect(draft.picksPerPlayer).toBe(45);
    expect(draft.totalPicks).toBe(360);
    expect(draft.poolSize).toBe(4);
    expect(draft.pool).toEqual(
      new Map([
        ["Bolt", 2],
        ["Island", 1],
        ["Swords", 1],
      ])
    );
    expect(draft.picks).toEqual([
      { pickN: 2, seat: 1, cardName: "Bolt" },
      { pickN: 9, seat: 2, cardName: "Swords" },
    ]);
  });

  it("reports banned card keys and opted-out seats per draft", async () => {
    await insertDraft(db, "d1", { bannedCards: ["Bolt", "Brazen Borrower // Petty Theft"] });
    await insertDraft(db, "d2");
    await insertPrivacyOptOut(db, "d1", 3);
    await insertPrivacyOptOut(db, "d1", 7);
    const { drafts } = await loadDraftHistories(db);
    const d1 = drafts.find((draft) => draft.draftId === "d1")!;
    const d2 = drafts.find((draft) => draft.draftId === "d2")!;
    expect(d1.bannedCardKeys).toEqual(new Set(["bolt", "brazen borrower"]));
    expect(d1.optedOutSeats).toEqual(new Set([3, 7]));
    expect(d2.bannedCardKeys.size).toBe(0);
    expect(d2.optedOutSeats.size).toBe(0);
  });

  it("names the lands", async () => {
    await insertDraft(db, "d1");
    const { landNames } = await loadDraftHistories(db);
    expect(landNames).toEqual(new Set(["Island"]));
  });

  it("returns nothing when there are no stats-phase drafts", async () => {
    await insertDraft(db, "live", { phase: "drafting" });
    const result = await loadDraftHistories(db);
    expect(result.drafts).toEqual([]);
  });

  it("issues the same number of queries however many drafts there are", async () => {
    await insertDraft(db, "d1");
    const executeSpy = vi.spyOn(db, "execute");
    await loadDraftHistories(db);
    const callsWithOneDraft = executeSpy.mock.calls.length;

    await insertDraft(db, "d2");
    await insertPickEvent(db, "d2", 1, 1, 1);
    await insertPrivacyOptOut(db, "d2", 2);
    executeSpy.mockClear();
    await loadDraftHistories(db);
    expect(executeSpy.mock.calls.length).toBe(callsWithOneDraft);
  });

  it("falls back to ceil(max pickN / numSeats) when picks_per_player is NULL", async () => {
    const rowsBySql = (sql: string): Record<string, unknown>[] => {
      if (sql.includes("pick_events")) {
        return [
          { draft_id: "d1", pick_n: 1, seat: 1, name: "Bolt" },
          { draft_id: "d1", pick_n: 450, seat: 2, name: "Swords" },
        ];
      }
      if (sql.includes("FROM drafts")) {
        return [
          {
            draft_id: "d1",
            draft_date: "2026-01-01",
            num_seats: 10,
            picks_per_player: null,
            double_pick_after_round: null,
            banned_cards: null,
            cube_snapshot_id: 1,
          },
        ];
      }
      return [];
    };
    const stub = {
      execute: vi.fn(async (query: string | { sql: string }) => ({
        rows: rowsBySql(typeof query === "string" ? query : query.sql),
      })),
    } as unknown as Client;
    const { drafts } = await loadDraftHistories(stub);
    expect(drafts[0].picksPerPlayer).toBe(45);
    expect(drafts[0].totalPicks).toBe(450);
  });
});
