import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "./route";
import { NextRequest } from "next/server";

const mockExecute = vi.fn();
vi.mock("@/core/db/client", () => ({
  getClient: vi.fn(() => Promise.resolve({ execute: mockExecute })),
}));

const mockGetLiveStateSig = vi.fn();
const mockGetRecentPicks = vi.fn();
const mockGetPicksWithCardDetails = vi.fn();
vi.mock("@/core/db/queries/picks", () => ({
  getLiveStateSig: (...args: unknown[]) => mockGetLiveStateSig(...args),
  getRecentPicks: (...args: unknown[]) => mockGetRecentPicks(...args),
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
const DEFAULT_SIG = { latestPickN: 3, sig: "drafting|0|Alice" };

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
    mockGetRecentPicks.mockResolvedValueOnce([{ pickN: 3, seat: 3, cardName: "Counterspell" }]);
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
    expect(body.recentPicks).toHaveLength(1);
    expect(body.recentPicks[0].cardName).toBe("Counterspell");
    expect(body.seatNames).toEqual({ "1": "Alice" });
    expect(body.matchCount).toBe(0);
    expect(body.totalMatches).toBe(45);
    // Board fields
    expect(body.picks).toHaveLength(1);
    expect(body.picks[0].cardName).toBe("Lightning Bolt");
    expect(body.picks[0].colorIdentity).toEqual(["R"]);
    expect(body.bannedCards).toEqual([]);
    // Sig included for short-circuit
    expect(body.liveSig).toBe(DEFAULT_SIG.sig);
  });

  it("returns the player names of a draft with no sheet, and nothing per-seat", async () => {
    mockDraftMeta({ sheet_id: null });
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    // getLiveStateSig runs first; sig "||" means no draft found — getDraftMeta returns []
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "||" });
    mockExecute.mockResolvedValueOnce({ rows: [] });

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/nope/live"), {
      params: Promise.resolve({ id: "nope" }),
    });

    expect(res.status).toBe(404);
  });

  it("sets no-cache header", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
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
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });

    expect(res.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("parses banned cards correctly", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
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
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "setup|0|" });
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
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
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
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    await GET(makeRequest("http://localhost:3000/api/drafts/test/live"), {
      params: Promise.resolve({ id: "test" }),
    });

    expect(mockGetOptedOutSeats).toHaveBeenCalledTimes(1);
    // Pick queries no longer take an opted-out-seats argument
    expect(mockGetRecentPicks).toHaveBeenCalledWith(expect.anything(), "test", 10);
    expect(mockGetPicksWithCardDetails).toHaveBeenCalledWith(expect.anything(), "test");
  });

  it("returns redactedSeats for a draft with opt-outs", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
    mockDraftMeta();
    mockGetOptedOutSeats.mockResolvedValue(new Set([5]));
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/d1/live"), {
      params: Promise.resolve({ id: "d1" }),
    });
    expect((await res.json()).redactedSeats).toEqual([5]);
  });

  it("returns an empty array when nothing is redacted", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
    mockDraftMeta();
    mockGetOptedOutSeats.mockResolvedValue(new Set());
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({});
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(makeRequest("http://localhost:3000/api/drafts/d1/live"), {
      params: Promise.resolve({ id: "d1" }),
    });
    expect((await res.json()).redactedSeats).toEqual([]);
  });

  it("sorts redactedSeats ascending regardless of Set insertion order", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 0, sig: "drafting|0|" });
    mockDraftMeta();
    // Insertion order deliberately descending — catches an implementation that
    // returns [...optedOutSeats] without sorting.
    mockGetOptedOutSeats.mockResolvedValue(new Set([7, 3, 5]));
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    // Server state: pickN=5, sig="drafting|2|Alice:Bob"
    const currentSig = "drafting|2|Alice:Bob";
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
    expect(mockGetRecentPicks).not.toHaveBeenCalled();
    expect(mockGetPicksWithCardDetails).not.toHaveBeenCalled();
    expect(mockGetMatchCount).not.toHaveBeenCalled();
    expect(mockGetSeatDisplayNames).not.toHaveBeenCalled();
  });

  it("does NOT short-circuit when since matches but sig differs (seat name change)", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 5, sig: "drafting|2|Alice:Charlie" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice", "2": "Charlie" });
    mockGetMatchCount.mockResolvedValueOnce(2);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    // Client sends the OLD sig (before the name change)
    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=5&sig=${encodeURIComponent("drafting|2|Alice:Bob")}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.seatNames).toEqual({ "1": "Alice", "2": "Charlie" });
    // Heavy queries were called
    expect(mockGetPicksWithCardDetails).toHaveBeenCalledTimes(1);
  });

  it("does NOT short-circuit when sig matches but pick number advanced", async () => {
    const sig = "drafting|2|Alice";
    // Server now has pickN=6; client sent since=5
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 6, sig });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 45, sig: "playing|0|Alice" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "playing", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(0);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=45&sig=${encodeURIComponent("drafting|0|Alice")}`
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
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 45, sig: "drafting|1|Alice" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetRecentPicks.mockResolvedValueOnce([]);
    mockGetSeatDisplayNames.mockResolvedValueOnce({ "1": "Alice" });
    mockGetMatchCount.mockResolvedValueOnce(1);
    mockGetPicksWithCardDetails.mockResolvedValueOnce([]);

    const res = await GET(
      makeRequest(
        `http://localhost:3000/api/drafts/test/live?since=45&sig=${encodeURIComponent("drafting|0|Alice")}`
      ),
      { params: Promise.resolve({ id: "test" }) }
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.unchanged).toBeUndefined();
    expect(body.matchCount).toBe(1);
  });

  it("does NOT short-circuit when no since/sig params are provided (first poll)", async () => {
    mockGetLiveStateSig.mockResolvedValueOnce({ latestPickN: 5, sig: "drafting|0|" });
    mockExecute.mockResolvedValueOnce({
      rows: [{ phase: "drafting", num_seats: 4, picks_per_player: 5, banned_cards: null }],
    });
    mockGetRecentPicks.mockResolvedValueOnce([]);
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
    expect(body.liveSig).toBe("drafting|0|");
  });
});
