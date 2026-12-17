import { useMemo } from "react";
import type { CardStatus } from "@/core/cardStatus";
import { useDraftStore } from "./draftStore";
import { isAwaitingCardDetails, useCardStore } from "./cardStore";
import { useLiveStore } from "./liveStore";
import { computeMyDeckCardNames } from "./computeMyDeckCardNames";
import { getLocalDeckMode } from "./live/localDeck";

export function getIsAuthed(): boolean {
  const { mySeat } = useLiveStore.getState();
  const { selectedSeat } = useDraftStore.getState();
  return mySeat !== null && mySeat === selectedSeat;
}

export function useIsAuthed(): boolean {
  const mySeat = useLiveStore((s) => s.mySeat);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  return mySeat !== null && mySeat === selectedSeat;
}

/**
 * True until the deck in the store belongs to the seat on screen and can be
 * filled with its picks. A shared snapshot needs neither.
 */
export function getIsDeckLoading(): boolean {
  const { viewingSharedDeck, deckReady, deckState } = useLiveStore.getState();
  if (viewingSharedDeck) return false;

  const { activeDraft, selectedSeat, board } = useDraftStore.getState();
  const isDeckOnScreen = deckState.draftId === activeDraft && deckState.seat === selectedSeat;
  if (!board || !deckReady || !isDeckOnScreen) return true;

  // Only before the first fill: later fetches must not blank a deck in use.
  const isEmpty = Object.values(deckState.zones).every((zone) =>
    Object.values(zone).every((cards) => cards.length === 0)
  );
  return isEmpty && isAwaitingCardDetails(useCardStore.getState().seatCardList ?? []);
}

/** Reactive version of getIsDeckLoading, which reads all three stores. */
export function useIsDeckLoading(): boolean {
  useDraftStore(getIsDeckLoading);
  useCardStore(getIsDeckLoading);
  return useLiveStore(getIsDeckLoading);
}

/**
 * Reactive: true when the active draft is sheet-synced and a seat is selected
 * — the deck builder then persists locally (no tokens exist for sheet drafts).
 */
export function useLocalDeckMode(): boolean {
  const isSheetDraft = useDraftStore((s) => s.board?.isSheetDraft === true);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  return isSheetDraft && selectedSeat !== null;
}

export function getCardStatus(cardName: string): CardStatus {
  const { seatCardNames, takenCardNamesSet } = useCardStore.getState();
  const { floatedCardsSet } = useLiveStore.getState();

  if ((getIsAuthed() || getLocalDeckMode()) && floatedCardsSet.has(cardName)) return "floated";
  // Must come before takenCardNamesSet so your own pick always shows the green checkmark.
  if (seatCardNames?.has(cardName)) return "picked";
  // "taken": all copies exhausted globally — no actions possible
  if (takenCardNamesSet?.has(cardName)) return "taken";
  return "none";
}

/**
 * Reactive hook: returns a memoized Map of card statuses for the given card names.
 * Subscribes to all actual inputs of getCardStatus so the map updates whenever
 * float, pick, or taken state changes — without requiring a parent re-render.
 *
 * Use this at the table level (one subscription for all ~540 rows) rather than
 * calling useCardStatus per-row.
 */
export function useCardStatuses(cardNames: readonly string[]): Map<string, CardStatus> {
  const floatedCardsSet = useLiveStore((s) => s.floatedCardsSet);
  const seatCardNames = useCardStore((s) => s.seatCardNames);
  const takenCardNamesSet = useCardStore((s) => s.takenCardNamesSet);
  const mySeat = useLiveStore((s) => s.mySeat);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const isAuthed = mySeat !== null && mySeat === selectedSeat;
  const isSheetDraft = useDraftStore((s) => s.board?.isSheetDraft === true);
  const localDeckMode = isSheetDraft && selectedSeat !== null;

  return useMemo(() => {
    const map = new Map<string, CardStatus>();
    for (const cardName of cardNames) {
      if ((isAuthed || localDeckMode) && floatedCardsSet.has(cardName)) {
        map.set(cardName, "floated");
      } else if (seatCardNames?.has(cardName)) {
        map.set(cardName, "picked");
      } else if (takenCardNamesSet?.has(cardName)) {
        map.set(cardName, "taken");
      } else {
        map.set(cardName, "none");
      }
    }
    return map;
  }, [cardNames, isAuthed, localDeckMode, floatedCardsSet, seatCardNames, takenCardNamesSet]);
}

/**
 * Reactive hook: returns the status for a single card.
 * Subscribes to the same inputs as getCardStatus.
 * Use in components that display one card at a time (e.g. CardStatsModal).
 */
export function useCardStatus(cardName: string | null): CardStatus {
  const floatedCardsSet = useLiveStore((s) => s.floatedCardsSet);
  const seatCardNames = useCardStore((s) => s.seatCardNames);
  const takenCardNamesSet = useCardStore((s) => s.takenCardNamesSet);
  const mySeat = useLiveStore((s) => s.mySeat);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const isAuthed = mySeat !== null && mySeat === selectedSeat;
  const isSheetDraft = useDraftStore((s) => s.board?.isSheetDraft === true);
  const localDeckMode = isSheetDraft && selectedSeat !== null;

  return useMemo((): CardStatus => {
    if (!cardName) return "none";
    if ((isAuthed || localDeckMode) && floatedCardsSet.has(cardName)) return "floated";
    if (seatCardNames?.has(cardName)) return "picked";
    if (takenCardNamesSet?.has(cardName)) return "taken";
    return "none";
  }, [cardName, isAuthed, localDeckMode, floatedCardsSet, seatCardNames, takenCardNamesSet]);
}

export function getImageUrl(cardName: string | null): string | undefined {
  if (!cardName) return undefined;
  return useCardStore.getState().scryfallDataMap.get(cardName)?.imageUri;
}

/**
 * Canonical "my deck cards" union: picks + floats, auth-gated, deduplicated.
 *
 * Delegates to computeMyDeckCardNames (pure function, no store imports) so
 * this selector and liveStore.ts can both call the same logic without a
 * circular dependency.
 *
 * Returns a Set<string> of card names.
 */
export function getMyDeckCardNames(): Set<string> {
  const { seatCardList } = useCardStore.getState();
  const { floatedCards } = useLiveStore.getState();

  return new Set(
    computeMyDeckCardNames({
      picks: seatCardList ?? [],
      showFloats: getIsAuthed() || getLocalDeckMode(),
      floatedCards,
    })
  );
}

/**
 * Reactive hook version of getMyDeckCardNames.
 */
export function useMyDeckCardNames(): Set<string> {
  const seatCardList = useCardStore((s) => s.seatCardList);
  const floatedCards = useLiveStore((s) => s.floatedCards);
  const mySeat = useLiveStore((s) => s.mySeat);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const isSheetDraft = useDraftStore((s) => s.board?.isSheetDraft === true);

  return useMemo(() => {
    const isAuthed = mySeat !== null && mySeat === selectedSeat;
    const localDeckMode = isSheetDraft && selectedSeat !== null;
    return new Set(
      computeMyDeckCardNames({
        picks: seatCardList ?? [],
        showFloats: isAuthed || localDeckMode,
        floatedCards,
      })
    );
  }, [seatCardList, floatedCards, mySeat, selectedSeat, isSheetDraft]);
}
