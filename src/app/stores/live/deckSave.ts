/**
 * Deck save action module: dispatchDeck, save machine (debounce/dirty/justHydrated
 * flags), fetchDeckState, flushDeckSave, syncDeckWithPicks, setDeckBuilderActive,
 * enterSharedView, peekSeat, leavePeek.
 *
 * All module-scoped mutable flags are encapsulated here.
 */
import { useDraftStore } from "../draftStore";
import { isAwaitingCardDetails, useCardStore } from "../cardStore";
import { computeMyDeckCardNames } from "../computeMyDeckCardNames";
import { loadLocalDeckState, saveLocalDeckState } from "./localDeck";
import { deckReducer, createEmptyDeckState } from "@/core/deckBuilder";
import type { DeckAction } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";
import type { SetState, GetState } from "../liveStore";

// ---------------------------------------------------------------------------
// Module-scoped refs for deck save debounce + shared-view sequencing
// ---------------------------------------------------------------------------

// Set to true by enterSharedView before calling setActiveDraft so the
// activeDraft subscription can tell that the draft switch is for shared-deck
// viewing and must NOT reset viewingSharedDeck back to false.
let enteringSharedView = false;

let deckDirty = false;
let deckSaveTimer: ReturnType<typeof setTimeout> | null = null;
let justHydrated = false;

let syncDeckTimer: ReturnType<typeof setTimeout> | null = null;

// Tracks which "<draftId>:<seat>" local deck is currently loaded, so the
// load subscription only reloads when the identity actually changes.
let loadedLocalKey: string | null = null;

const DECK_SAVE_DEBOUNCE_MS = 1000;
const DECK_SAVE_STATUS_RESET_MS = 2000;

// ---------------------------------------------------------------------------
// Exported flag accessors (for wiring.ts subscriptions and activeDraft handler)
// ---------------------------------------------------------------------------

export function getEnteringSharedView(): boolean {
  return enteringSharedView;
}

// ---------------------------------------------------------------------------
// Reset — called on draft switch
// ---------------------------------------------------------------------------

export function resetDeckSaveState(): void {
  deckDirty = false;
  justHydrated = false;
  if (deckSaveTimer) {
    clearTimeout(deckSaveTimer);
    deckSaveTimer = null;
  }
  if (syncDeckTimer) {
    clearTimeout(syncDeckTimer);
    syncDeckTimer = null;
  }
  loadedLocalKey = null;
}

// ---------------------------------------------------------------------------
// flushDeckSave — writes the deck to localStorage
// ---------------------------------------------------------------------------

function showDeckSaved(getLiveStore: () => { getState: GetState; setState: SetState }): void {
  getLiveStore().setState({ deckSaveStatus: "saved" });
  setTimeout(() => {
    if (getLiveStore().getState().deckSaveStatus === "saved") {
      getLiveStore().setState({ deckSaveStatus: "idle" });
    }
  }, DECK_SAVE_STATUS_RESET_MS);
}

function flushDeckSave(
  scheduledForDraft: string,
  getLiveStore: () => { getState: GetState; setState: SetState }
): void {
  const { deckState } = getLiveStore().getState();
  const { activeDraft, selectedSeat } = useDraftStore.getState();
  if (activeDraft !== scheduledForDraft) return;
  if (!activeDraft || !deckDirty) return;

  // deckState identity gates the write — before the stored deck is loaded the
  // state still carries draftId "" and must not be saved.
  if (selectedSeat === null || deckState.draftId !== activeDraft) return;
  saveLocalDeckState(deckState);
  deckDirty = false;
  showDeckSaved(getLiveStore);
}

// ---------------------------------------------------------------------------
// scheduleDeckSave
// ---------------------------------------------------------------------------

function scheduleDeckSave(getLiveStore: () => { getState: GetState; setState: SetState }): void {
  const draftIdAtSchedule = useDraftStore.getState().activeDraft ?? "";
  if (deckSaveTimer) clearTimeout(deckSaveTimer);
  deckSaveTimer = setTimeout(() => {
    deckSaveTimer = null;
    flushDeckSave(draftIdAtSchedule, getLiveStore);
  }, DECK_SAVE_DEBOUNCE_MS);
}

/** Save any unsent edit now, before the deck it belongs to is replaced. */
function flushPendingDeckSave(
  getLiveStore: () => { getState: GetState; setState: SetState }
): void {
  const { activeDraft } = useDraftStore.getState();
  if (!activeDraft || !deckSaveTimer) return;
  clearTimeout(deckSaveTimer);
  deckSaveTimer = null;
  flushDeckSave(activeDraft, getLiveStore);
}

// ---------------------------------------------------------------------------
// syncDeckWithPicks — called by subscriptions in liveStore.ts
// ---------------------------------------------------------------------------

export function makeSyncDeckWithPicks(get: GetState) {
  return (): void => {
    const {
      deckBuilderActive,
      deckReady,
      dispatchDeck,
      floatedCards,
      viewingSharedDeck,
      isPeekingSeat,
      deckState,
    } = get();
    const { scryfallDataMap, seatCardList } = useCardStore.getState();
    const { activeDraft, selectedSeat, board } = useDraftStore.getState();

    if (!deckBuilderActive || !deckReady) return;

    dispatchDeck({ type: "MIGRATE_ROWS", scryfallData: scryfallDataMap });

    // Shared snapshots are immutable — they get their rows split for display,
    // but must never be rebuilt from the viewer's picks.
    if (viewingSharedDeck) return;

    // The deck, the board and the cards load separately. Rebuilding before they
    // all describe the seat on screen would strip a saved arrangement, or fill
    // one seat's deck with another's picks.
    const isDeckOnScreen = deckState.draftId === activeDraft && deckState.seat === selectedSeat;
    if (!board || !isDeckOnScreen) return;

    const canonicalCards = computeMyDeckCardNames({
      picks: seatCardList ?? [],
      showFloats: !isPeekingSeat,
      floatedCards,
    });

    // A card with unknown details is filed under 0-1 mana and stays there.
    if (isAwaitingCardDetails(canonicalCards)) return;

    dispatchDeck({
      type: "REBUILD",
      canonicalCards,
      scryfallData: scryfallDataMap,
    });
  };
}

export function makeDebouncedSyncDeckWithPicks(syncDeckWithPicks: () => void) {
  return (): void => {
    if (syncDeckTimer) clearTimeout(syncDeckTimer);
    syncDeckTimer = setTimeout(syncDeckWithPicks, 50);
  };
}

// ---------------------------------------------------------------------------
// Action factory functions
// ---------------------------------------------------------------------------

export function makeDispatchDeck(
  set: SetState,
  get: GetState,
  getLiveStore: () => { getState: GetState; setState: SetState }
) {
  return (action: DeckAction): void => {
    if (action.type === "INIT_FROM_SNAPSHOT") {
      const prev = get().deckState;
      const next = deckReducer(prev, action);
      // Before set(): replacing the deck adds its seat's picks synchronously,
      // and that rebuild must not count as an edit to save.
      justHydrated = true;
      if (next !== prev) set({ deckState: next });
      return;
    }

    if (action.type === "REBUILD" && justHydrated) {
      justHydrated = false;
      const prev = get().deckState;
      const next = deckReducer(prev, action);
      if (next !== prev) set({ deckState: next });
      return;
    }

    const prev = get().deckState;
    const next = deckReducer(prev, action);
    if (next === prev) return;
    set({ deckState: next });

    if (get().viewingSharedDeck || get().isPeekingSeat) return;

    if (justHydrated) {
      justHydrated = false;
    }

    deckDirty = true;
    scheduleDeckSave(getLiveStore);
  };
}

export function makeSetDeckBuilderActive(set: SetState) {
  return (active: boolean): void => {
    set({ deckBuilderActive: active });
  };
}

export function makeEnterSharedView(set: SetState, get: GetState) {
  return (draftId: string, seat: number, sharedDeckState: DeckState): void => {
    // Set this eagerly, before switching draft/seat: the activeDraft subscription
    // (which otherwise sets viewingSharedDeck) does NOT fire when draftId/seat are
    // already the active ones, which would leave viewingSharedDeck false and let
    // the shared snapshot get persisted over the viewer's own local WIP deck.
    // The viewer's own floats are not part of the snapshot, and a same-draft
    // switch fires no subscription that would clear them.
    set({
      viewingSharedDeck: true,
      floatedCards: [],
      floatedCardsSet: new Set<string>(),
      floatedCardsKey: null,
    });
    enteringSharedView = true;
    try {
      useDraftStore.getState().setActiveDraft(draftId);
      useDraftStore.getState().setSelectedSeat(seat);
    } finally {
      enteringSharedView = false;
    }
    get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot: sharedDeckState });
    // The snapshot is the deck state — there is nothing further to load, and
    // fetchDeckState bails in shared view, so nothing else would ever set this.
    // Without it the deck sync never runs and a pre-split snapshot keeps its
    // non-creatures in the creature row.
    set({ deckReady: true });
  };
}

// ---------------------------------------------------------------------------
// makeShareDeck — POST /api/deck to create a shareable deck snapshot
// ---------------------------------------------------------------------------

/**
 * Posts the current deck state to /api/deck to create an immutable shareable
 * snapshot.  Returns the deck URL (ready to copy) on success, or throws on error.
 */
export function makeShareDeck(get: GetState) {
  return async (): Promise<string> => {
    const { deckState } = get();
    const response = await fetch("/api/deck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(deckState),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error ?? "Server error");
    }
    const { deckId } = (await response.json()) as { deckId: string };
    return `${window.location.origin}/?deck=${deckId}`;
  };
}

export function makeFetchDeckState(set: SetState, get: GetState) {
  return (): void => {
    if (get().viewingSharedDeck) return;
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!activeDraft) return;

    const showEmptyDeck = (seat: number) =>
      get().dispatchDeck({
        type: "INIT_FROM_SNAPSHOT",
        snapshot: createEmptyDeckState(activeDraft, seat),
      });

    if (get().isPeekingSeat) {
      showEmptyDeck(selectedSeat ?? 0);
    } else if (selectedSeat !== null) {
      // Restore from localStorage, or start empty with correct identity so
      // saves/share/header work.
      const stored = loadLocalDeckState(activeDraft, selectedSeat);
      if (stored) {
        get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot: stored });
      } else {
        showEmptyDeck(selectedSeat);
      }
    }

    deckDirty = false;
    set({ deckReady: true });
  };
}

// ---------------------------------------------------------------------------
// makeSyncLocalDeck — load trigger (draft or seat switch)
// ---------------------------------------------------------------------------

/**
 * Loads the selected seat's floats and deck state whenever the draft or seat
 * changes, saving any pending edit to the seat being left first.
 */
export function makeSyncLocalDeck(
  get: GetState,
  getLiveStore: () => { getState: GetState; setState: SetState }
) {
  return (): void => {
    if (get().viewingSharedDeck || get().isPeekingSeat) return;
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!activeDraft || selectedSeat === null) {
      loadedLocalKey = null;
      return;
    }
    const key = `${activeDraft}:${selectedSeat}`;
    if (key === loadedLocalKey) return;

    // The save key derives from deckState's own identity, so a pending edit
    // lands on the seat being left.
    flushPendingDeckSave(getLiveStore);

    loadedLocalKey = key;
    get().fetchFloatedCards();
    get().fetchDeckState();
  };
}

// ---------------------------------------------------------------------------
// makeSeatPeek — temporarily show any draft's seat
// ---------------------------------------------------------------------------

interface SeatPeekActions {
  peekSeat: (draftId: string, seat: number) => void;
  leavePeek: (draftId: string | null, seat: number | null) => void;
}

/**
 * Peeking shows a draft's seat exactly as drafted: built from its picks, never
 * loaded from or saved to an arrangement, and not remembered as the viewer's
 * selection. Leaving goes back to the given draft and seat as normal.
 */
export function makeSeatPeek(
  set: SetState,
  get: GetState,
  getLiveStore: () => { getState: GetState; setState: SetState },
  syncDeckIdentity: () => void
): SeatPeekActions {
  const showSeat = (draftId: string | null, seat: number | null, isPeekingSeat: boolean): void => {
    // A shared snapshot carries a real draft and seat, so saving it here would
    // store it as the viewer's own arrangement of that seat.
    if (!get().viewingSharedDeck) flushPendingDeckSave(getLiveStore);

    // Start from a blank deck even when the seat is already on screen: the same
    // seat looks different peeked at than it does arranged by the viewer.
    resetDeckSaveState();
    set({
      isPeekingSeat,
      viewingSharedDeck: false,
      floatedCards: [],
      floatedCardsSet: new Set<string>(),
      floatedCardsKey: null,
      deckState: createEmptyDeckState("", 0),
      deckReady: false,
    });

    useDraftStore.getState().setViewTarget(draftId, seat);
    // Selecting the pair already on screen fires no subscription.
    syncDeckIdentity();
    if (!get().deckReady) get().fetchDeckState();
  };

  return {
    peekSeat: (draftId, seat) => showSeat(draftId, seat, true),
    leavePeek: (draftId, seat) => showSeat(draftId, seat, false),
  };
}
