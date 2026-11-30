import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import * as queries from "@/core/db/queries";

vi.mock("@/core/db/queries");

const partnersFixture = [{ cardName: "Beta", decksTogether: 6, decksWithCard: 9, expected: 3.2 }];

function requestFor(query: string): NextRequest {
  return new NextRequest(`http://localhost/api/cards/partners${query}`);
}

describe("GET /api/cards/partners", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("returns the partners for the card", async () => {
    vi.mocked(queries.getPartners).mockResolvedValue(partnersFixture);
    const { GET } = await import("./route");

    const res = await GET(requestFor("?card_name=Alpha"));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ partners: partnersFixture });
    expect(queries.getPartners).toHaveBeenCalledWith("Alpha");
  });

  it("returns 400 without card_name", async () => {
    const { GET } = await import("./route");

    const res = await GET(requestFor(""));

    expect(res.status).toBe(400);
    expect(queries.getPartners).not.toHaveBeenCalled();
  });

  it("returns 404 in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { GET } = await import("./route");

    const res = await GET(requestFor("?card_name=Alpha"));

    expect(res.status).toBe(404);
    expect(queries.getPartners).not.toHaveBeenCalled();
  });
});
