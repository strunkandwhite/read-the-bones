import { describe, it, expect, vi, beforeEach } from "vitest";
import { PUT } from "./route";
import { NextRequest } from "next/server";
import { AuthError } from "@/core/errors";

vi.mock("@/core/db/client", () => ({
  getClient: vi.fn(() => Promise.resolve({ execute: vi.fn() })),
}));

const mockAuthenticateSeat = vi.fn();
vi.mock("@/core/tokenAuth", () => ({
  authenticateSeat: (...args: unknown[]) => mockAuthenticateSeat(...args),
}));

const mockUpdateDisplayName = vi.fn();
vi.mock("@/core/db/queries/seatTokens", () => ({
  updateDisplayName: (...args: unknown[]) => mockUpdateDisplayName(...args),
}));

function makeRequest(body: Record<string, unknown>, token = "test-token") {
  return new NextRequest(new URL("http://localhost:3000/api/drafts/test/seat-settings"), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { "X-Seat-Token": token } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("PUT /api/drafts/[id]/seat-settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("updates display_name and returns it", async () => {
    mockAuthenticateSeat.mockResolvedValueOnce({ seat: 1, displayName: null });
    mockUpdateDisplayName.mockResolvedValueOnce(undefined);

    const res = await PUT(makeRequest({ display_name: "Alice" }), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ seat: 1, displayName: "Alice" });
    expect(mockUpdateDisplayName).toHaveBeenCalledWith(expect.anything(), "test", 1, "Alice");
  });

  it("clears display_name when empty string is sent", async () => {
    mockAuthenticateSeat.mockResolvedValueOnce({ seat: 1, displayName: "Alice" });
    mockUpdateDisplayName.mockResolvedValueOnce(undefined);

    const res = await PUT(makeRequest({ display_name: "" }), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.displayName).toBeNull();
    expect(mockUpdateDisplayName).toHaveBeenCalledWith(expect.anything(), "test", 1, null);
  });

  it("returns the current name unchanged when display_name is absent", async () => {
    mockAuthenticateSeat.mockResolvedValueOnce({ seat: 2, displayName: "Bob" });

    const res = await PUT(makeRequest({}), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ seat: 2, displayName: "Bob" });
    expect(mockUpdateDisplayName).not.toHaveBeenCalled();
  });

  it("returns 401 without token", async () => {
    mockAuthenticateSeat.mockRejectedValueOnce(new AuthError("Missing seat token"));

    const res = await PUT(makeRequest({ display_name: "Alice" }, ""), {
      params: Promise.resolve({ id: "test" }),
    });

    expect(res.status).toBe(401);
  });

  it("returns 400 when display_name is not a string", async () => {
    mockAuthenticateSeat.mockResolvedValueOnce({ seat: 1, displayName: null });

    const res = await PUT(makeRequest({ display_name: 42 }), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("display_name must be a string");
    expect(mockUpdateDisplayName).not.toHaveBeenCalled();
  });

  it("returns 400 when display_name exceeds 50 characters", async () => {
    mockAuthenticateSeat.mockResolvedValueOnce({ seat: 1, displayName: null });

    const res = await PUT(makeRequest({ display_name: "a".repeat(51) }), {
      params: Promise.resolve({ id: "test" }),
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("display_name must be 50 characters or fewer");
    expect(mockUpdateDisplayName).not.toHaveBeenCalled();
  });
});
