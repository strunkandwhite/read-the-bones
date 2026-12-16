import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";
import * as queries from "@/core/db/queries";

vi.mock("@/core/db/queries");
vi.mock("@/core/db/client", () => ({
  getClient: vi.fn().mockResolvedValue({}),
}));

function getSeasonRoute(date: string) {
  return GET(new NextRequest(new URL(`http://localhost:3000/api/seasons/${date}`)), {
    params: Promise.resolve({ date }),
  });
}

describe("GET /api/seasons/[date]", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the season, cached at the CDN for a minute", async () => {
    const season = { date: "2026-12-05", dates: ["2026-12-05"], pods: [] };
    vi.mocked(queries.getSeason).mockResolvedValue(season);

    const res = await getSeasonRoute("2026-12-05");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(season);
    expect(queries.getSeason).toHaveBeenCalledWith(expect.anything(), "2026-12-05");
    expect(res.headers.get("Cache-Control")).toBe("public, s-maxage=60, stale-while-revalidate=60");
  });

  it("returns 404 when no drafts ran on that date", async () => {
    vi.mocked(queries.getSeason).mockResolvedValue(null);

    const res = await getSeasonRoute("2020-01-01");

    expect(res.status).toBe(404);
    expect(await res.json()).toHaveProperty("error");
  });

  it("returns 500 when the query throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(queries.getSeason).mockRejectedValue(new Error("DB error"));

    expect((await getSeasonRoute("latest")).status).toBe(500);
  });
});
