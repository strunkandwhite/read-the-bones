/**
 * Deck save action module: dispatchDeck, save machine (debounce/dirty/inFlight/pending/
 * justHydrated flags), fetchDeckState, flushDeckSave, syncDeckWithPicks,
 * setDeckBuilderActive, enterSharedView, peekSeat, syncDeckOwner.
 *
 * All module-scoped mutable flags are encapsulated here.
 */
import { useDraftStore } from "../draftStore";
import { useCardStore } from "../cardStore";
import { computeMyDeckCardNames } from "../computeMyDeckCardNames";
import { getLocalDeckMode, loadLocalDeckState, saveLocalDeckState } from "./localDeck";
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
let deckInFlight = false;
let deckPendingSave = false;
let deckSaveTimer: ReturnType<typeof setTimeout> | null = null;
let justHydrated = false;

let syncDeckTimer: ReturnType<typeof setTimeout> | null = null;

// Tracks which "<draftId>:<seat>" local deck is currently loaded, so the
// local-mode subscription only reloads when the identity actually changes.
let loadedLocalKey: string | null = null;

const DECK_SAVE_DEBOUNCE_MS = 1000;
const DECK_SAVE_STATUS_RESET_MS = 2000;
// After a network error, wait before retrying the save so a brief outage
// doesn't immediately hammer the server.
const DECK_SAVE_RETRY_DELAY_MS = 5000;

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
  deckInFlight = false;
  deckPendingSave = false;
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
// Whose deck is on screen
// ---------------------------------------------------------------------------

/**
 * True when the deck builder shows a live-draft seat the viewer does not own.
 * Such a deck is built from the seat's picks alone and is never saved: the
 * server stores one deck per token, so loading or saving here would read or
 * overwrite the viewer's own.
 *
 * False while ownership is undecided (the token's seat or the board has not
 * arrived). Claiming an unidentified draft early would let a sheet draft's
 * empty deck be saved over its stored local one.
 */
function isViewingUnownedSeat(get: GetState): boolean {
  const { seatToken, mySeat } = get();
  const { selectedSeat, board } = useDraftStore.getState();
  if (selectedSeat === null) return false;
  if (seatToken) return mySeat !== null && mySeat !== selectedSeat;
  return board?.isSheetDraft === false;
}

// ---------------------------------------------------------------------------
// flushDeckSave — the actual HTTP PUT
// ---------------------------------------------------------------------------

async function flushDeckSave(
  scheduledForDraft: string,
  getLiveStore: () => { getState: GetState; setState: SetState }
): Promise<void> {
  const { seatToken, mySeat, deckState } = getLiveStore().getState();
  const activeDraft = useDraftStore.getState().activeDraft;
  if (activeDraft !== scheduledForDraft) return;
  if (!activeDraft || !deckDirty || deckInFlight) return;

  if (!seatToken) {
    // Local deck mode (sheet drafts): persist to localStorage instead of the
    // API. deckState identity gates the write — before the local snapshot is
    // initialized the state still carries draftId "" and must not be saved.
    if (!getLocalDeckMode() || deckState.draftId !== activeDraft) return;
    saveLocalDeckState(deckState);
    deckDirty = false;
    getLiveStore().setState({ deckSaveStatus: "saved" });
    setTimeout(() => {
      if (getLiveStore().getState().deckSaveStatus === "saved") {
        getLiveStore().setState({ deckSaveStatus: "idle" });
      }
    }, DECK_SAVE_STATUS_RESET_MS);
    return;
  }

  // The token can only save its own seat. The deck's own identity decides, not
  // the current selection, so a pending edit still saves after a seat switch.
  if (mySeat !== null && deckState.seat !== mySeat) {
    deckDirty = false;
    return;
  }

  deckInFlight = true;
  getLiveStore().setState({ deckSaveStatus: "saving" });

  try {
    const res = await fetch(`/api/drafts/${activeDraft}/deck-state`, {
      method: "PUT",
      headers: {
        "X-Seat-Token": seatToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(deckState),
    });
    if (res.ok) {
      deckDirty = false;
      getLiveStore().setState({ deckSaveStatus: "saved" });
      setTimeout(() => {
        if (getLiveStore().getState().deckSaveStatus === "saved") {
          getLiveStore().setState({ deckSaveStatus: "idle" });
        }
      }, DECK_SAVE_STATUS_RESET_MS);
    } else {
      getLiveStore().setState({ deckSaveStatus: "idle" });
    }
  } catch {
    getLiveStore().setState({ deckSaveStatus: "idle" });
    setTimeout(() => {
      if (deckDirty) void flushDeckSave(scheduledForDraft, getLiveStore);
    }, DECK_SAVE_RETRY_DELAY_MS);
  }

  deckInFlight = false;

  if (deckPendingSave) {
    deckPendingSave = false;
    await flushDeckSave(scheduledForDraft, getLiveStore);
  }
}

// ---------------------------------------------------------------------------
// scheduleDeckSave
// ---------------------------------------------------------------------------

function scheduleDeckSave(getLiveStore: () => { getState: GetState; setState: SetState }): void {
  if (deckInFlight) {
    deckPendingSave = true;
    return;
  }
  const draftIdAtSchedule = useDraftStore.getState().activeDraft ?? "";
  if (deckSaveTimer) clearTimeout(deckSaveTimer);
  deckSaveTimer = setTimeout(() => {
    deckSaveTimer = null;
    void flushDeckSave(draftIdAtSchedule, getLiveStore);
  }, DECK_SAVE_DEBOUNCE_MS);
}

/** Save a debounced edit now, before the deck it belongs to is replaced. */
function flushPendingDeckSave(
  getLiveStore: () => { getState: GetState; setState: SetState }
): void {
  const { activeDraft } = useDraftStore.getState();
  if (!deckSaveTimer || !activeDraft) return;
  clearTimeout(deckSaveTimer);
  deckSaveTimer = null;
  void flushDeckSave(activeDraft, getLiveStore);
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
      mySeat,
      floatedCards,
      queue,
      viewingSharedDeck,
    } = get();
    const { scryfallDataMap, seatCardList } = useCardStore.getState();
    const { selectedSeat } = useDraftStore.getState();

    if (!deckBuilderActive || !deckReady) return;

    dispatchDeck({ type: "MIGRATE_ROWS", scryfallData: scryfallDataMap });

    // Shared snapshots are immutable — they get their rows split for display,
    // but must never be rebuilt from the viewer's picks.
    if (viewingSharedDeck) return;

    const isAuthed = mySeat !== null && mySeat === selectedSeat;
    const canonicalCards = computeMyDeckCardNames({
      picks: seatCardList ?? [],
      isAuthed,
      localDeckMode: getLocalDeckMode(),
      floatedCards,
      queue,
    });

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
      if (next !== prev) set({ deckState: next });
      justHydrated = true;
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

    if (get().viewingSharedDeck) return;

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
    set({ viewingSharedDeck: true });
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
  return async (): Promise<void> => {
    if (get().viewingSharedDeck) return;
    const { seatToken } = get();
    const activeDraft = useDraftStore.getState().activeDraft;
    if (!activeDraft) return;

    // The request was for the viewer's own deck, so it no longer applies once
    // they have moved to another draft or seat.
    const isSuperseded = () =>
      useDraftStore.getState().activeDraft !== activeDraft || isViewingUnownedSeat(get);

    if (isViewingUnownedSeat(get)) {
      const snapshot = createEmptyDeckState(
        activeDraft,
        useDraftStore.getState().selectedSeat ?? 0
      );
      get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot });
    } else if (seatToken) {
      try {
        const res = await fetch(`/api/drafts/${activeDraft}/deck-state`, {
          headers: { "X-Seat-Token": seatToken },
        });
        if (isSuperseded()) return;
        if (res.ok) {
          const snapshot = await res.json();
          if (isSuperseded()) return;
          const identifiedSnapshot = {
            ...snapshot,
            draftId: activeDraft,
            // The server only stores a deck under its token's seat, so its own
            // seat is right even before mySeat resolves. The selected seat may
            // be someone else's.
            seat: get().mySeat ?? snapshot.seat,
          };
          get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot: identifiedSnapshot });
        } else {
          const mySeat = get().mySeat ?? useDraftStore.getState().selectedSeat;
          const emptyDeck = createEmptyDeckState(activeDraft, mySeat ?? 0);
          get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot: emptyDeck });
        }
      } catch {
        if (isSuperseded()) return;
        // Network error — stay with empty state
      }
    } else if (getLocalDeckMode()) {
      // Local deck mode (sheet drafts): restore from localStorage, or start
      // empty with correct identity so saves/share/header work.
      const selectedSeat = useDraftStore.getState().selectedSeat;
      if (selectedSeat !== null) {
        const snapshot =
          loadLocalDeckState(activeDraft, selectedSeat) ??
          createEmptyDeckState(activeDraft, selectedSeat);
        get().dispatchDeck({ type: "INIT_FROM_SNAPSHOT", snapshot });
      }
    }

    deckDirty = false;
    set({ deckReady: true });
  };
}

// ---------------------------------------------------------------------------
// makeSyncLocalDeck — local-mode load trigger (board arrival / seat switch)
// ---------------------------------------------------------------------------

/**
 * Loads local floats + deck state whenever local deck mode becomes available
 * or the selected seat changes. Board data arrives on the first /live poll —
 * after the activeDraft reset — so this subscription (not the activeDraft
 * handler) is what actually initializes local-mode deck state.
 */
export function makeSyncLocalDeck(
  get: GetState,
  getLiveStore: () => { getState: GetState; setState: SetState }
) {
  return (): void => {
    if (get().viewingSharedDeck) return;
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!getLocalDeckMode() || !activeDraft || selectedSeat === null) {
      loadedLocalKey = null;
      return;
    }
    const key = `${activeDraft}:${selectedSeat}`;
    if (key === loadedLocalKey) return;

    // The save key derives from deckState's own identity, so a pending edit
    // lands on the seat being left.
    flushPendingDeckSave(getLiveStore);

    loadedLocalKey = key;
    void get().fetchFloatedCards();
    void get().fetchDeckState();
  };
}

// ---------------------------------------------------------------------------
// makeSyncDeckOwner — live-draft counterpart of makeSyncLocalDeck
// ---------------------------------------------------------------------------

/**
 * Reloads the deck whenever the one in the store belongs to a different seat
 * than the one being viewed. The seat selection, the token's seat and the
 * board arrive separately, so the first load can precede knowing whose seat
 * is on screen.
 */
export function makeSyncDeckOwner(
  get: GetState,
  set: SetState,
  getLiveStore: () => { getState: GetState; setState: SetState }
) {
  return (): void => {
    const { viewingSharedDeck, mySeat, deckState, deckReady } = get();
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (viewingSharedDeck || getLocalDeckMode() || !activeDraft || selectedSeat === null) return;

    const isLoaded = deckState.draftId === activeDraft && deckState.seat === selectedSeat;
    if (isLoaded) return;

    const viewingUnownedSeat = isViewingUnownedSeat(get);
    const returningToOwnSeat = deckReady && mySeat !== null && mySeat === selectedSeat;
    if (!viewingUnownedSeat && !returningToOwnSeat) return;

    flushPendingDeckSave(getLiveStore);
    if (returningToOwnSeat) set({ deckReady: false });
    void get().fetchDeckState();
  };
}

// ---------------------------------------------------------------------------
// makePeekSeat — temporarily show any draft's seat
// ---------------------------------------------------------------------------

/**
 * Show a draft's seat without remembering it as the viewer's selection. Call
 * again with the previous draft and seat to go back.
 */
export function makePeekSeat(
  set: SetState,
  get: GetState,
  getLiveStore: () => { getState: GetState; setState: SetState },
  syncDeckIdentity: () => void
) {
  return (draftId: string | null, seat: number | null): void => {
    if (get().viewingSharedDeck) {
      // A shared snapshot carries a real draft and seat, so left in place it
      // would be saved as the viewer's own arrangement of that seat.
      resetDeckSaveState();
      set({
        viewingSharedDeck: false,
        deckState: createEmptyDeckState("", 0),
        deckReady: false,
      });
    } else {
      flushPendingDeckSave(getLiveStore);
    }

    useDraftStore.getState().setViewTarget(draftId, seat);
    // Selecting the pair already on screen fires no subscription.
    syncDeckIdentity();
  };
}
