import { NextRequest, NextResponse } from "next/server";
import { getClient } from "@/core/db/client";
import { authenticateSeat } from "@/core/tokenAuth";
import { getQueue, setQueue, type QueueEntry } from "@/core/db/queries/pickQueue";
import { resolveCardIds } from "@/core/db/queries/cards";
import { getDraftMeta } from "@/core/db/queries/drafts";
import { cardNameKey } from "@/core/cardNames";
import { NotFoundError } from "@/core/errors";
import { getRemainingCopies } from "@/core/db/queries/helpers";
import { addFloatedCards, removeFloatedCards } from "@/core/db/queries/floatedCards";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

// Maximum number of cards a seat's queue may contain. This bounds DB row count
// and prevents accidental queue bloat from scripted or buggy clients.
const QUEUE_CARD_CAP = 500;

export const GET = withApiErrors(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id: draftId } = await params;
    const client = await getClient();
    const { seat } = await authenticateSeat(client, request, draftId);
    const queue = await getQueue(client, draftId, seat);
    return NextResponse.json({ queue });
  },
  "[/api/drafts/[id]/queue] GET Error:"
);

export const PUT = withApiErrors(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id: draftId } = await params;
    const client = await getClient();
    const { seat } = await authenticateSeat(client, request, draftId);
    const body = await request.json();
    if (!Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be an array" }, { status: 400 });
    }

    // Validate and normalize each entry
    const validModes = new Set(["pause", "flow-through"]);
    const normalizedEntries: Array<{ mode: "pause" | "flow-through"; cardNames: string[] }> = [];
    for (const entry of body) {
      if (!entry || !Array.isArray(entry.cards) || entry.cards.length === 0) {
        return NextResponse.json(
          { error: "Each entry must have a non-empty cards array" },
          { status: 400 }
        );
      }
      const mode: "pause" | "flow-through" =
        entry.mode === "flow-through" ? "flow-through" : "pause";
      if (entry.mode !== undefined && !validModes.has(entry.mode)) {
        return NextResponse.json({ error: `Invalid mode: ${entry.mode}` }, { status: 400 });
      }
      const cardNames: string[] = entry.cards.map((c: string | { cardName: string }) =>
        typeof c === "string" ? c : c.cardName
      );
      normalizedEntries.push({ mode, cardNames });
    }

    // Flatten card names for total count check
    const allCardNames = normalizedEntries.flatMap((e) => e.cardNames);
    if (allCardNames.length > QUEUE_CARD_CAP) {
      return NextResponse.json(
        { error: `Queue cannot exceed ${QUEUE_CARD_CAP} cards` },
        { status: 400 }
      );
    }

    // Batch resolve card names to IDs
    const nameToId = await resolveCardIds(client, allCardNames);

    const draftMeta = await getDraftMeta(client, draftId);
    if (!draftMeta) throw new NotFoundError("Draft not found");
    const isBanned = (name: string) => draftMeta.bannedCardKeys.has(cardNameKey(name));

    // A banned card is dropped rather than rejected. The card table never
    // offers one, so the request that carries it is a seat editing a queue
    // that held the card before it was banned — and rejecting would fail every
    // save that seat makes until it found and removed the card.
    const newEntries: QueueEntry[] = [];
    for (const { mode, cardNames } of normalizedEntries) {
      const resolvedCards: Array<{ id: number; name: string }> = [];
      for (const name of cardNames) {
        const id = nameToId.get(name);
        if (id === undefined) {
          return NextResponse.json({ error: `Card not found: ${name}` }, { status: 400 });
        }
        if (isBanned(name)) continue;
        resolvedCards.push({ id, name });
      }
      if (resolvedCards.length > 0) newEntries.push({ mode, cards: resolvedCards });
    }
    const storedCardNames = newEntries.flatMap((entry) => entry.cards.map((card) => card.name));

    // Validate queued count per card doesn't exceed remaining copies.
    // Per-seat check only: other seats' queues are intentionally excluded —
    // two players can both queue the same card. trimExcessQueueEntries handles
    // cleanup after each pick reduces availability.
    const queuedCountById = new Map<number, number>();
    for (const entry of newEntries) {
      for (const card of entry.cards) {
        queuedCountById.set(card.id, (queuedCountById.get(card.id) ?? 0) + 1);
      }
    }
    if (queuedCountById.size > 0) {
      const remaining = await getRemainingCopies(client, draftId, [...queuedCountById.keys()]);
      for (const [cardId, count] of queuedCountById) {
        const avail = remaining.get(cardId) ?? 0;
        if (count > avail) {
          const name = [...nameToId.entries()].find(([, id]) => id === cardId)?.[0] ?? "unknown";
          return NextResponse.json(
            { error: `Cannot queue ${name} ${count}x — only ${avail} remaining` },
            { status: 400 }
          );
        }
      }
    }

    // Get old queue before replacing, to detect removed cards
    const oldQueue = await getQueue(client, draftId, seat);
    const oldCardNames = oldQueue.flatMap((entry) => entry.cards.map((c) => c.name));

    await setQueue(client, draftId, seat, newEntries);

    // Auto-float any cards that were removed from the queue — except a banned
    // one, which left because it cannot be picked, not because the seat is
    // still weighing it.
    const newCardNameSet = new Set(storedCardNames);
    const removedCardNames = oldCardNames.filter(
      (name) => !newCardNameSet.has(name) && !isBanned(name)
    );
    await addFloatedCards(client, draftId, seat, removedCardNames);

    // Auto-unfloat any cards that were added to the queue (queue supersedes float)
    const oldCardNameSet = new Set(oldCardNames);
    const addedCardNames = storedCardNames.filter((name) => !oldCardNameSet.has(name));
    await removeFloatedCards(client, draftId, seat, addedCardNames);

    const queue = await getQueue(client, draftId, seat);
    return NextResponse.json({ queue });
  },
  "[/api/drafts/[id]/queue] PUT Error:"
);
