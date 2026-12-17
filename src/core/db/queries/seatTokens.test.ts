import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolveToken, updateDisplayName, getSeatDisplayNames } from "./seatTokens";

function createMockClient() {
  return { execute: vi.fn() };
}

describe("resolveToken", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns { draftId, seat, displayName } for a valid token", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [{ draft_id: "draft-1", seat: 3, display_name: null }],
    });

    const result = await resolveToken(mockClient as never, "some-token");

    expect(result).toEqual({ draftId: "draft-1", seat: 3, displayName: null });
    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("SELECT draft_id, seat, display_name"),
        args: ["some-token"],
      })
    );
  });

  it("returns null when no rows returned", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    const result = await resolveToken(mockClient as never, "bad-token");

    expect(result).toBeNull();
  });
});

describe("updateDisplayName", () => {
  beforeEach(() => vi.clearAllMocks());

  it("calls UPDATE with the display name", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    await updateDisplayName(mockClient as never, "draft-1", 3, "Bob");

    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("UPDATE seat_tokens SET display_name = ?"),
        args: ["Bob", "draft-1", 3],
      })
    );
  });
});

describe("getSeatDisplayNames", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns mapping of seat to display name, skipping nulls", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [
        { seat: 1, display_name: "Alice" },
        { seat: 2, display_name: null },
        { seat: 3, display_name: "Charlie" },
      ],
    });

    const result = await getSeatDisplayNames(mockClient as never, "draft-1");

    expect(result).toEqual({ "1": "Alice", "3": "Charlie" });
    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("SELECT seat, display_name FROM seat_tokens"),
        args: ["draft-1"],
      })
    );
  });

  it("returns empty object when no display names set", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [
        { seat: 1, display_name: null },
        { seat: 2, display_name: null },
      ],
    });

    const result = await getSeatDisplayNames(mockClient as never, "draft-1");

    expect(result).toEqual({});
  });
});
