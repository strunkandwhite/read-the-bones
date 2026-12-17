import { create } from "zustand";
import { useDraftStore } from "./draftStore";
import { isAwaitingCardDetails, useCardStore } from "./cardStore";
import { loadDeck, loadFloats, saveDeck, saveFloats } from "./deckStorage";
import { createEmptyDeckState, deckReducer, type DeckAction } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

/**
 * - own: the viewer's arrangement of the selected seat, saved in this browser.
 * - peek: a seat as drafted, opened from the season view; read-only.
 * - shared: a snapshot opened from a share link; edits are not saved.
 */
type DeckView = "own" | "peek" | "shared";

interface DeckStoreState {
  deckState: DeckState;
  deckView: DeckView;
  /**
   * Cards the viewer added to the selected seat's deck builder ("floats"),
   * exactly as stored. Ones the seat has since picked, or that are fully
   * taken, stay here and are hidden by visibleFloats.
   */
  floatedCards: string[];
  deckSaveStatus: "idle" | "saved";
  /** Applies a user edit; in the viewer's own deck it is saved at once. */
  editDeck: (action: DeckAction) => void;
  addFloat: (cardName: string) => void;
  removeFloat: (cardName: string) => void;
  /** Shows a snapshot from a share link, selecting its draft and seat. */
  enterSharedView: (snapshot: DeckState) => void;
  /** Shows a seat as drafted, without loading or saving an arrangement. */
  peekSeat: (draftId: string, seat: number) => void;
  /** Closes a peek or a shared deck, showing this draft and seat's own deck. */
  showOwnDeck: (draftId: string | null, seat: number | null) => void;
  /** Creates a shareable snapshot via POST /api/deck and returns its URL. */
  shareDeck: () => Promise<string>;
}

const SAVED_STATUS_MS = 2000;
let savedStatusTimer: ReturnType<typeof setTimeout> | null = null;

/** Added cards still worth showing: each once, not among the picks, and not fully taken. */
export function visibleFloats(
  floatedCards: string[],
  picks: string[],
  taken: Set<string> | undefined
): string[] {
  const hidden = new Set(picks);
  const visible: string[] = [];
  for (const name of floatedCards) {
    if (hidden.has(name) || taken?.has(name)) continue;
    hidden.add(name);
    visible.push(name);
  }
  return visible;
}

function cardsIn(state: DeckState): string[] {
  return [
    ...Object.values(state.zones.deck).flat(),
    ...Object.values(state.zones.sideboard).flat(),
  ];
}

export const useDeckStore = create<DeckStoreState>()((set, get) => ({
  deckState: createEmptyDeckState("", 0),
  deckView: "own",
  floatedCards: [],
  deckSaveStatus: "idle",

  editDeck: (action) => {
    const { deckState, deckView } = get();
    const next = deckReducer(deckState, action);
    if (next === deckState) return;
    set({ deckState: next });
    if (deckView !== "own" || !saveDeck(next)) return;

    set({ deckSaveStatus: "saved" });
    if (savedStatusTimer) clearTimeout(savedStatusTimer);
    savedStatusTimer = setTimeout(() => set({ deckSaveStatus: "idle" }), SAVED_STATUS_MS);
  },

  addFloat: (cardName) =>
    changeFloats((floats) => (floats.includes(cardName) ? floats : [...floats, cardName])),

  removeFloat: (cardName) =>
    changeFloats((floats) =>
      floats.includes(cardName) ? floats.filter((name) => name !== cardName) : floats
    ),

  enterSharedView: (snapshot) => {
    const { setActiveDraft, setSelectedSeat } = useDraftStore.getState();
    setActiveDraft(snapshot.draftId);
    setSelectedSeat(snapshot.seat);
    set({ deckView: "shared", deckState: snapshot, floatedCards: [] });
    syncDeck();
  },

  peekSeat: (draftId, seat) => {
    useDraftStore.getState().setViewTarget(draftId, seat);
    set({ deckView: "peek", deckState: createEmptyDeckState(draftId, seat), floatedCards: [] });
    syncDeck();
  },

  showOwnDeck: (draftId, seat) => {
    useDraftStore.getState().setViewTarget(draftId, seat);
    // Selecting the pair already on screen fires no subscription.
    loadOwnDeck();
  },

  shareDeck: async () => {
    const response = await fetch("/api/deck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(get().deckState),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? "Server error");
    }
    const { deckId } = (await response.json()) as { deckId: string };
    return `${window.location.origin}/?deck=${deckId}`;
  },
}));

/** True once the deck describes the seat on screen and that draft's board has arrived. */
export function isDeckOnScreen(): boolean {
  const { board, activeDraft, selectedSeat } = useDraftStore.getState();
  const { deckState } = useDeckStore.getState();
  return board !== null && deckState.draftId === activeDraft && deckState.seat === selectedSeat;
}

function changeFloats(change: (floats: string[]) => string[]): void {
  const { deckView, floatedCards, deckState } = useDeckStore.getState();
  if (deckView !== "own" || useDraftStore.getState().selectedSeat === null) return;
  const next = change(floatedCards);
  if (next === floatedCards) return;
  useDeckStore.setState({ floatedCards: next });
  // The added cards were loaded with the deck, so they belong to its seat.
  saveFloats(deckState.draftId, deckState.seat, next);
  syncDeck();
}

/** Replaces the deck and added cards with the selected seat's own, from this browser. */
function loadOwnDeck(): void {
  const { activeDraft, selectedSeat } = useDraftStore.getState();
  if (!activeDraft || selectedSeat === null) {
    useDeckStore.setState({
      deckView: "own",
      deckSaveStatus: "idle",
      floatedCards: [],
      deckState: createEmptyDeckState("", 0),
    });
    return;
  }
  useDeckStore.setState({
    deckView: "own",
    deckSaveStatus: "idle",
    floatedCards: loadFloats(activeDraft, selectedSeat),
    deckState:
      loadDeck(activeDraft, selectedSeat) ?? createEmptyDeckState(activeDraft, selectedSeat),
  });
  syncDeck();
}

/**
 * Brings the deck on screen up to date: splits a pre-split deck's rows and,
 * outside a shared snapshot, fills in the seat's picks and visible added cards.
 * Changes only the screen, never storage.
 */
function syncDeck(): void {
  const { deckView, deckState, floatedCards } = useDeckStore.getState();
  const isShared = deckView === "shared";
  if (!isShared && !isDeckOnScreen()) return;

  const { seatCardList, takenCardNamesSet, isLoading, scryfallDataMap } = useCardStore.getState();
  const picks = seatCardList ?? [];
  // While cards load, copy counts may still be another draft's.
  const taken = isLoading ? undefined : takenCardNamesSet;
  const currentCards = cardsIn(deckState);
  const wanted = isShared ? currentCards : [...picks, ...visibleFloats(floatedCards, picks, taken)];
  // A card filed before its details arrive lands under 0-1 mana and stays there.
  if (isAwaitingCardDetails([...currentCards, ...wanted])) return;

  let next = deckReducer(deckState, { type: "MIGRATE_ROWS", scryfallData: scryfallDataMap });
  if (!isShared) {
    next = deckReducer(next, {
      type: "REBUILD",
      canonicalCards: wanted,
      scryfallData: scryfallDataMap,
    });
  }
  if (next !== deckState) useDeckStore.setState({ deckState: next });
}

// The deck follows four signals. cardStore is imported above, so its own
// subscriptions run first and seatCardList is current when these do.
//   1. activeDraft or selectedSeat → loadOwnDeck (the subscription that keeps
//      the deck and added cards with the seat on screen)
//   2. seatCardList → syncDeck (picks changed; also fires when a board arrives)
//   3. scryfallDataMap → syncDeck (card details arrived to file cards by)
//   4. isLoading becoming false → syncDeck (picks waiting for card details can
//      be filed, and copy counts are now this draft's, so taken added cards hide)
useDraftStore.subscribe((state) => [state.activeDraft, state.selectedSeat] as const, loadOwnDeck, {
  equalityFn: (a, b) => a[0] === b[0] && a[1] === b[1],
});
useCardStore.subscribe((state) => state.seatCardList, syncDeck);
useCardStore.subscribe((state) => state.scryfallDataMap, syncDeck);
useCardStore.subscribe(
  (state) => state.isLoading,
  (isLoading) => {
    if (!isLoading) syncDeck();
  }
);
