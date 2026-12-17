/**
 * The viewer's decks and added cards, kept in this browser. Keys are scoped by
 * draft and seat, so one seat's cards never show under another's.
 */
import { migrateDeckState } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

function floatsKey(draftId: string, seat: number): string {
  return `localFloats:${draftId}:${seat}`;
}

function deckKey(draftId: string, seat: number): string {
  return `localDeckState:${draftId}:${seat}`;
}

/** Writes a value, reporting whether the browser kept it (storage can be full or blocked). */
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadFloats(draftId: string, seat: number): string[] {
  try {
    const raw = localStorage.getItem(floatsKey(draftId, seat));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c): c is string => typeof c === "string");
  } catch {
    return [];
  }
}

export function saveFloats(draftId: string, seat: number, floats: string[]): boolean {
  return write(floatsKey(draftId, seat), floats);
}

export function loadDeck(draftId: string, seat: number): DeckState | null {
  try {
    const raw = localStorage.getItem(deckKey(draftId, seat));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const candidate = parsed as DeckState;
    if (typeof candidate.zones !== "object" || candidate.zones === null) return null;
    // Identity comes from the key, so a mis-keyed blob cannot carry another
    // draft or seat into the store.
    return migrateDeckState({ ...candidate, draftId, seat });
  } catch {
    return null;
  }
}

/** Saves a deck under its own draft and seat. */
export function saveDeck(state: DeckState): boolean {
  if (!state.draftId) return false;
  return write(deckKey(state.draftId, state.seat), state);
}
