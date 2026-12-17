/**
 * Float action module: fetchFloatedCards, addFloat, removeFloat and
 * reconcileLocalFloats, with the shared mutateFloat helper.
 */
import { useDraftStore } from "../draftStore";
import type { SetState, GetState } from "../liveStore";
import { getLocalDeckMode, loadLocalFloats, saveLocalFloats } from "./localDeck";
import { useCardStore } from "../cardStore";

// ---------------------------------------------------------------------------
// mutateFloat — shared helper for add/remove float
// ---------------------------------------------------------------------------

export async function mutateFloat(
  set: SetState,
  get: GetState,
  getLiveStore: () => { fetchFloatedCards: () => Promise<void> },
  cardName: string,
  method: "PUT" | "DELETE"
): Promise<void> {
  const { seatToken, floatedCards: previous } = get();
  const activeDraft = useDraftStore.getState().activeDraft;
  if (!activeDraft) return;

  const next = method === "PUT" ? [...previous, cardName] : previous.filter((c) => c !== cardName);

  if (!seatToken) {
    // Local deck mode (sheet drafts): persist floats to localStorage, no API.
    if (!getLocalDeckMode()) return;
    const { selectedSeat } = useDraftStore.getState();
    if (selectedSeat === null) return;
    set({
      floatedCards: next,
      floatedCardsSet: new Set(next),
      floatedCardsKey: `${activeDraft}:${selectedSeat}`,
    });
    saveLocalFloats(activeDraft, selectedSeat, next);
    return;
  }

  set({ floatedCards: next, floatedCardsSet: new Set(next) });

  try {
    const res = await fetch(`/api/drafts/${activeDraft}/float`, {
      method,
      headers: {
        "X-Seat-Token": seatToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ card_name: cardName }),
    });
    if (!res.ok) await getLiveStore().fetchFloatedCards();
  } catch {
    await getLiveStore().fetchFloatedCards();
  }
}

// ---------------------------------------------------------------------------
// Action factory functions
// ---------------------------------------------------------------------------

export function makeFetchFloatedCards(set: SetState, get: GetState) {
  return async (): Promise<void> => {
    const { seatToken } = get();
    const activeDraft = useDraftStore.getState().activeDraft;
    if (!activeDraft) return;

    if (!seatToken) {
      // Local deck mode (sheet drafts): floats live in localStorage.
      if (!getLocalDeckMode()) return;
      const { selectedSeat } = useDraftStore.getState();
      if (selectedSeat === null) return;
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
      return;
    }

    try {
      const res = await fetch(`/api/drafts/${activeDraft}/float`, {
        headers: { "X-Seat-Token": seatToken },
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.cards && useDraftStore.getState().activeDraft === activeDraft) {
          const incoming: string[] = data.cards;
          const prevFloats = get().floatedCards;
          const floatsChanged =
            incoming.length !== prevFloats.length || incoming.some((c, i) => c !== prevFloats[i]);
          if (floatsChanged) {
            set({ floatedCards: incoming, floatedCardsSet: new Set(incoming) });
          }
        }
      }
    } catch {
      // ignore
    }
  };
}

export function makeAddFloat(
  set: SetState,
  get: GetState,
  getLiveStore: () => { fetchFloatedCards: () => Promise<void> }
) {
  return (cardName: string): Promise<void> => mutateFloat(set, get, getLiveStore, cardName, "PUT");
}

export function makeRemoveFloat(
  set: SetState,
  get: GetState,
  getLiveStore: () => { fetchFloatedCards: () => Promise<void> }
) {
  return (cardName: string): Promise<void> =>
    mutateFloat(set, get, getLiveStore, cardName, "DELETE");
}

// ---------------------------------------------------------------------------
// reconcileLocalFloats — drop floats superseded by synced picks (local mode)
// ---------------------------------------------------------------------------

/**
 * Drops floats that synced picks have settled: once a floated card is picked
 * by the viewed seat it is a real pick (the float entry only kept it dimmed),
 * and once every copy is taken by other seats it can never be picked. Both
 * cases remove the float; takenCardNamesSet only contains fully-taken names,
 * so a card with copies still available keeps its float.
 */
export function makeReconcileLocalFloats(set: SetState, get: GetState) {
  return (): void => {
    if (get().viewingSharedDeck) return;
    if (!getLocalDeckMode()) return;
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    if (!activeDraft || selectedSeat === null) return;
    // Floats still belong to a previously viewed seat while a switch is
    // mid-flight — never filter or persist them under the new identity.
    if (get().floatedCardsKey !== `${activeDraft}:${selectedSeat}`) return;
    const { seatCardNames, takenCardNamesSet } = useCardStore.getState();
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
