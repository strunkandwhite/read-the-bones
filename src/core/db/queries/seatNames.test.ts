import { describe, it, expect, vi, beforeEach } from "vitest";
import { getSeatDisplayNames } from "./seatNames";

function createMockClient() {
  return { execute: vi.fn() };
}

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
