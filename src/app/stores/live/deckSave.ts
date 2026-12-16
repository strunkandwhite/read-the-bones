/**
 * Deck save action module: dispatchDeck, save machine (debounce/dirty/inFlight/pending/
 * justHydrated flags), fetchDeckState, flushDeckSave, syncDeckWithPicks,
 * setDeckBuilderActive, enterSharedView, peekSeat, leavePeek, syncDeckOwner.
 *
 * All module-scoped mutable flags are encapsulated here.
 */
import { useDraftStore } from "../draftStore";
import { isAwaitingCardDetails, useCardStore } from "../cardStore";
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
// The save currently on the wire for the active draft, if any.
let inFlightSave: Promise<void> | null = null;
// Unfinished saves by draft. Outlives a draft switch, so coming straight back
// reloads the deck as it was left rather than as it was before the save.
const unsettledSaves = new Map<string, Promise<void>>();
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
const DECK_LOAD_RETRY_DELAY_MS = 5000;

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
  inFlightSave = null;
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

type SaveOutcome = "saved" | "rejected" | "unreachable";

async function putDeck(
  draftId: string,
  seatToken: string,
  deckState: DeckState
): Promise<SaveOutcome> {
  try {
    const res = await fetch(`/api/drafts/${draftId}/deck-state`, {
      method: "PUT",
      headers: {
        "X-Seat-Token": seatToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(deckState),
    });
    return res.ok ? "saved" : "rejected";
  } catch {
    return "unreachable";
  }
}

function showDeckSaved(getLiveStore: () => { getState: GetState; setState: SetState }): void {
  getLiveStore().setState({ deckSaveStatus: "saved" });
  setTimeout(() => {
    if (getLiveStore().getState().deckSaveStatus === "saved") {
      getLiveStore().setState({ deckSaveStatus: "idle" });
    }
  }, DECK_SAVE_STATUS_RESET_MS);
}

async function flushDeckSave(
  scheduledForDraft: string,
  getLiveStore: () => { getState: GetState; setState: SetState }
): Promise<void> {
  const { seatToken, mySeat, deckState } = getLiveStore().getState();
  const activeDraft = useDraftStore.getState().activeDraft;
  if (activeDraft !== scheduledForDraft) return;
  if (!activeDraft || !deckDirty) return;

  if (!seatToken) {
    // Local deck mode (sheet drafts): persist to localStorage instead of the
    // API. deckState identity gates the write — before the local snapshot is
    // initialized the state still carries draftId "" and must not be saved.
    if (!getLocalDeckMode() || deckState.draftId !== activeDraft) return;
    saveLocalDeckState(deckState);
    deckDirty = false;
    showDeckSaved(getLiveStore);
    return;
  }

  // The token can only save its own seat. The deck's own identity decides, not
  // the current selection, so a pending edit still saves after a seat switch.
  if (mySeat !== null && deckState.seat !== mySeat) {
    deckDirty = false;
    return;
  }

  // Cleared before sending, so an edit made during the request counts as new.
  deckDirty = false;
  getLiveStore().setState({ deckSaveStatus: "saving" });

  const previousSave = unsettledSaves.get(activeDraft);
  const sendAndSettle = async (): Promise<void> => {
    if (previousSave) await previousSave;
    const outcome = await putDeck(activeDraft, seatToken, deckState);

    if (unsettledSaves.get(activeDraft) === save) unsettledSaves.delete(activeDraft);
    // A newer save, or another draft, has taken over the save state.
    if (inFlightSave !== save) return;
    inFlightSave = null;

    if (outcome === "saved") {
      showDeckSaved(getLiveStore);
    } else {
      getLiveStore().setState({ deckSaveStatus: "idle" });
      const onScreen = getLiveStore().getState().deckState;
      if (onScreen.draftId === deckState.draftId && onScreen.seat === deckState.seat) {
        deckDirty = true;
      }
    }
    if (outcome === "unreachable") {
      setTimeout(() => {
        if (deckDirty) void flushDeckSave(scheduledForDraft, getLiveStore);
      }, DECK_SAVE_RETRY_DELAY_MS);
    }

    if (deckPendingSave) {
      deckPendingSave = false;
      await flushDeckSave(scheduledForDraft, getLiveStore);
    }
  };
  const save = sendAndSettle();
  inFlightSave = save;
  unsettledSaves.set(activeDraft, save);
  await save;
}

// ---------------------------------------------------------------------------
// scheduleDeckSave
// ---------------------------------------------------------------------------

function scheduleDeckSave(getLiveStore: () => { getState: GetState; setState: SetState }): void {
  if (inFlightSave) {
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

/** Save any unsent edit now, before the deck it belongs to is replaced. */
function flushPendingDeckSave(
  getLiveStore: () => { getState: GetState; setState: SetState }
): void {
  const { activeDraft } = useDraftStore.getState();
  if (!activeDraft || (!deckSaveTimer && !deckPendingSave)) return;
  if (deckSaveTimer) clearTimeout(deckSaveTimer);
  deckSaveTimer = null;
  deckPendingSave = false;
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

    const isAuthed = !isPeekingSeat && mySeat !== null && mySeat === selectedSeat;
    const canonicalCards = computeMyDeckCardNames({
      picks: seatCardList ?? [],
      isAuthed,
      localDeckMode: !isPeekingSeat && getLocalDeckMode(),
      floatedCards,
      queue,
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
  const fetchDeckState = async (): Promise<void> => {
    if (get().viewingSharedDeck) return;
    const { seatToken } = get();
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!activeDraft) return;

    const showEmptyDeck = (seat: number) =>
      get().dispatchDeck({
        type: "INIT_FROM_SNAPSHOT",
        snapshot: createEmptyDeckState(activeDraft, seat),
      });

    if (get().isPeekingSeat || isViewingUnownedSeat(get)) {
      showEmptyDeck(selectedSeat ?? 0);
    } else if (seatToken) {
      // The request was for the viewer's own deck, so it no longer applies once
      // they have moved to another draft or seat.
      const isSuperseded = () =>
        useDraftStore.getState().activeDraft !== activeDraft ||
        get().isPeekingSeat ||
        isViewingUnownedSeat(get);

      const unsettledSave = unsettledSaves.get(activeDraft);
      if (unsettledSave) await unsettledSave;
      if (isSuperseded()) return;

      let snapshot: DeckState | null = null;
      try {
        const res = await fetch(`/api/drafts/${activeDraft}/deck-state`, {
          headers: { "X-Seat-Token": seatToken },
        });
        if (res.status >= 500) throw new Error(`Deck load failed: ${res.status}`);
        if (res.ok) snapshot = (await res.json()) as DeckState;
      } catch {
        if (isSuperseded()) return;
        // Starting empty would save over a stored deck that merely failed to load.
        setTimeout(() => {
          if (!isSuperseded() && !get().deckReady) void fetchDeckState();
        }, DECK_LOAD_RETRY_DELAY_MS);
        return;
      }
      if (isSuperseded()) return;

      const currentSeat = useDraftStore.getState().selectedSeat;
      // The server only stores a deck under its token's seat, so a stored deck
      // reveals whose token this is even before mySeat resolves.
      const ownSeat = get().mySeat ?? snapshot?.seat ?? currentSeat ?? 0;
      if (currentSeat !== null && ownSeat !== currentSeat) {
        showEmptyDeck(currentSeat);
      } else if (snapshot) {
        get().dispatchDeck({
          type: "INIT_FROM_SNAPSHOT",
          snapshot: { ...snapshot, draftId: activeDraft, seat: ownSeat },
        });
      } else {
        showEmptyDeck(ownSeat);
      }
    } else if (getLocalDeckMode() && selectedSeat !== null) {
      // Local deck mode (sheet drafts): restore from localStorage, or start
      // empty with correct identity so saves/share/header work.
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
  return fetchDeckState;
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
    if (get().viewingSharedDeck || get().isPeekingSeat) return;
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
    const { viewingSharedDeck, isPeekingSeat, mySeat, deckState, deckReady } = get();
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (viewingSharedDeck || isPeekingSeat || getLocalDeckMode()) return;
    if (!activeDraft || selectedSeat === null) return;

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
      deckState: createEmptyDeckState("", 0),
      deckReady: false,
    });

    useDraftStore.getState().setViewTarget(draftId, seat);
    // Selecting the pair already on screen fires no subscription.
    syncDeckIdentity();
    if (!get().deckReady) void get().fetchDeckState();
  };

  return {
    peekSeat: (draftId, seat) => showSeat(draftId, seat, true),
    leavePeek: (draftId, seat) => showSeat(draftId, seat, false),
  };
}
