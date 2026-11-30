import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "./route";
import { NextRequest } from "next/server";
import * as queries from "@/core/db/queries";

vi.mock("@/core/db/queries");

function makeRequest(id: string, params: Record<string, string> = {}) {
  const url = new URL(`http://localhost:3000/api/drafts/${id}/available/ranked`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new NextRequest(url);
}

const emptyResult = {
  draft_id: "tarkir",
  before_pick_n: 50,
  total_available: 0,
  cards: [],
};

describe("GET /api/drafts/[id]/available/ranked", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires before_pick_n", async () => {
    const res = await GET(makeRequest("tarkir"), {
      params: Promise.resolve({ id: "tarkir" }),
    });
    expect(res.status).toBe(400);
  });

  it("passes all ranking options", async () => {
    vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
    const res = await GET(
      makeRequest("tarkir", {
        before_pick_n: "50",
        color: "R",
        deck_colors: "RW",
        limit: "10",
        sort_by: "win_rate",
      }),
      { params: Promise.resolve({ id: "tarkir" }) }
    );
    expect(res.status).toBe(200);
    expect(queries.rankAvailableCards).toHaveBeenCalledWith({
      draft_id: "tarkir",
      before_pick_n: 50,
      color: "R",
      type_contains: undefined,
      deck_colors: "RW",
      limit: 10,
      sort_by: "win_rate",
    });
  });

  it("clamps negative limit to 1 (prevents slice(0, negative) returning wrong results)", async () => {
    vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
    await GET(makeRequest("tarkir", { before_pick_n: "50", limit: "-5" }), {
      params: Promise.resolve({ id: "tarkir" }),
    });
    expect(queries.rankAvailableCards).toHaveBeenCalledWith(expect.objectContaining({ limit: 1 }));
  });

  it("clamps limit to 1000 maximum", async () => {
    vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
    await GET(makeRequest("tarkir", { before_pick_n: "50", limit: "9999" }), {
      params: Promise.resolve({ id: "tarkir" }),
    });
    expect(queries.rankAvailableCards).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1000 })
    );
  });

  it("uses default limit of 50 when limit is not provided", async () => {
    vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
    await GET(makeRequest("tarkir", { before_pick_n: "50" }), {
      params: Promise.resolve({ id: "tarkir" }),
    });
    expect(queries.rankAvailableCards).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });

  it.each(["bogus", "pick_value", "first_pick_score"])(
    "silently ignores unrecognized sort_by value %s without enabling timing (documented quirk)",
    async (sortBy) => {
      vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
      const res = await GET(makeRequest("tarkir", { before_pick_n: "50", sort_by: sortBy }), {
        params: Promise.resolve({ id: "tarkir" }),
      });
      expect(res.status).toBe(200);
      const callArgs = vi.mocked(queries.rankAvailableCards).mock.calls[0][0];
      expect(callArgs.sort_by).toBeUndefined();
      expect(callArgs.include_timing).toBeUndefined();
    }
  );

  describe("timing params (dev environment)", () => {
    it("passes seat and sort_by=gone_by_next_pick with include_timing", async () => {
      vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
      const res = await GET(
        makeRequest("tarkir", { before_pick_n: "50", seat: "3", sort_by: "gone_by_next_pick" }),
        { params: Promise.resolve({ id: "tarkir" }) }
      );
      expect(res.status).toBe(200);
      expect(queries.rankAvailableCards).toHaveBeenCalledWith(
        expect.objectContaining({ seat: 3, sort_by: "gone_by_next_pick", include_timing: true })
      );
    });

    it("enables timing when only seat is provided", async () => {
      vi.mocked(queries.rankAvailableCards).mockResolvedValue(emptyResult);
      await GET(makeRequest("tarkir", { before_pick_n: "50", seat: "2" }), {
        params: Promise.resolve({ id: "tarkir" }),
      });
      expect(queries.rankAvailableCards).toHaveBeenCalledWith(
        expect.objectContaining({ seat: 2, include_timing: true })
      );
    });

    it.each(["0", "-3"])("rejects seat %s with 400", async (seat) => {
      const res = await GET(makeRequest("tarkir", { before_pick_n: "50", seat }), {
        params: Promise.resolve({ id: "tarkir" }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("seat must be a positive integer (1-indexed)");
    });
  });

  describe("production gating (NODE_ENV, not Host header)", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    async function importProductionRoute() {
      // TIMING_ENABLED is read at module load, so re-import under the stub.
      vi.stubEnv("NODE_ENV", "production");
      vi.resetModules();
      const freshQueries = await import("@/core/db/queries");
      vi.mocked(freshQueries.rankAvailableCards).mockResolvedValue(emptyResult);
      const { GET: productionGet } = await import("./route");
      return { productionGet, freshQueries };
    }

    it.each<Record<string, string>>([{ seat: "1" }, { sort_by: "gone_by_next_pick" }])(
      "returns 400 for timing params %j in production",
      async (params) => {
        const { productionGet, freshQueries } = await importProductionRoute();
        const res = await productionGet(makeRequest("tarkir", { before_pick_n: "50", ...params }), {
          params: Promise.resolve({ id: "tarkir" }),
        });
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error).toBe("timing fields are not available in production");
        expect(freshQueries.rankAvailableCards).not.toHaveBeenCalled();
      }
    );

    it("still serves plain rankings in production", async () => {
      const { productionGet, freshQueries } = await importProductionRoute();
      const res = await productionGet(
        makeRequest("tarkir", { before_pick_n: "50", sort_by: "win_rate" }),
        { params: Promise.resolve({ id: "tarkir" }) }
      );
      expect(res.status).toBe(200);
      expect(freshQueries.rankAvailableCards).toHaveBeenCalledWith(
        expect.objectContaining({ sort_by: "win_rate" })
      );
      const callArgs = vi.mocked(freshQueries.rankAvailableCards).mock.calls[0][0];
      expect(callArgs.include_timing).toBeUndefined();
    });

    it("keeps ignoring invalid sort_by values in production (quirk unchanged)", async () => {
      const { productionGet, freshQueries } = await importProductionRoute();
      const res = await productionGet(
        makeRequest("tarkir", { before_pick_n: "50", sort_by: "bogus" }),
        { params: Promise.resolve({ id: "tarkir" }) }
      );
      expect(res.status).toBe(200);
      const callArgs = vi.mocked(freshQueries.rankAvailableCards).mock.calls[0][0];
      expect(callArgs.sort_by).toBeUndefined();
      expect(callArgs.include_timing).toBeUndefined();
    });
  });
});
