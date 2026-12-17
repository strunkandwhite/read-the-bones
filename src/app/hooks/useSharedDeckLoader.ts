import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { useDeckStore } from "@/app/stores/deckStore";
import { useDraftStore } from "@/app/stores/draftStore";
import type { DeckState } from "@/core/types";

interface UseSharedDeckLoaderProps {
  deckBuilderModalOpen: boolean;
  setDeckBuilderModalOpen: (open: boolean) => void;
}

/**
 * Opens the deck named by `?deck=` in the deck builder, and goes back to the
 * selected seat's own deck once the builder closes.
 */
export function useSharedDeckLoader({
  deckBuilderModalOpen,
  setDeckBuilderModalOpen,
}: UseSharedDeckLoaderProps): void {
  const searchParams = useSearchParams();
  const sharedDeckId = searchParams.get("deck");

  useEffect(() => {
    if (!sharedDeckId) return;

    async function loadSharedDeck() {
      try {
        const res = await fetch(`/api/deck/${sharedDeckId}`);
        if (!res.ok) {
          console.error(`Failed to load shared deck ${sharedDeckId}: ${res.status}`);
          return;
        }
        const snapshot = (await res.json()) as DeckState;
        useDeckStore.getState().enterSharedView(snapshot);
        setDeckBuilderModalOpen(true);
      } catch (err) {
        console.error("Failed to load shared deck:", err);
      }
    }

    loadSharedDeck();
  }, [sharedDeckId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (deckBuilderModalOpen || useDeckStore.getState().deckView !== "shared") return;
    const { activeDraft, selectedSeat } = useDraftStore.getState();
    useDeckStore.getState().showOwnDeck(activeDraft, selectedSeat);
  }, [deckBuilderModalOpen]);
}
