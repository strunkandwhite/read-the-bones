import { useState, useEffect, useRef } from "react";

interface UseModalManagementProps {
  activeDraft: string | null;
  selectedSeat: number | null;
  /**
   * While the season view is open the deck builder only opens on a clicked
   * player, so its remembered open state is neither restored nor updated.
   */
  seasonOpen: boolean;
}

interface UseModalManagementReturn {
  deckBuilderModalOpen: boolean;
  setDeckBuilderModalOpen: (open: boolean) => void;
  draftBoardOpen: boolean;
  setDraftBoardOpen: (open: boolean) => void;
}

export function useModalManagement({
  activeDraft,
  selectedSeat,
  seasonOpen,
}: UseModalManagementProps): UseModalManagementReturn {
  const [deckBuilderModalOpen, setDeckBuilderModalOpen] = useState(false);
  const [draftBoardOpen, setDraftBoardOpen] = useState(false);

  // Restore deck builder open state from localStorage after store hydration populates
  // activeDraft/selectedSeat. The mount-only [] effect ran before hydration, so the
  // guard on activeDraft/selectedSeat was always false. Instead we depend on those
  // values and use a once-guard ref so the restore fires at most once — on the first
  // render where both are non-null — and never re-opens after the user closes it.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    if (!activeDraft || selectedSeat === null) return;
    restoredRef.current = true;
    if (seasonOpen) return;
    const stored = localStorage.getItem("deckBuilderOpen");
    if (stored === "true") {
      setDeckBuilderModalOpen(true); // eslint-disable-line react-hooks/set-state-in-effect -- restoring state from an external system (localStorage) after hydration
    }
  }, [activeDraft, selectedSeat, seasonOpen]);

  // Persist modal open state to localStorage. Skip the initial render so the
  // stored "true" value isn't overwritten to "false" by the default state before
  // the restore effect above has a chance to read it.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    if (seasonOpen) return;
    localStorage.setItem("deckBuilderOpen", String(deckBuilderModalOpen));
  }, [deckBuilderModalOpen, seasonOpen]);

  // Close the deck builder when the draft or seat is deselected
  useEffect(() => {
    if (!activeDraft || selectedSeat === null) {
      setDeckBuilderModalOpen(false); // eslint-disable-line react-hooks/set-state-in-effect -- closing modal in response to prop-driven deselection
    }
  }, [activeDraft, selectedSeat]);

  // Close modal on Escape key
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && draftBoardOpen) {
        setDraftBoardOpen(false);
      }
      if (e.key === "Escape" && deckBuilderModalOpen) {
        setDeckBuilderModalOpen(false);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [deckBuilderModalOpen, draftBoardOpen]);

  return {
    deckBuilderModalOpen,
    setDeckBuilderModalOpen,
    draftBoardOpen,
    setDraftBoardOpen,
  };
}
