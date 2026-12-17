import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { useDraftStore } from "./draftStore";
import { useCardStore } from "./cardStore";
import { createEmptyDeckState, type DeckAction } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

// Action modules
import {
  makeFetchFloatedCards,
  makeAddFloat,
  makeRemoveFloat,
  makeReconcileLocalFloats,
} from "./live/queueFloat";
import {
  resetDeckSaveState,
  getEnteringSharedView,
  makeDispatchDeck,
  makeSetDeckBuilderActive,
  makeEnterSharedView,
  makeFetchDeckState,
  makeSyncDeckWithPicks,
  makeDebouncedSyncDeckWithPicks,
  makeShareDeck,
  makeSyncLocalDeck,
  makeSeatPeek,
} from "./live/deckSave";

export type { DeckAction };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LiveStoreState {
  // Float
  floatedCards: string[];
  floatedCardsSet: Set<string>;
  // Identity ("<draftId>:<seat>") the float list was loaded/saved for — guards
  // reconcile against writing floats to the wrong key while a seat/draft
  // switch is mid-flight. Null until a seat's floats are loaded.
  floatedCardsKey: string | null;

  // Deck builder
  deckState: DeckState;
  deckReady: boolean;
  deckSaveStatus: "idle" | "saved";
  deckBuilderActive: boolean;
  viewingSharedDeck: boolean;
  /** True while looking at a seat from the season view: read-only, as drafted. */
  isPeekingSeat: boolean;

  // Float actions
  fetchFloatedCards: () => void;
  addFloat: (cardName: string) => void;
  removeFloat: (cardName: string) => void;
  reconcileLocalFloats: () => void;

  // Deck builder actions
  dispatchDeck: (action: DeckAction) => void;
  setDeckBuilderActive: (active: boolean) => void;
  fetchDeckState: () => void;
  enterSharedView: (draftId: string, seat: number, deckState: DeckState) => void;
  /** Shows a seat as drafted, without remembering it as the viewer's selection. */
  peekSeat: (draftId: string, seat: number) => void;
  /** Ends a peek, going back to the viewer's own draft and seat. */
  leavePeek: (draftId: string | null, seat: number | null) => void;
  /** Creates a shareable deck snapshot via POST /api/deck. Returns the share URL. */
  shareDeck: () => Promise<string>;
}

// ---------------------------------------------------------------------------
// SetState / GetState convenience types (used by action modules)
// ---------------------------------------------------------------------------

export type SetState = (partial: Partial<LiveStoreState>) => void;
export type GetState = () => LiveStoreState;

// ---------------------------------------------------------------------------
// _resetDeckState — exported for tests
// ---------------------------------------------------------------------------

export function _resetDeckState() {
  resetDeckSaveState();
}

// ---------------------------------------------------------------------------
// getLiveStoreRef — lazy accessor passed to modules needing setState/getState.
// Using a function (not a direct variable) breaks the circular reference at
// module evaluation time: modules capture the function reference; liveStore
// is created before any call is actually made.
// ---------------------------------------------------------------------------

function getLiveStoreRef() {
  return {
    getState: useLiveStore.getState,
    setState: useLiveStore.setState as SetState,
  };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useLiveStore = create<LiveStoreState>()(
  subscribeWithSelector((set, get): LiveStoreState => {
    const boundSet = set as unknown as SetState;

    return {
      // Initial state
      floatedCards: [],
      floatedCardsSet: new Set<string>(),
      floatedCardsKey: null,

      deckState: createEmptyDeckState("", 0),
      deckReady: false,
      deckSaveStatus: "idle",
      deckBuilderActive: false,
      viewingSharedDeck: false,
      isPeekingSeat: false,

      // Float actions
      fetchFloatedCards: makeFetchFloatedCards(boundSet, get),
      addFloat: makeAddFloat(boundSet, get),
      removeFloat: makeRemoveFloat(boundSet, get),
      reconcileLocalFloats: makeReconcileLocalFloats(boundSet, get),

      // Deck builder actions
      dispatchDeck: makeDispatchDeck(boundSet, get, getLiveStoreRef),
      setDeckBuilderActive: makeSetDeckBuilderActive(boundSet),
      enterSharedView: makeEnterSharedView(boundSet, get),
      ...makeSeatPeek(boundSet, get, getLiveStoreRef, () => syncLocalDeck()),
      fetchDeckState: makeFetchDeckState(boundSet, get),
      shareDeck: makeShareDeck(get),
    };
  })
);

// ---------------------------------------------------------------------------
// Cross-store subscription: react to activeDraft changes
// ---------------------------------------------------------------------------

useDraftStore.subscribe(
  (state) => state.activeDraft,
  (activeDraft) => {
    if (activeDraft) {
      resetDeckSaveState();
      useLiveStore.setState({
        floatedCards: [],
        floatedCardsSet: new Set<string>(),
        floatedCardsKey: null,
        deckState: createEmptyDeckState("", 0),
        deckReady: false,
        deckSaveStatus: "idle",
        // Preserve viewingSharedDeck when enterSharedView signalled this switch
        viewingSharedDeck: getEnteringSharedView(),
      });
      useLiveStore.getState().fetchDeckState();
    } else {
      resetDeckSaveState();
      useLiveStore.setState({
        floatedCards: [],
        floatedCardsSet: new Set<string>(),
        floatedCardsKey: null,
        deckState: createEmptyDeckState("", 0),
        deckReady: false,
        deckSaveStatus: "idle",
        deckBuilderActive: false,
        viewingSharedDeck: false,
      });
    }
  }
);

// ---------------------------------------------------------------------------
// Deck builder sync (subscriptions absorbed from useDeckBuilderSync hook)
// ---------------------------------------------------------------------------

const syncDeckWithPicks = makeSyncDeckWithPicks(useLiveStore.getState);
const debouncedSyncDeckWithPicks = makeDebouncedSyncDeckWithPicks(syncDeckWithPicks);

// Sync deck with picks when card data changes. A synced pick can supersede a
// float (viewed seat picked it, or another seat took the last copy) —
// reconcile before the deck rebuild.
useCardStore.subscribe(
  (state) => state.seatCardList,
  () => {
    useLiveStore.getState().reconcileLocalFloats();
    debouncedSyncDeckWithPicks();
  }
);

// Sync deck when card data arrives. A deck opened before Scryfall data lands
// cannot be classified into creature/non-creature rows yet, so the row
// migration has to wait for the map.
useCardStore.subscribe(
  (state) => state.scryfallDataMap,
  () => syncDeckWithPicks()
);

// Picks held back for card details are added once the fetch ends, even if it
// failed or had nothing new. Floats wait for the same fetch before being
// reconciled, so they are reconciled here too.
useCardStore.subscribe(
  (state) => state.isLoading,
  (isLoading) => {
    if (isLoading) return;
    useLiveStore.getState().reconcileLocalFloats();
    syncDeckWithPicks();
  }
);

// Rebuild deck when deck builder is activated. Not debounced: the builder is
// already on screen.
useLiveStore.subscribe(
  (state) => state.deckBuilderActive,
  (active) => {
    if (active) {
      syncDeckWithPicks();
    }
  }
);

// Rebuild deck when float state changes
useLiveStore.subscribe(
  (state) => state.floatedCards,
  () => debouncedSyncDeckWithPicks()
);

// Load the selected seat's floats and deck when the draft or seat changes,
// then fill it once the board is there. A peeked seat's deck is in place
// before its board is, so the board arriving is what makes it ready to fill.
const syncLocalDeck = makeSyncLocalDeck(useLiveStore.getState, getLiveStoreRef);

useDraftStore.subscribe(
  (state) => `${state.activeDraft ?? ""}|${state.board !== null}|${state.selectedSeat ?? ""}`,
  () => {
    syncLocalDeck();
    syncDeckWithPicks();
  }
);

// A deck that loads, or is replaced by another seat's, after its picks arrived
// still needs them added. Not debounced: the deck would show empty meanwhile.
useLiveStore.subscribe(
  (state) => `${state.deckReady}|${state.deckState.draftId}|${state.deckState.seat}`,
  () => {
    if (useLiveStore.getState().deckReady) syncDeckWithPicks();
  }
);
