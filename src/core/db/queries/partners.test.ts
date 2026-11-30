import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Client } from "@libsql/client";
import {
  createMemDb,
  insertCard,
  insertDraft,
  insertDeckCard,
  insertCubeSnapshot,
} from "../__tests__/testDb";
import { getPartners, _resetPartnersCache } from "./partners";

let db: Client;

vi.mock("../client", () => ({
  getClient: vi.fn(async () => db),
}));

const SPELL = { type_line: "Creature — Human", color_identity: ["W"] };
const LAND = { type_line: "Land", color_identity: [] };

async function addDeckHash(draftId: string, seat: number, hash = "h"): Promise<void> {
  await db.execute({
    sql: `INSERT INTO deck_hashes (draft_id, seat, hash) VALUES (?, ?, ?)`,
    args: [draftId, seat, hash],
  });
}

async function addDeck(draftId: string, seat: number, cardIds: number[]): Promise<void> {
  for (const cardId of cardIds) await insertDeckCard(db, draftId, seat, cardId, "deck");
  await addDeckHash(draftId, seat);
}

/** Seats firstSeat..lastSeat each maindeck the same cards. */
async function addDecks(
  draftId: string,
  firstSeat: number,
  lastSeat: number,
  cardIds: number[]
): Promise<void> {
  for (let seat = firstSeat; seat <= lastSeat; seat++) await addDeck(draftId, seat, cardIds);
}

beforeEach(async () => {
  db = await createMemDb();
  await insertCubeSnapshot(db, 1);
  _resetPartnersCache();
});

describe("getPartners", () => {
  it("pairs cards across stats-phase decks, ignoring lands and sideboards", async () => {
    await insertDraft(db, "d1");
    await insertCard(db, 1, "Alpha", { scryfallJson: SPELL });
    await insertCard(db, 2, "Beta", { scryfallJson: SPELL });
    await insertCard(db, 3, "Plains", { scryfallJson: LAND });
    await insertCard(db, 4, "Gamma", { scryfallJson: SPELL });
    // Beta appears only beside Alpha, which is more often than one color label explains.
    await addDecks("d1", 1, 5, [1, 2, 3]);
    await addDecks("d1", 6, 6, [1, 4]);
    await addDecks("d1", 7, 10, [4]);
    await insertDeckCard(db, "d1", 1, 4, "sideboard");

    const partners = await getPartners("Alpha");

    expect(partners.map((entry) => entry.cardName)).toEqual(["Beta"]);
    expect(partners[0].decksTogether).toBe(5);
    expect(partners[0].decksWithCard).toBe(6);
  });

  it("matches the requested card regardless of case or double-faced naming", async () => {
    await insertDraft(db, "d1");
    await insertCard(db, 1, "Brazen Borrower // Petty Theft", { scryfallJson: SPELL });
    await insertCard(db, 2, "Beta", { scryfallJson: SPELL });
    await insertCard(db, 3, "Gamma", { scryfallJson: SPELL });
    await addDecks("d1", 1, 5, [1, 2]);
    await addDecks("d1", 6, 10, [3]);

    for (const spelling of ["brazen borrower", "Brazen Borrower // Petty Theft"]) {
      const partners = await getPartners(spelling);
      expect(partners.map((entry) => entry.cardName)).toEqual(["Beta"]);
    }
  });

  it("only uses decks from drafts that count for stats", async () => {
    await insertDraft(db, "live", { phase: "drafting" });
    await insertCard(db, 1, "Alpha", { scryfallJson: SPELL });
    await insertCard(db, 2, "Beta", { scryfallJson: SPELL });
    await insertCard(db, 3, "Gamma", { scryfallJson: SPELL });
    await addDecks("live", 1, 5, [1, 2]);
    await addDecks("live", 6, 10, [3]);

    expect(await getPartners("Alpha")).toEqual([]);
  });

  it("returns the memoized table until a deck hash changes", async () => {
    await insertDraft(db, "d1");
    await insertCard(db, 1, "Alpha", { scryfallJson: SPELL });
    await insertCard(db, 2, "Beta", { scryfallJson: SPELL });
    await insertCard(db, 3, "Gamma", { scryfallJson: SPELL });
    await addDecks("d1", 1, 5, [1, 2]);
    await addDecks("d1", 6, 10, [3]);
    expect((await getPartners("Alpha"))[0].decksWithCard).toBe(5);

    await insertDeckCard(db, "d1", 11, 1, "deck");
    await insertDeckCard(db, "d1", 11, 3, "deck");
    expect((await getPartners("Alpha"))[0].decksWithCard).toBe(5);

    await addDeckHash("d1", 11);
    expect((await getPartners("Alpha"))[0].decksWithCard).toBe(6);
  });

  it("returns nothing for a card that is not in any deck", async () => {
    expect(await getPartners("Nope")).toEqual([]);
  });
});
