import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Client } from "@libsql/client";
import {
  createMemDb,
  insertCard,
  insertCubeSnapshot,
  insertCubeCard,
  insertDraft,
  insertPickEvent,
} from "../../__tests__/testDb";

vi.mock("../../client", () => ({
  getClient: vi.fn(),
}));
import { getClient } from "../../client";
import { getTimingModel, getTimingTable, _resetTimingCache } from "./timing";

let db: Client;

beforeEach(async () => {
  db = await createMemDb();
  vi.mocked(getClient).mockResolvedValue(db);
  _resetTimingCache();

  await insertCard(db, 1, "Alpha Strike", {
    scryfallJson: { type_line: "Instant", color_identity: ["R"] },
  });
  await insertCard(db, 2, "Beta Blocker", {
    scryfallJson: { type_line: "Creature — Wall", color_identity: ["W"] },
  });
  await insertCubeSnapshot(db, 1);
  await insertCubeCard(db, 1, 1);
  await insertCubeCard(db, 1, 2);
  await insertDraft(db, "d1", { date: "2026-01-01", phase: "complete", cubeSnapshotId: 1 });
  await insertDraft(db, "d2", { date: "2026-02-01", phase: "complete", cubeSnapshotId: 1 });
  await insertPickEvent(db, "d1", 2, 1, 1);
  await insertPickEvent(db, "d1", 20, 2, 2);
  await insertPickEvent(db, "d2", 4, 1, 1);
  await insertPickEvent(db, "d2", 30, 2, 2);
});

describe("getTimingTable", () => {
  it("returns one row per card with a rounded geomean and a usual range", async () => {
    const result = await getTimingTable();

    const alpha = result.cards.find((card) => card.card_name === "Alpha Strike");
    expect(alpha).toBeDefined();
    expect(alpha!.geomean).toBe(Math.round(alpha!.geomean * 10) / 10);
    expect(alpha!.sigma).toBeGreaterThan(0);
    expect(result.model.pooledSigma).toBeGreaterThan(0);
    expect(result.model).toHaveProperty("overdueHazard");
  });

  it("gives a card with five or more positions an ordered usual range", async () => {
    for (let index = 3; index <= 7; index++) {
      await insertDraft(db, `u${index}`, {
        date: `2026-03-0${index}`,
        phase: "complete",
        cubeSnapshotId: 1,
      });
      await insertPickEvent(db, `u${index}`, 10 + index, 1, 1);
    }

    const result = await getTimingTable();

    const alpha = result.cards.find((card) => card.card_name === "Alpha Strike")!;
    expect(alpha.usual_range!.low).toBeLessThanOrEqual(alpha.usual_range!.high);
  });

  it("clips usual_range to the default draft length", async () => {
    await insertCard(db, 3, "Gamma Ray", { scryfallJson: { type_line: "Instant" } });
    await insertCubeCard(db, 1, 3);
    for (let index = 3; index <= 7; index++) {
      await insertDraft(db, `u${index}`, {
        date: `2026-03-0${index}`,
        phase: "complete",
        cubeSnapshotId: 1,
      });
      await insertPickEvent(db, `u${index}`, 500, 1, 3);
    }

    const result = await getTimingTable();

    const gamma = result.cards.find((card) => card.card_name === "Gamma Ray")!;
    expect(gamma.usual_range!.high).toBe(450);
  });

  it("gives no usual_range to a card with under five positions", async () => {
    const result = await getTimingTable();

    const alpha = result.cards.find((card) => card.card_name === "Alpha Strike")!;
    expect(alpha.usual_range).toBeNull();
  });

  it("reuses the memo without re-reading draft histories when nothing changed", async () => {
    const first = await getTimingTable();
    const executeSpy = vi.spyOn(db, "execute");

    const second = await getTimingTable();

    expect(second).toBe(first);
    expect(executeSpy).toHaveBeenCalledTimes(1);
  });

  it("recomputes when a stats-phase draft's picks hash changes", async () => {
    const first = await getTimingTable();
    await db.execute({ sql: "UPDATE drafts SET picks_hash = 'changed' WHERE draft_id = 'd1'" });

    const second = await getTimingTable();

    expect(second).not.toBe(first);
    expect(second).toEqual(first);
  });

  it("shares one in-flight computation between concurrent callers", async () => {
    const [first, second] = await Promise.all([getTimingTable(), getTimingTable()]);

    expect(second).toBe(first);
  });
});

describe("getTimingModel", () => {
  it("exposes the unrounded table keyed by card name", async () => {
    const model = await getTimingModel();

    expect(model.cards.has("Alpha Strike")).toBe(true);
    const table = await getTimingTable();
    const alpha = table.cards.find((card) => card.card_name === "Alpha Strike")!;
    expect(alpha.geomean).toBeCloseTo(model.cards.get("Alpha Strike")!.geomean, 1);
  });
});
