import { describe, it, expect, vi, beforeEach } from "vitest";
import { createClient, type Client } from "@libsql/client";
import { getSeason } from "./seasons";

async function createTables(client: Client): Promise<void> {
  await client.batch([
    `CREATE TABLE drafts (
      draft_id TEXT PRIMARY KEY, draft_name TEXT NOT NULL, draft_date TEXT NOT NULL,
      num_seats INTEGER NOT NULL, phase TEXT NOT NULL
    )`,
    `CREATE TABLE match_events (
      draft_id TEXT NOT NULL, seat1 INTEGER NOT NULL, seat2 INTEGER NOT NULL,
      seat1_wins INTEGER NOT NULL, seat2_wins INTEGER NOT NULL,
      PRIMARY KEY (draft_id, seat1, seat2)
    )`,
    `CREATE TABLE privacy_opt_outs (draft_id TEXT NOT NULL, seat INTEGER NOT NULL)`,
    `CREATE TABLE seat_tokens (
      draft_id TEXT NOT NULL, seat INTEGER NOT NULL, token TEXT NOT NULL, display_name TEXT
    )`,
  ]);
}

describe("getSeason", () => {
  let client: Client;

  beforeEach(async () => {
    client = createClient({ url: ":memory:" });
    await createTables(client);
    await client.batch([
      `INSERT INTO drafts VALUES
        ('ponder', 'Ponder', '2026-12-05', 3, 'playing'),
        ('fatal-push', 'Fatal Push', '2026-12-05', 4, 'playing'),
        ('etali', 'Etali', '2026-10-27', 3, 'complete')`,
      `INSERT INTO match_events VALUES
        ('fatal-push', 1, 2, 2, 0),
        ('fatal-push', 2, 3, 2, 1),
        ('fatal-push', 1, 3, 1, 2),
        ('etali', 1, 2, 2, 1)`,
      `INSERT INTO privacy_opt_outs VALUES ('ponder', 1), ('etali', 2)`,
      `INSERT INTO seat_tokens VALUES
        ('fatal-push', 1, 'secret-token', 'Ann'),
        ('fatal-push', 2, 'secret-token-2', NULL),
        ('etali', 1, 'secret-token-3', 'Zed')`,
    ]);
  });

  it("returns only the pods drafted on that date, by name", async () => {
    const season = await getSeason(client, "2026-12-05");

    expect(season?.date).toBe("2026-12-05");
    expect(season?.pods.map((pod) => pod.name)).toEqual(["Fatal Push", "Ponder"]);
  });

  it("gives each pod only its own results, names and opt-outs", async () => {
    const season = await getSeason(client, "2026-12-05");
    const [fatalPush, ponder] = season!.pods;

    expect(fatalPush).toMatchObject({
      draftId: "fatal-push",
      phase: "playing",
      numSeats: 4,
      totalMatches: 6,
      seatNames: { "1": "Ann" },
      redactedSeats: [],
    });
    expect(fatalPush.matches).toHaveLength(3);
    expect(fatalPush.matches).toContainEqual({
      seat1: 1,
      seat2: 2,
      seat1Wins: 2,
      seat2Wins: 0,
    });
    expect(fatalPush.standings).toHaveLength(4);
    expect(fatalPush.standings[3]).toMatchObject({ seat: 4, matchWins: 0, matchLosses: 0 });

    expect(ponder.matches).toEqual([]);
    expect(ponder.seatNames).toEqual({});
    expect(ponder.redactedSeats).toEqual([1]);
  });

  it("lists every seat at 0-0 in a pod with no results", async () => {
    const season = await getSeason(client, "2026-12-05");
    const ponder = season!.pods[1];

    expect(ponder.standings.map((s) => [s.seat, s.matchWins, s.matchLosses])).toEqual([
      [1, 0, 0],
      [2, 0, 0],
      [3, 0, 0],
    ]);
  });

  it("resolves 'latest' to the newest date and lists dates newest first", async () => {
    const season = await getSeason(client, "latest");

    expect(season?.date).toBe("2026-12-05");
    expect(season?.dates).toEqual(["2026-12-05", "2026-10-27"]);
  });

  it("returns null for a date with no drafts", async () => {
    expect(await getSeason(client, "2026-01-01")).toBeNull();
  });

  it("returns null for 'latest' when there are no drafts", async () => {
    await client.execute("DELETE FROM drafts");
    expect(await getSeason(client, "latest")).toBeNull();
  });

  it("never includes seat tokens", async () => {
    const season = await getSeason(client, "2026-12-05");
    expect(JSON.stringify(season)).not.toContain("secret-token");
  });

  it("uses a fixed number of queries however many pods there are", async () => {
    const execute = vi.spyOn(client, "execute");
    await getSeason(client, "2026-12-05");
    expect(execute).toHaveBeenCalledTimes(5);
  });
});
