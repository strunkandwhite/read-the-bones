/**
 * Float action module: fetchFloatedCards, addFloat, removeFloat and
 * reconcileLocalFloats, with the shared mutateFloat helper.
 */
import { useDraftStore } from "../draftStore";
import type { SetState, GetState } from "../liveStore";
import { loadLocalFloats, saveLocalFloats } from "./localDeck";
import { useCardStore } from "../cardStore";

// ---------------------------------------------------------------------------
// mutateFloat — shared helper for add/remove float
// ---------------------------------------------------------------------------

function mutateFloat(
  set: SetState,
  get: GetState,
  cardName: string,
  change: "add" | "remove"
): void {
  const { floatedCards: previous, floatedCardsKey, viewingSharedDeck, isPeekingSeat } = get();
  const { activeDraft, selectedSeat } = useDraftStore.getState();
  if (!activeDraft || selectedSeat === null) return;
  // A peeked seat or a shared deck is not the viewer's to change, and floats
  // loaded for another draft or seat must not be saved under this one.
  if (viewingSharedDeck || isPeekingSeat) return;
  if (floatedCardsKey !== `${activeDraft}:${selectedSeat}`) return;

  const next = change === "add" ? [...previous, cardName] : previous.filter((c) => c !== cardName);

  set({
    floatedCards: next,
    floatedCardsSet: new Set(next),
    floatedCardsKey: `${activeDraft}:${selectedSeat}`,
  });
  saveLocalFloats(activeDraft, selectedSeat, next);
}

// ---------------------------------------------------------------------------
// Action factory functions
// ---------------------------------------------------------------------------

export function makeFetchFloatedCards(set: SetState, get: GetState) {
  return (): void => {
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!activeDraft || selectedSeat === null) return;

    const incoming = loadLocalFloats(activeDraft, selectedSeat);
    const prevFloats = get().floatedCards;
    const floatsChanged =
      incoming.length !== prevFloats.length || incoming.some((c, i) => c !== prevFloats[i]);
    const key = `${activeDraft}:${selectedSeat}`;
    if (floatsChanged) {
      set({ floatedCards: incoming, floatedCardsSet: new Set(incoming), floatedCardsKey: key });
    } else if (get().floatedCardsKey !== key) {
      set({ floatedCardsKey: key });
    }
    // Stored floats may have been superseded by picks synced while this
    // tab was closed — reconcile immediately after loading.
    get().reconcileLocalFloats();
  };
}

export function makeAddFloat(set: SetState, get: GetState) {
  return (cardName: string): void => mutateFloat(set, get, cardName, "add");
}

export function makeRemoveFloat(set: SetState, get: GetState) {
  return (cardName: string): void => mutateFloat(set, get, cardName, "remove");
}

// ---------------------------------------------------------------------------
// reconcileLocalFloats — drop floats superseded by synced picks
// ---------------------------------------------------------------------------

/**
 * Drops floats that synced picks have settled: once a floated card is picked
 * by the viewed seat it is a real pick (the float entry only kept it dimmed),
 * and once every copy is taken by other seats it can never be picked. Both
 * cases remove the float; takenCardNamesSet only contains fully-taken names,
 * so a card with copies still available keeps its float.
 *
 * Waits for the selected draft's board and card data: until both arrive,
 * cardStore's taken cards or copy counts can still be the previous draft's.
 */
export function makeReconcileLocalFloats(set: SetState, get: GetState) {
  return (): void => {
    if (get().viewingSharedDeck || get().isPeekingSeat) return;
    const { activeDraft, selectedSeat, board } = useDraftStore.getState();
    if (!activeDraft || selectedSeat === null || board === null) return;
    // Floats still belong to a previously viewed seat while a switch is
    // mid-flight — never filter or persist them under the new identity.
    if (get().floatedCardsKey !== `${activeDraft}:${selectedSeat}`) return;
    const { seatCardNames, takenCardNamesSet, isLoading } = useCardStore.getState();
    if (isLoading) return;
    if (!seatCardNames && !takenCardNamesSet) return;

    const previous = get().floatedCards;
    const next = previous.filter(
      (name) => !seatCardNames?.has(name) && !takenCardNamesSet?.has(name)
    );
    if (next.length === previous.length) return;

    set({ floatedCards: next, floatedCardsSet: new Set(next) });
    saveLocalFloats(activeDraft, selectedSeat, next);
  };
}
