import { describe, it, expect, vi, beforeEach } from "vitest";
import { getFloatedCards, addFloatedCard, removeFloatedCard } from "./floatedCards";

describe("floatedCards queries", () => {
  let mockClient: { execute: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockClient = { execute: vi.fn() };
  });

  describe("getFloatedCards", () => {
    it("returns floated card names for a draft and seat", async () => {
      mockClient.execute.mockResolvedValue({
        rows: [{ card_name: "Lightning Bolt" }, { card_name: "Counterspell" }],
      });
      const result = await getFloatedCards(mockClient as any, "draft-1", 1);
      expect(result).toEqual(["Lightning Bolt", "Counterspell"]);
      expect(mockClient.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          sql: expect.stringContaining("floated_cards"),
        })
      );
    });

    it("returns empty array when no floated cards", async () => {
      mockClient.execute.mockResolvedValue({ rows: [] });
      const result = await getFloatedCards(mockClient as any, "draft-1", 1);
      expect(result).toEqual([]);
    });
  });

  describe("addFloatedCard", () => {
    it("executes without error when adding a card (idempotent — duplicate calls are ignored)", async () => {
      mockClient.execute.mockResolvedValue({ rows: [] });
      // First insert
      await addFloatedCard(mockClient as any, "draft-1", 1, "Lightning Bolt");
      // Second insert for same card — must not throw (duplicate-safe semantics)
      await expect(
        addFloatedCard(mockClient as any, "draft-1", 1, "Lightning Bolt")
      ).resolves.not.toThrow();
      expect(mockClient.execute).toHaveBeenCalledTimes(2);
    });
  });

  describe("removeFloatedCard", () => {
    it("deletes a floated card row", async () => {
      mockClient.execute.mockResolvedValue({ rows: [] });
      await removeFloatedCard(mockClient as any, "draft-1", 1, "Lightning Bolt");
      expect(mockClient.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          sql: expect.stringContaining("DELETE"),
          args: expect.arrayContaining(["draft-1", 1, "Lightning Bolt"]),
        })
      );
    });
  });
});
