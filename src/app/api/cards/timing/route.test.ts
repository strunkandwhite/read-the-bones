import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "./route";
import * as queries from "@/core/db/queries";
import type { TimingTableResult } from "@/core/db/queries";

vi.mock("@/core/db/queries");

const timingTableFixture: TimingTableResult = {
  cards: [
    {
      card_name: "Lightning Bolt",
      geomean: 12.3,
      sigma: 0.6,
      usual_range: { low: 6, high: 26 },
    },
  ],
  model: { pooledSigma: 0.7, overdueHazard: 0.2, maxTotalPicks: 540 },
};

describe("GET /api/cards/timing", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the timing table", async () => {
    vi.mocked(queries.getTimingTable).mockResolvedValue(timingTableFixture);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(timingTableFixture);
  });

  describe("NODE_ENV gating", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it("returns 404 in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.resetModules();
      const { GET: productionGet } = await import("./route");

      const res = await productionGet();

      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "Not found" });
      expect(queries.getTimingTable).not.toHaveBeenCalled();
    });
  });

  it("returns 500 when the query throws", async () => {
    vi.mocked(queries.getTimingTable).mockRejectedValueOnce(new Error("DB error"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Internal server error" });
    consoleError.mockRestore();
  });
});
