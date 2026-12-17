import { useMemo } from "react";
import type { CardStatus } from "@/core/cardStatus";
import { useDraftStore } from "./draftStore";
import { isAwaitingCardDetails, useCardStore } from "./cardStore";
import { isDeckOnScreen, useDeckStore, visibleFloats } from "./deckStore";

/**
 * True until the deck on screen belongs to the selected seat and can be
 * filled with its picks. A shared snapshot needs neither.
 */
export function getIsDeckLoading(): boolean {
  if (useDeckStore.getState().deckView === "shared") return false;
  if (!isDeckOnScreen()) return true;

  // Only before the first fill: later fetches must not blank a deck in use.
  const { deckState } = useDeckStore.getState();
  const isEmpty = Object.values(deckState.zones).every((zone) =>
    Object.values(zone).every((cards) => cards.length === 0)
  );
  return isEmpty && isAwaitingCardDetails(useCardStore.getState().seatCardList ?? []);
}

/** Reactive version of getIsDeckLoading, which reads all three stores. */
export function useIsDeckLoading(): boolean {
  useDraftStore(getIsDeckLoading);
  useCardStore(getIsDeckLoading);
  return useDeckStore(getIsDeckLoading);
}

/** Whether the viewer can change the deck on screen and its added cards. */
export function useCanEditDeck(): boolean {
  const isOwnDeck = useDeckStore((s) => s.deckView === "own");
  const hasSeat = useDraftStore((s) => s.selectedSeat !== null);
  return isOwnDeck && hasSeat;
}

/** The selected seat's added cards that are shown: neither picked nor fully taken. */
export function useVisibleFloats(): string[] {
  const floatedCards = useDeckStore((s) => s.floatedCards);
  const seatCardList = useCardStore((s) => s.seatCardList);
  const takenCardNames = useCardStore((s) => s.takenCardNamesSet);
  const isLoading = useCardStore((s) => s.isLoading);
  return useMemo(
    () => visibleFloats({ floatedCards, picks: seatCardList ?? [], takenCardNames, isLoading }),
    [floatedCards, seatCardList, takenCardNames, isLoading]
  );
}

/** The selected seat's cards: its picks and the added cards shown beside them. */
export function useMyDeckCardNames(): Set<string> {
  const seatCardList = useCardStore((s) => s.seatCardList);
  const shownFloats = useVisibleFloats();
  return useMemo(
    () => new Set([...(seatCardList ?? []), ...shownFloats]),
    [seatCardList, shownFloats]
  );
}

interface CardStatusInputs {
  seatCardNames: Set<string> | undefined;
  takenCardNamesSet: Set<string> | undefined;
  /** The added cards on screen, from visibleFloats. */
  shownFloats: Set<string>;
}

/**
 * The selected seat's relation to a card. An added card counts as added
 * exactly while the deck shows it, so it is checked before copy counts.
 */
export function cardStatusOf(cardName: string, inputs: CardStatusInputs): CardStatus {
  if (inputs.seatCardNames?.has(cardName)) return "picked";
  if (inputs.shownFloats.has(cardName)) return "floated";
  if (inputs.takenCardNamesSet?.has(cardName)) return "taken";
  return "none";
}

function useCardStatusInputs(): CardStatusInputs {
  const seatCardNames = useCardStore((s) => s.seatCardNames);
  const takenCardNamesSet = useCardStore((s) => s.takenCardNamesSet);
  const shownFloatList = useVisibleFloats();
  return useMemo(
    () => ({ seatCardNames, takenCardNamesSet, shownFloats: new Set(shownFloatList) }),
    [seatCardNames, takenCardNamesSet, shownFloatList]
  );
}

/**
 * Statuses for many cards from one set of subscriptions. Use this at the
 * table level (one subscription for all ~540 rows) rather than calling
 * useCardStatus per row.
 */
export function useCardStatuses(cardNames: readonly string[]): Map<string, CardStatus> {
  const inputs = useCardStatusInputs();
  return useMemo(
    () => new Map(cardNames.map((cardName) => [cardName, cardStatusOf(cardName, inputs)])),
    [cardNames, inputs]
  );
}

/** The status of one card, for components that show one at a time. */
export function useCardStatus(cardName: string | null): CardStatus {
  const inputs = useCardStatusInputs();
  return useMemo(() => (cardName ? cardStatusOf(cardName, inputs) : "none"), [cardName, inputs]);
}

export function getImageUrl(cardName: string | null): string | undefined {
  if (!cardName) return undefined;
  return useCardStore.getState().scryfallDataMap.get(cardName)?.imageUri;
}
