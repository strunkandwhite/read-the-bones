import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";
import { NextRequest } from "next/server";
import type { Client, InStatement } from "@libsql/client";
import { createMemDb, insertDraft, insertMatch, insertPickEvent } from "@/core/db/__tests__/testDb";

const mockExecute = vi.fn();
vi.mock("@/core/db/client", () => ({
  getClient: vi.fn(() => Promise.resolve({ execute: mockExecute })),
}));

const mockGetLiveStateSig = vi.fn();
const mockGetPicksWithCardDetails = vi.fn();
vi.mock("@/core/db/queries/picks", () => ({
  getLiveStateSig: (...args: unknown[]) => mockGetLiveStateSig(...args),
  getPicksWithCardDetails: (...args: unknown[]) => mockGetPicksWithCardDetails(...args),
}));

const mockGetSeatDisplayNames = vi.fn();
vi.mock("@/core/db/queries/seatNames", () => ({
  getSeatDisplayNames: (...args: unknown[]) => mockGetSeatDisplayNames(...args),
}));

const mockGetMatchCount = vi.fn();
vi.mock("@/core/db/queries/matches", () => ({
  getMatchCount: (...args: unknown[]) => mockGetMatchCount(...args),
}));

const mockGetOptedOutSeats = vi.fn();
vi.mock("@/core/db/queries/helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/core/db/queries/helpers")>();
  return {
    ...actual,
    getOptedOutSeats: (...args: unknown[]) => mockGetOptedOutSeats(...args),
  };
});

function makeRequest(url: string, headers?: Record<string, string>) {
  return new NextRequest(new URL(url, "http://localhost:3000"), { headers });
}

/** Default sig returned by getLiveStateSig when nothing is "cached" by the client */
const DEFAULT_SIG = { latestPickN: 3, sig: "drafting|0" };

/** Minimal draft meta mock for getDraftMeta (mockExecute-based) */
function mockDraftMeta(overrides: Record<string, unknown> = {}) {
  mockExecute.mockResolvedValueOnce({
    rows: [
      {
        phase: "drafting",
        num_seats: 10,
        picks_per_player: 5,
        banned_cards: null,
        ...overrides,
      },
    ],
  });
}

describe("GET /api/drafts/[id]/live", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: no opted-out seats, default sig (no short-circuit unless client echoes it)
    mockGetOptedOutSeats.mockResolvedValue(new Set<number>());
    mockGetLiveStateSig.mockResolvedValue(DEFAULT_SIG);
  });

  it("returns merged status + board data", async () => {
    mockExecute.mockResolvedValueOnce({
      rows: [
        {
          phase: "drafting",
          num_seats: 10,
          picks_per_player: 5,
          banned_cards: null,
        },
      ],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([
      {
        pickN: 1,
        seat: 1,
        cardName: "Lightning Bolt",
        oracleId: "abc-123",
        colorIdentity: ["R"],
        manaCost: "{R}",
      },
    ]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    // Status fields
    expect(body.phase).toBe("drafting");
    expect(body.numSeats).toBe(10);
    expect(body.picksPerPlayer).toBe(5);
    expect(body.latestPickN).toBe(3);
    expect(body.nextSeat).toBe(4);
    expect(body.seatNames).toEqual({ "1": "Alice" });
    expect(body.matchCount).toBe(0);
    // Board fields
    expect(body.picks).toHaveLength(1);
    expect(body.picks[0].cardName).toBe("Lightning Bolt");
    expect(body.picks[0].colorIdentity).toEqual(["R"]);
    expect(body.bannedCards).toEqual([]);
    // Sig included for short-circuit
    expect(body.liveSig).toBe(DEFAULT_SIG.sig);
    expect(Object.keys(body).sort()).toEqual([
      "bannedCards",
      "doublePickAfterRound",
      "latestPickN",
      "liveSig",
      "matchCount",
      "nextSeat",
      "numSeats",
      "phase",
      "picks",
      "picksPerPlayer",
      "redactedSeats",
      "seatNames",
    ]);
  });

  it("returns the player names and nothing per-seat, even with an old seat header", async () => {
    mockDraftMeta();
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice", "3": "Carol" });
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    // A browser that once held a seat link may still send its old header.
    const res = await GET(
      makeRequest("http://localhost:3000/api/drafts/test/live", { "X-Seat-Token": "old-token" }),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.seatNames).toEqual({ "1": "Alice", "3": "Carol" });
    expect(body).not.toHaveProperty("me");
    expect(body).not.toHaveProperty("isSheetDraft");
  });

  it("returns 404 for unknown draft", async () => {
    // getLiveStateSig runs first; sig "|0" means no draft found — getDraftMeta returns []
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "|0" });
    mockExecute.mockResolvedValueOnce({ rows: [] });

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/nope/live"), {
      params: Promise.resolve({ id: "nope" }),
    });

    expect(res.status).toBe(404);
  });

  it("sets no-cache header", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [
        {
          phase: "drafting",
          num_seats: 4,
          picks_per_player: 10,
          banned_cards: null,
        },
      ],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });

    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("parses banned cards correctly", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [
        {
          phase: "drafting",
          num_seats: 2,
          picks_per_player: 5,
          banned_cards: JSON.stringify(["Sol Ring", "Black Lotus"]),
        },
      ],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(body.bannedCards).toEqual(["Sol Ring", "Black Lotus"]);
  });

  it("returns null nextSeat when picksPerPlayer is null", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "setup|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [
        {
          phase: "setup",
          num_seats: 4,
          picks_per_player: null,
          banned_cards: null,
        },
      ],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.nextSeat).toBeNull();
  });

  it("getOptedOutSeats is called once to populate redactedSeats, independent of pick queries", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [
        {
          phase: "drafting",
          num_seats: 4,
          picks_per_player: 5,
          banned_cards: null,
        },
      ],
    });
    mockGetOptedOutSeats.mockResolvedValueOnce(new Set([3]));
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });

    expect(mockGetOptedOutSeats).toHaveBeenCalledTimes(1);
    expect(mockGetPicksWithCardDetails).toHaveBeenCalledWith(expect.anything(), "test");
  });

  it("returns redactedSeats for a draft with opt-outs", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockDraftMeta();
    mockGetOptedOutSeats.mockResolvedValue(new Set([5]));
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/d1/live"), {
      params: Promise.resolve({ id: "d1" }),
    });
    expect((await res.json()).redactedSeats).toEqual([5]);
  });

  it("returns an empty array when nothing is redacted", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockDraftMeta();
    mockGetOptedOutSeats.mockResolvedValue(new Set());
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/d1/live"), {
      params: Promise.resolve({ id: "d1" }),
    });
    expect((await res.json()).redactedSeats).toEqual([]);
  });

  it("sorts redactedSeats ascending regardless of Set insertion order", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0" });
    mockDraftMeta();
    // Insertion order deliberately descending — catches an implementation that
    // returns [...optedOutSeats] without sorting.
    mockGetOptedOutSeats.mockResolvedValue(new Set([7, 3, 5]));
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/d1/live"), {
      params: Promise.resolve({ id: "d1" }),
    });
    expect((await res.json()).redactedSeats).toEqual([3, 5, 7]);
  });

  // -------------------------------------------------------------------------
  // Change short-circuit tests
  // -------------------------------------------------------------------------

  it("returns {unchanged:true} when client echoes matching since+sig and skips heavy queries", async () => {
    // Server state: pickN=5, sig="drafting|2"
    const currentSig = "drafting|2";
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 5, sig: currentSig });

    // Client echoes the exact same values
    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=5&sig=${encodeURIComponent(currentSig)}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ unchanged: true });
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    // Heavy queries must NOT have been called
    expect(mockExecute).not.toHaveBeenCalled();
    expect(mockGetPicksWithCardDetails).not.toHaveBeenCalled();
    expect(mockGetMatchCount).not.toHaveBeenCalled();
    expect(mockGetSeatDisplayNames).not.toHaveBeenCalled();
  });

  it("answers a signature in any other format with the full board", async () => {
    // A tab left open across a deploy keeps echoing the format it was first given.
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 5, sig: "drafting|2" });
    mockDraftMeta();
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice", "2": "Bob" });
    mockGetMatchCount.mockResolvedValueOnce(2);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=5&sig=${encodeURIComponent("drafting|2|Alice:Bob")}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.liveSig).toBe("drafting|2");
    expect(mockGetPicksWithCardDetails).toHaveBeenCalledTimes(1);
  });

  it("does NOT short-circuit when sig matches but pick number advanced", async () => {
    const sig = "drafting|2";
    // Server now has pickN=6; client sent since=5
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 6, sig });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(2);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=5&sig=${encodeURIComponent(sig)}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.latestPickN).toBe(6);
  });

  it("does NOT short-circuit when sig differs due to phase change", async () => {
    // sig changed because phase changed from drafting → playing
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 45, sig: "playing|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "playing", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=45&sig=${encodeURIComponent("drafting|0")}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.phase).toBe("playing");
  });

  it("does NOT short-circuit when sig differs due to match count increase", async () => {
    // matchCount went from 0 to 1
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 45, sig: "drafting|1" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(1);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=45&sig=${encodeURIComponent("drafting|0")}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.matchCount).toBe(1);
  });

  it("does NOT short-circuit when no since/sig params are provided (first poll)", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 5, sig: "drafting|0" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.latestPickN).toBe(5);
    // Full payload includes liveSig for client to cache
    expect(body.liveSig).toBe("drafting|0");
  });
});

// The cases above stub the signature. These read it from a real database, so
// they pin which changes the short-circuit notices.
describe("GET /api/drafts/[id]/live — short-circuit against a database", () => {
  let db: Client;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = await createMemDb();
    await insertDraft(db, "d1", { phase: "playing", numSeats: 4 });
    await insertPickEvent(db, "d1", 1, 1, 101);

    const picks =
      await vi.importActual<typeof import("@/core/db/queries/picks")>("@/core/db/queries/picks");
    const matches = await vi.importActual<typeof import("@/core/db/queries/matches")>(
      "@/core/db/queries/matches"
    );
    mockExecute.mockImplementation((statement: InStatement) => db.execute(statement));
    mockGetLiveStateSig.mockImplementation(picks.getLiveStateSig);
    mockGetMatchCount.mockImplementation(matches.getMatchCount);
    mockGetPicksWithCardDetails.mockResolvedValue([]);
    mockGetSeatDisplayNames.mockResolvedValue({});
    mockGetOptedOutSeats.mockResolvedValue(new Set<number>());
  });

  /** Polls the way the client does: echoing the previous full response's pick and signature. */
  async function poll(previous?: { latestPickN: number; liveSig: string }) {
    const query = previous
      ? `?since=${previous.latestPickN}&sig=${encodeURIComponent(previous.liveSig)}`
      : "";
    const res = await GET(makeRequest(`http://localhost:3000/api/drafts/d1/live${query}`), {
      params: Promise.resolve({ id: "d1" }),
    });
    return res.json();
  }

  it("short-circuits a repeated poll", async () => {
    const first = await poll();
    expect(first.liveSig).toBe("playing|0");

    expect(await poll(first)).toEqual({ unchanged: true });
    expect(await poll(first)).toEqual({ unchanged: true });
  });

  it("answers in full after a new match", async () => {
    const first = await poll();

    await insertMatch(db, "d1", 1, 2, 2, 1);

    const next = await poll(first);
    expect(next.matchCount).toBe(1);
    expect(await poll(next)).toEqual({ unchanged: true });
  });

  it("answers in full after a phase change", async () => {
    const first = await poll();

    await db.execute({
      sql: "UPDATE drafts SET phase = 'complete' WHERE draft_id = ?",
      args: ["d1"],
    });

    const next = await poll(first);
    expect(next.phase).toBe("complete");
    expect(await poll(next)).toEqual({ unchanged: true });
  });
});
