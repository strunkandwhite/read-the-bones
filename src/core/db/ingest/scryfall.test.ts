import { describe, it, expect } from "vitest";
import { backfillScryfallData } from "./scryfall";
import { createMemDb, insertCard } from "../__tests__/testDb";
import { cardNameKey } from "../../cardNames";
import type { ScryCard } from "../../types";

function scryCard(name: string, typeLine: string): ScryCard {
  return {
    name,
    imageUri: "",
    manaCost: "",
    manaValue: 0,
    typeLine,
    colors: [],
    colorIdentity: [],
    oracleText: "",
  };
}

/** Builds a cache keyed the way loadScryfallCache keys it. */
function cacheOf(...cards: ScryCard[]): Map<string, ScryCard> {
  return new Map(cards.map((card) => [cardNameKey(card.name), card]));
}

async function storedTypeLine(
  client: Awaited<ReturnType<typeof createMemDb>>,
  cardId: number
): Promise<string | null> {
  const result = await client.execute({
    sql: "SELECT scryfall_json FROM cards WHERE card_id = ?",
    args: [cardId],
  });
  const json = result.rows[0].scryfall_json as string | null;
  return json ? (JSON.parse(json).type_line as string) : null;
}

describe("backfillScryfallData", () => {
  it("fills in a single-faced card missing Scryfall data", async () => {
    const client = await createMemDb();
    await insertCard(client, 1, "Lightning Bolt");

    const updated = await backfillScryfallData(client, cacheOf(scryCard("Lightning Bolt", "Instant")));

    expect(updated).toBe(1);
    expect(await storedTypeLine(client, 1)).toBe("Instant");
  });

  it("fills in a split card stored under its full name", async () => {
    const client = await createMemDb();
    await insertCard(client, 1, "Life // Death");

    const updated = await backfillScryfallData(
      client,
      cacheOf(scryCard("Life // Death", "Sorcery // Sorcery"))
    );

    expect(updated).toBe(1);
    expect(await storedTypeLine(client, 1)).toBe("Sorcery // Sorcery");
  });

  it("leaves a card alone when the cache has no entry for it", async () => {
    const client = await createMemDb();
    await insertCard(client, 1, "Card");

    const updated = await backfillScryfallData(client, cacheOf(scryCard("Lightning Bolt", "Instant")));

    expect(updated).toBe(0);
    expect(await storedTypeLine(client, 1)).toBeNull();
  });
});
