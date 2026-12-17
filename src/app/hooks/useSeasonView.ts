import { useCallback, useEffect, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { track } from "@vercel/analytics/react";
import { useDraftStore } from "@/app/stores/draftStore";
import { useDeckStore } from "@/app/stores/deckStore";

interface UseSeasonViewReturn {
  /** The season being viewed (a date or "latest"), or null when closed. */
  seasonDate: string | null;
  openSeason: (date: string) => void;
  changeSeason: (date: string) => void;
  closeSeason: () => void;
}

/** The current URL with its season replaced, or removed when date is null. */
function urlForSeason(date: string | null): string {
  const url = new URL(window.location.href);
  if (date === null) {
    url.searchParams.delete("season");
  } else {
    url.searchParams.set("season", date);
    // Otherwise a copied season link would also open the shared deck on top.
    url.searchParams.delete("deck");
  }
  return url.toString();
}

/**
 * Season view state. The URL is the only place it lives, so the view can be
 * linked to and the browser's Back button closes it.
 */
export function useSeasonView(): UseSeasonViewReturn {
  const seasonDate = useSearchParams().get("season") || null;

  const openSeason = useCallback((date: string) => {
    window.history.pushState(null, "", urlForSeason(date));
    track("season_view_open");
  }, []);

  const changeSeason = useCallback((date: string) => {
    window.history.replaceState(null, "", urlForSeason(date));
  }, []);

  const closeSeason = useCallback(() => {
    window.history.replaceState(null, "", urlForSeason(null));
  }, []);

  return { seasonDate, openSeason, changeSeason, closeSeason };
}

interface UseSeatPeekProps {
  deckBuilderModalOpen: boolean;
  openDeckBuilder: () => void;
}

/**
 * Open any seat's deck read-only in the deck builder, and put the viewer back on their
 * own draft and seat once the builder closes.
 */
export function useSeatPeek({
  deckBuilderModalOpen,
  openDeckBuilder,
}: UseSeatPeekProps): (draftId: string, seat: number) => void {
  const returnTo = useRef<{ draftId: string | null; seat: number | null } | null>(null);

  useEffect(() => {
    if (deckBuilderModalOpen || !returnTo.current) return;
    const { draftId, seat } = returnTo.current;
    returnTo.current = null;
    useDeckStore.getState().showOwnDeck(draftId, seat);
  }, [deckBuilderModalOpen]);

  return useCallback(
    (draftId: string, seat: number) => {
      const { activeDraft, selectedSeat } = useDraftStore.getState();
      // Already peeking (the name keeps focus, so Enter fires it again): the
      // current selection is the peeked seat, not the viewer's own.
      returnTo.current ??= { draftId: activeDraft, seat: selectedSeat };
      useDeckStore.getState().peekSeat(draftId, seat);
      openDeckBuilder();
      track("season_deck_open", { draft: draftId, seat });
    },
    [openDeckBuilder]
  );
}
