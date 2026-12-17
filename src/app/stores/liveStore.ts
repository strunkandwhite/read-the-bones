import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";
import { useDraftStore, registerSeatTokenProvider, registerApplyMeData } from "./draftStore";
import type { LiveMeData } from "./draftStore";
import { useCardStore } from "./cardStore";
import { createEmptyDeckState, type DeckAction } from "@/core/deckBuilder";
import type { DeckState } from "@/core/types";

// Action modules
import { makeHydrateToken, makeFetchMySeat, makeUpdateDisplayName } from "./live/auth";
import {
  makeFetchFloatedCards,
  makeAddFloat,
  makeRemoveFloat,
  makeReconcileLocalFloats,
} from "./live/queueFloat";
import { makeReportMatch, makeDeleteMatch, type MatchReportParams } from "./live/picking";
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
  makeSyncDeckOwner,
  makeSeatPeek,
} from "./live/deckSave";

export type { DeckAction, MatchReportParams };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LiveStoreState {
  // Auth
  seatToken: string | null;
  mySeat: number | null;
  displayName: string | null;

  // Float
  floatedCards: string[];
  floatedCardsSet: Set<string>;
  // Identity ("<draftId>:<seat>") the local-mode float list was loaded/saved
  // for — guards reconcile against writing floats to the wrong key while a
  // seat/draft switch is mid-flight. Null outside local deck mode.
  floatedCardsKey: string | null;

  // Deck builder
  deckState: DeckState;
  deckReady: boolean;
  deckSaveStatus: "idle" | "saving" | "saved";
  deckBuilderActive: boolean;
  viewingSharedDeck: boolean;
  /** True while looking at a seat from the season view: read-only, as drafted. */
  isPeekingSeat: boolean;

  // Actions
  hydrateToken: (draftId: string) => void;
  fetchMySeat: () => Promise<void>;
  updateDisplayName: (name: string) => Promise<void>;

  // Float actions
  fetchFloatedCards: () => Promise<void>;
  addFloat: (cardName: string) => Promise<void>;
  removeFloat: (cardName: string) => Promise<void>;
  reconcileLocalFloats: () => void;

  // Match actions
  reportMatch: (params: MatchReportParams) => Promise<string | null>;
  deleteMatch: (opponentSeat: number) => Promise<string | null>;

  // Deck builder actions
  dispatchDeck: (action: DeckAction) => void;
  setDeckBuilderActive: (active: boolean) => void;
  fetchDeckState: () => Promise<void>;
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
    fetchFloatedCards: () => useLiveStore.getState().fetchFloatedCards(),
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
      seatToken: null,
      mySeat: null,
      displayName: null,

      floatedCards: [],
      floatedCardsSet: new Set<string>(),
      floatedCardsKey: null,

      deckState: createEmptyDeckState("", 0),
      deckReady: false,
      deckSaveStatus: "idle",
      deckBuilderActive: false,
      viewingSharedDeck: false,
      isPeekingSeat: false,

      // Auth actions
      hydrateToken: makeHydrateToken(boundSet),
      fetchMySeat: makeFetchMySeat(boundSet, get),
      updateDisplayName: makeUpdateDisplayName(boundSet, get),

      // Float actions
      fetchFloatedCards: makeFetchFloatedCards(boundSet, get),
      addFloat: makeAddFloat(boundSet, get, getLiveStoreRef),
      removeFloat: makeRemoveFloat(boundSet, get, getLiveStoreRef),
      reconcileLocalFloats: makeReconcileLocalFloats(boundSet, get),

      // Match actions
      reportMatch: makeReportMatch(get),
      deleteMatch: makeDeleteMatch(get),

      // Deck builder actions
      dispatchDeck: makeDispatchDeck(boundSet, get, getLiveStoreRef),
      setDeckBuilderActive: makeSetDeckBuilderActive(boundSet),
      enterSharedView: makeEnterSharedView(boundSet, get),
      ...makeSeatPeek(boundSet, get, getLiveStoreRef, () => syncDeckIdentity()),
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
        seatToken: null,
        mySeat: null,
        displayName: null,
        floatedCards: [],
        floatedCardsSet: new Set<string>(),
        floatedCardsKey: null,
        deckState: createEmptyDeckState("", 0),
        deckReady: false,
        deckSaveStatus: "idle",
        // Preserve viewingSharedDeck when enterSharedView signalled this switch
        viewingSharedDeck: getEnteringSharedView(),
      });
      useLiveStore.getState().hydrateToken(activeDraft);
      useLiveStore.getState().fetchMySeat();
      useLiveStore.getState().fetchFloatedCards();
      useLiveStore.getState().fetchDeckState();
    } else {
      resetDeckSaveState();
      useLiveStore.setState({
        seatToken: null,
        mySeat: null,
        displayName: null,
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
// Poll-integrated per-seat data
// ---------------------------------------------------------------------------
// When /live returns `me` data (authenticated callers with a valid seat token),
// apply it to the live store here — eliminating separate /float and /me poll
// requests. The server-side sig includes a per-seat freshness marker so
// cross-device float changes break the short-circuit and deliver fresh data.

function applyMeFromPoll(me: LiveMeData): void {
  const set = useLiveStore.setState;
  const get = useLiveStore.getState;

  // Guard against stale responses: if mySeat is already resolved and differs from
  // the incoming seat, skip.
  const { mySeat } = get();
  if (mySeat !== null && me.seat !== mySeat) return;

  // Resolve mySeat from the first authenticated /live response if not yet set.
  if (mySeat === null) {
    set({ mySeat: me.seat });
  }

  if (me.displayName !== undefined) {
    const prev = get().displayName;
    if (me.displayName !== prev) {
      set({ displayName: me.displayName });
    }
  }

  if (me.floatedCards !== null && me.floatedCards !== undefined) {
    const incoming = me.floatedCards;
    const prev = get().floatedCards;
    const changed = incoming.length !== prev.length || incoming.some((c, i) => c !== prev[i]);
    if (changed) {
      set({ floatedCards: incoming, floatedCardsSet: new Set(incoming) });
    }
  }
}

// Register providers with draftStore — avoids circular imports.
registerSeatTokenProvider(() => useLiveStore.getState().seatToken);
registerApplyMeData(applyMeFromPoll);

/** Exported for tests only — do not use in production code. */
export const _applyMeDataForTest = applyMeFromPoll;

// ---------------------------------------------------------------------------
// Deck builder sync (subscriptions absorbed from useDeckBuilderSync hook)
// ---------------------------------------------------------------------------

const syncDeckWithPicks = makeSyncDeckWithPicks(useLiveStore.getState);
const debouncedSyncDeckWithPicks = makeDebouncedSyncDeckWithPicks(syncDeckWithPicks);

// Sync deck with picks when card data changes. In local deck mode a synced
// pick can supersede a locally-added float (viewed seat picked it, or another
// seat took the last copy) — reconcile before the deck rebuild.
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
// failed or had nothing new.
useCardStore.subscribe(
  (state) => state.isLoading,
  (isLoading) => {
    if (!isLoading) syncDeckWithPicks();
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

// Rebuild deck when mySeat resolves (identity fix)
useLiveStore.subscribe(
  (state) => state.mySeat,
  () => debouncedSyncDeckWithPicks()
);

// Local deck mode (sheet drafts): load per-seat local floats + deck state when
// the board identifies the draft as sheet-based, and reload on seat switch.
const syncLocalDeck = makeSyncLocalDeck(useLiveStore.getState, getLiveStoreRef);

useDraftStore.subscribe(
  (state) =>
    `${state.activeDraft ?? ""}|${state.board?.isSheetDraft === true}|${state.selectedSeat ?? ""}`,
  () => syncLocalDeck()
);

// Live drafts: reload when the deck on screen belongs to a different seat than
// the one being viewed, and never mix in the viewer's own.
const syncDeckOwner = makeSyncDeckOwner(
  useLiveStore.getState,
  useLiveStore.setState as SetState,
  getLiveStoreRef
);

useDraftStore.subscribe(
  (state) =>
    `${state.activeDraft ?? ""}|${state.board?.isSheetDraft ?? ""}|${state.selectedSeat ?? ""}`,
  () => {
    syncDeckOwner();
    // A peeked seat's deck is in place before its board is, so the board
    // arriving is what makes it ready to fill.
    syncDeckWithPicks();
  }
);
useLiveStore.subscribe(
  (state) => state.mySeat,
  () => syncDeckOwner()
);

// A deck that loads, or is replaced by another seat's, after its picks arrived
// still needs them added. Not debounced: the deck would show empty meanwhile.
useLiveStore.subscribe(
  (state) => `${state.deckReady}|${state.deckState.draftId}|${state.deckState.seat}`,
  () => {
    if (useLiveStore.getState().deckReady) syncDeckWithPicks();
  }
);

function syncDeckIdentity(): void {
  syncLocalDeck();
  syncDeckOwner();
}
