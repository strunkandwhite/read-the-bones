import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  resolveToken,
  updateDisplayName,
  updateAutoPick,
  getSeatDisplayNames,
  getSeatSettings,
  getAllSeatSettings,
} from "./seatTokens";

function createMockClient() {
  return { execute: vi.fn() };
}

describe("resolveToken", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns { draftId, seat, autoPick, displayName } for a valid token", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [{ draft_id: "draft-1", seat: 3, auto_pick: 1, display_name: null }],
    });

    const result = await resolveToken(mockClient as never, "some-token");

    expect(result).toEqual({ draftId: "draft-1", seat: 3, autoPick: true, displayName: null });
    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("SELECT draft_id, seat, auto_pick, display_name"),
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

describe("updateAutoPick", () => {
  beforeEach(() => vi.clearAllMocks());

  it("calls UPDATE with 1 when enabled", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    await updateAutoPick(mockClient as never, "draft-1", 1, true);

    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("UPDATE seat_tokens SET auto_pick = ?"),
        args: [1, "draft-1", 1],
      })
    );
  });

  it("calls UPDATE with 0 when disabled", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    await updateAutoPick(mockClient as never, "draft-1", 2, false);

    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("UPDATE seat_tokens SET auto_pick = ?"),
        args: [0, "draft-1", 2],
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

describe("getAllSeatSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns a map of seat number to settings for all seats", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [
        { seat: 1, auto_pick: 1, display_name: "Alice" },
        { seat: 2, auto_pick: 0, display_name: null },
        { seat: 3, auto_pick: 1, display_name: "Charlie" },
      ],
    });

    const result = await getAllSeatSettings(mockClient as never, "draft-1");

    expect(result.size).toBe(3);
    expect(result.get(1)).toEqual({ autoPick: true, displayName: "Alice" });
    expect(result.get(2)).toEqual({ autoPick: false, displayName: null });
    expect(result.get(3)).toEqual({ autoPick: true, displayName: "Charlie" });
    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining(
          "SELECT seat, auto_pick, display_name FROM seat_tokens WHERE draft_id = ?"
        ),
        args: ["draft-1"],
      })
    );
  });

  it("returns an empty map when no seats exist", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    const result = await getAllSeatSettings(mockClient as never, "draft-1");

    expect(result.size).toBe(0);
  });
});

describe("getSeatSettings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns settings for an existing seat", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [{ auto_pick: 1, display_name: "Bob" }],
    });

    const result = await getSeatSettings(mockClient as never, "draft-1", 2);

    expect(result).toEqual({ autoPick: true, displayName: "Bob" });
    expect(mockClient.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sql: expect.stringContaining("SELECT auto_pick, display_name"),
        args: ["draft-1", 2],
      })
    );
  });

  it("returns null when seat not found", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({ rows: [] });

    const result = await getSeatSettings(mockClient as never, "draft-1", 99);

    expect(result).toBeNull();
  });

  it("returns autoPick false when auto_pick is 0", async () => {
    const mockClient = createMockClient();
    mockClient.execute.mockResolvedValue({
      rows: [{ auto_pick: 0, display_name: null }],
    });

    const result = await getSeatSettings(mockClient as never, "draft-1", 1);

    expect(result).toEqual({ autoPick: false, displayName: null });
  });
});
