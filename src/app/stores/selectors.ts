import { useMemo } from "react";
import type { CardStatus } from "@/core/cardStatus";
import { useDraftStore } from "./draftStore";
import { isAwaitingCardDetails, useCardStore } from "./cardStore";
import { useLiveStore } from "./liveStore";
import { computeMyDeckCardNames } from "./computeMyDeckCardNames";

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

export function getCardStatus(cardName: string): CardStatus {
  const { seatCardNames, takenCardNamesSet } = useCardStore.getState();
  const { floatedCardsSet } = useLiveStore.getState();
  const { selectedSeat } = useDraftStore.getState();

  if (selectedSeat !== null && floatedCardsSet.has(cardName)) return "floated";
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
  const hasSeat = useDraftStore((s) => s.selectedSeat !== null);

  return useMemo(() => {
    const map = new Map<string, CardStatus>();
    for (const cardName of cardNames) {
      if (hasSeat && floatedCardsSet.has(cardName)) {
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
  }, [cardNames, hasSeat, floatedCardsSet, seatCardNames, takenCardNamesSet]);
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
  const hasSeat = useDraftStore((s) => s.selectedSeat !== null);

  return useMemo((): CardStatus => {
    if (!cardName) return "none";
    if (hasSeat && floatedCardsSet.has(cardName)) return "floated";
    if (seatCardNames?.has(cardName)) return "picked";
    if (takenCardNamesSet?.has(cardName)) return "taken";
    return "none";
  }, [cardName, hasSeat, floatedCardsSet, seatCardNames, takenCardNamesSet]);
}

export function getImageUrl(cardName: string | null): string | undefined {
  if (!cardName) return undefined;
  return useCardStore.getState().scryfallDataMap.get(cardName)?.imageUri;
}

/**
 * Canonical "my deck cards" union: picks + floats, deduplicated. Floats count
 * only while a seat is selected.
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
  const { selectedSeat } = useDraftStore.getState();

  return new Set(
    computeMyDeckCardNames({
      picks: seatCardList ?? [],
      showFloats: selectedSeat !== null,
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
  const hasSeat = useDraftStore((s) => s.selectedSeat !== null);

  return useMemo(
    () =>
      new Set(
        computeMyDeckCardNames({
          picks: seatCardList ?? [],
          showFloats: hasSeat,
          floatedCards,
        })
      ),
    [seatCardList, floatedCards, hasSeat]
  );
}
