// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { CardStatsModal } from "./CardStatsModal";
import type { PartnerEntry } from "@/core/partners";
import { useCardStore } from "@/app/stores/cardStore";
import { useDraftStore } from "@/app/stores/draftStore";
import { useDeckStore } from "@/app/stores/deckStore";
import { useCanEditDeck } from "@/app/stores/selectors";

// Mock the Zustand stores
vi.mock("@/app/stores/cardStore", () => {
  const store: ReturnType<typeof vi.fn> & { getState: ReturnType<typeof vi.fn> } = Object.assign(
    vi.fn(),
    {
      getState: vi.fn(() => ({
        scryfallDataMap: new Map(),
        seatCardNames: new Set(),
        takenCardNamesSet: new Set(),
      })),
    }
  );
  return { useCardStore: store };
});

vi.mock("@/app/stores/draftStore", () => {
  const store: ReturnType<typeof vi.fn> & { getState: ReturnType<typeof vi.fn> } = Object.assign(
    vi.fn(),
    {
      getState: vi.fn(() => ({
        selectedSeat: null,
      })),
    }
  );
  return { useDraftStore: store };
});

vi.mock("@/app/stores/deckStore", () => ({ useDeckStore: vi.fn() }));

vi.mock("@/app/stores/selectors", () => ({
  useCanEditDeck: vi.fn(() => false),
  useCardStatus: vi.fn(() => "none" as const),
  getImageUrl: vi.fn((name: string | null) =>
    name ? "https://cards.scryfall.io/normal/front/bolt.jpg" : undefined
  ),
}));

vi.mock("@/core/isLocal", () => ({
  isLocalClient: vi.fn(() => false),
}));

const mockCardStatsData = {
  pick: { drafts_in_pool: 5, times_picked: 4, avg_pick: 10.2, median_pick: 9, geomean_pick: 12.4 },
  pick_history: [],
  pick_distribution: Array(15).fill(0),
  times_banned: 0,
  color_pair_breakdown: [{ colorPair: "RW", percentage: 55, deckCount: 3 }],
};

function setupStoreMocks(
  overrides: {
    selectedCard?: string | null;
    isOpen?: boolean;
    activeDraft?: string | null;
    boardPhase?: string | null;
    canEditDeck?: boolean;
    partners?: PartnerEntry[];
    cubeCardNames?: string[];
    bannedCardNames?: string[];
    picks?: { pickN: number; cardName: string }[];
  } = {}
) {
  const cardState: Record<string, unknown> = {
    selectedCard: overrides.selectedCard ?? "Lightning Bolt",
    clearSelectedCard: vi.fn(),
    cardStatsDetail: mockCardStatsData,
    cardStatsLoading: false,
    selectCard: vi.fn(),
    cardPartners: overrides.partners ?? [],
    cardData: {
      cards: (overrides.cubeCardNames ?? []).map((cardName) => ({ cardName })),
      cubeCopies: {},
      bannedCardNames: overrides.bannedCardNames,
    },
  };

  const draftState: Record<string, unknown> = {
    activeDraft: overrides.activeDraft ?? null,
    board:
      overrides.boardPhase || overrides.picks
        ? { phase: overrides.boardPhase ?? "drafting", picks: overrides.picks ?? [] }
        : null,
  };

  const deckStoreState: Record<string, unknown> = {
    addFloat: vi.fn(),
    removeFloat: vi.fn(),
  };

  (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector: (state: Record<string, unknown>) => unknown) => selector(cardState)
  );
  (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector: (state: Record<string, unknown>) => unknown) => selector(draftState)
  );
  (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (selector: (state: Record<string, unknown>) => unknown) => selector(deckStoreState)
  );
  vi.mocked(useCanEditDeck).mockReturnValue(overrides.canEditDeck ?? false);
}

beforeEach(() => {
  setupStoreMocks();
});

afterEach(() => {
  cleanup();
});

describe("CardStatsModal", () => {
  it("renders card image when open", () => {
    render(<CardStatsModal />);
    const img = screen.getByAltText("Lightning Bolt");
    expect(img).toBeTruthy();
  });

  it("shows pick score", () => {
    render(<CardStatsModal />);
    expect(screen.getByText("12.4")).toBeTruthy();
  });

  it("shows color pair breakdown pills", () => {
    render(<CardStatsModal />);
    expect(screen.getByText("55%")).toBeTruthy();
  });

  it("does not render when selectedCard is null", () => {
    cleanup();
    // Verify mock applies correctly
    (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (selector: (state: Record<string, unknown>) => unknown) =>
        selector({
          selectedCard: null,
          clearSelectedCard: vi.fn(),
          cardStatsDetail: null,
          cardStatsLoading: false,
          selectCard: vi.fn(),
          cardPartners: [],
          cardData: { cards: [], cubeCopies: {} },
        })
    );
    (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (selector: (state: Record<string, unknown>) => unknown) => selector({ activeDraft: null })
    );
    (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      (selector: (state: Record<string, unknown>) => unknown) =>
        selector({
          addFloat: vi.fn(),
          removeFloat: vi.fn(),
        })
    );
    const { container } = render(<CardStatsModal />);
    expect(container.children.length).toBe(0);
  });

  it("shows Add to Deck Builder when the viewer can edit the seat's deck", async () => {
    const { useCardStatus } = await import("@/app/stores/selectors");
    (useCardStatus as ReturnType<typeof vi.fn>).mockReturnValue("none");

    setupStoreMocks({ activeDraft: "test-draft", boardPhase: "complete", canEditDeck: true });
    render(<CardStatsModal />);
    expect(screen.getByRole("button", { name: "Add to Deck Builder" })).toBeTruthy();
  });

  it("shows no action buttons when the deck cannot be edited: no seat, a peek or a shared deck", async () => {
    const { useCardStatus } = await import("@/app/stores/selectors");
    setupStoreMocks({ activeDraft: "test-draft", boardPhase: "drafting", canEditDeck: false });
    for (const status of ["none", "floated"] as const) {
      (useCardStatus as ReturnType<typeof vi.fn>).mockReturnValue(status);
      render(<CardStatsModal />);
      expect(screen.queryByRole("button", { name: "Add to Deck Builder" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove from Deck Builder" })).toBeNull();
      cleanup();
    }
  });

  describe("action button interactions", () => {
    async function setupWithActions(status: "none" | "floated" | "picked" | "taken" = "none") {
      const { useCardStatus } = await import("@/app/stores/selectors");
      (useCardStatus as ReturnType<typeof vi.fn>).mockReturnValue(status);

      const addFloat = vi.fn();
      const removeFloat = vi.fn();
      const clearSelectedCard = vi.fn();

      (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            selectedCard: "Lightning Bolt",
            clearSelectedCard,
            cardStatsDetail: mockCardStatsData,
            cardStatsLoading: false,
            selectCard: vi.fn(),
            cardPartners: [],
            cardData: { cards: [], cubeCopies: {} },
          })
      );
      (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({ activeDraft: "test-draft", board: { phase: "drafting", picks: [] } })
      );
      (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            addFloat,
            removeFloat,
          })
      );
      vi.mocked(useCanEditDeck).mockReturnValue(true);
      return { addFloat, removeFloat, clearSelectedCard };
    }

    it("clicking Add to Deck Builder calls addFloat with the selected card", async () => {
      const { addFloat } = await setupWithActions();
      render(<CardStatsModal />);

      fireEvent.click(screen.getByRole("button", { name: "Add to Deck Builder" }));

      expect(addFloat).toHaveBeenCalledWith("Lightning Bolt");
    });

    it("clicking Remove from Deck Builder on an added card calls removeFloat with the selected card", async () => {
      const { removeFloat } = await setupWithActions("floated");
      render(<CardStatsModal />);

      expect(screen.queryByRole("button", { name: "Add to Deck Builder" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Remove from Deck Builder" }));

      expect(removeFloat).toHaveBeenCalledWith("Lightning Bolt");
    });

    it("shows no action button for a card the seat already picked", async () => {
      await setupWithActions("picked");
      render(<CardStatsModal />);

      expect(screen.queryByRole("button", { name: "Add to Deck Builder" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove from Deck Builder" })).toBeNull();
    });

    it("shows no action button for a card whose every copy is taken", async () => {
      await setupWithActions("taken");
      render(<CardStatsModal />);

      expect(screen.queryByRole("button", { name: "Add to Deck Builder" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove from Deck Builder" })).toBeNull();
    });

    describe("after a click", () => {
      const addButton = (): HTMLButtonElement =>
        screen.getByRole("button", { name: "Add to Deck Builder" });

      beforeEach(() => vi.useFakeTimers());
      afterEach(() => vi.useRealTimers());

      it("disables the button for 600ms, so a double click adds the card once", async () => {
        const { addFloat } = await setupWithActions();
        render(<CardStatsModal />);
        expect(addButton().disabled).toBe(false);

        fireEvent.click(addButton());
        fireEvent.click(addButton());
        expect(addFloat).toHaveBeenCalledTimes(1);
        expect(addButton().disabled).toBe(true);

        act(() => vi.advanceTimersByTime(599));
        expect(addButton().disabled).toBe(true);
        act(() => vi.advanceTimersByTime(1));
        expect(addButton().disabled).toBe(false);
      });

      it("leaves the button enabled for another card", async () => {
        await setupWithActions();
        const { rerender } = render(<CardStatsModal />);
        fireEvent.click(addButton());
        expect(addButton().disabled).toBe(true);

        type Selector = (state: Record<string, unknown>) => unknown;
        const cardStore = useCardStore as unknown as ReturnType<typeof vi.fn>;
        const showsBolt = cardStore.getMockImplementation() as (selector: Selector) => unknown;
        cardStore.mockImplementation((selector: Selector) =>
          showsBolt((state: Record<string, unknown>) =>
            selector({ ...state, selectedCard: "Counterspell" })
          )
        );
        rerender(<CardStatsModal />);
        expect(addButton().disabled).toBe(false);
      });
    });
  });

  describe("close behaviour", () => {
    it("pressing Escape calls clearSelectedCard", async () => {
      const clearSelectedCard = vi.fn();
      (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            selectedCard: "Lightning Bolt",
            clearSelectedCard,
            cardStatsDetail: mockCardStatsData,
            cardStatsLoading: false,
            selectCard: vi.fn(),
            cardPartners: [],
            cardData: { cards: [], cubeCopies: {} },
          })
      );
      (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({ activeDraft: null, board: null })
      );
      (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            addFloat: vi.fn(),
            removeFloat: vi.fn(),
          })
      );

      render(<CardStatsModal />);

      fireEvent.keyDown(document, { key: "Escape" });

      expect(clearSelectedCard).toHaveBeenCalled();
    });

    it("clicking the backdrop (overlay div) calls clearSelectedCard", () => {
      const clearSelectedCard = vi.fn();
      (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            selectedCard: "Lightning Bolt",
            clearSelectedCard,
            cardStatsDetail: mockCardStatsData,
            cardStatsLoading: false,
            selectCard: vi.fn(),
            cardPartners: [],
            cardData: { cards: [], cubeCopies: {} },
          })
      );
      (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({ activeDraft: null, board: null })
      );
      (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            addFloat: vi.fn(),
            removeFloat: vi.fn(),
          })
      );

      const { container } = render(<CardStatsModal />);

      // The backdrop is the outermost div with bg-black/60 class
      const backdrop = container.firstElementChild as HTMLElement;
      expect(backdrop).toBeTruthy();
      fireEvent.click(backdrop);

      expect(clearSelectedCard).toHaveBeenCalled();
    });

    it("clicking inside the modal content does NOT call clearSelectedCard", () => {
      const clearSelectedCard = vi.fn();
      (useCardStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            selectedCard: "Lightning Bolt",
            clearSelectedCard,
            cardStatsDetail: mockCardStatsData,
            cardStatsLoading: false,
            selectCard: vi.fn(),
            cardPartners: [],
            cardData: { cards: [], cubeCopies: {} },
          })
      );
      (useDraftStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({ activeDraft: null, board: null })
      );
      (useDeckStore as unknown as ReturnType<typeof vi.fn>).mockImplementation(
        (selector: (state: Record<string, unknown>) => unknown) =>
          selector({
            addFloat: vi.fn(),
            removeFloat: vi.fn(),
          })
      );

      render(<CardStatsModal />);

      // Click the stats value (inside modal content) — should NOT close
      const pickScore = screen.getByText("12.4");
      fireEvent.click(pickScore);

      expect(clearSelectedCard).not.toHaveBeenCalled();
    });
  });

  describe("Played with (dev-only)", () => {
    const partners: PartnerEntry[] = [
      { cardName: "Chain Lightning", decksTogether: 18, decksWithCard: 28, expected: 9.5 },
      {
        cardName: "Brazen Borrower // Petty Theft",
        decksTogether: 12,
        decksWithCard: 28,
        expected: 6,
      },
      { cardName: "Lost Card", decksTogether: 9, decksWithCard: 28, expected: 4 },
    ];

    async function setLocalClient(value: boolean) {
      const { isLocalClient } = await import("@/core/isLocal");
      (isLocalClient as unknown as ReturnType<typeof vi.fn>).mockReturnValue(value);
    }

    afterEach(async () => {
      await setLocalClient(false);
    });

    it("lists partners with their status in the active draft", async () => {
      await setLocalClient(true);
      setupStoreMocks({
        partners,
        activeDraft: "test-draft",
        // The table and the picks spell the double-faced card by its front face only.
        cubeCardNames: ["Chain Lightning", "Brazen Borrower"],
        picks: [{ pickN: 14, cardName: "brazen borrower" }],
      });

      render(<CardStatsModal />);

      expect(screen.getByText("Played with")).toBeTruthy();
      expect(screen.getByText("18 of 28")).toBeTruthy();
      expect(screen.getByText("Chain Lightning")).toBeTruthy();
      expect(screen.getByText("available")).toBeTruthy();
      expect(screen.getByText("taken, pick 14")).toBeTruthy();
      expect(screen.getByText("not in this cube")).toBeTruthy();
    });

    it("marks a partner banned in the active draft rather than available", async () => {
      await setLocalClient(true);
      setupStoreMocks({
        partners,
        activeDraft: "test-draft",
        cubeCardNames: ["Chain Lightning", "Brazen Borrower // Petty Theft"],
        // Banned by its front face only, as drafts usually list it.
        bannedCardNames: ["Brazen Borrower", "Chain Lightning"],
        picks: [],
      });

      render(<CardStatsModal />);

      expect(screen.getAllByText("banned in this draft")).toHaveLength(2);
      expect(screen.queryByText("available")).toBeNull();
    });

    it("omits the status column with no draft selected", async () => {
      await setLocalClient(true);
      setupStoreMocks({ partners });

      render(<CardStatsModal />);

      expect(screen.getByText("Played with")).toBeTruthy();
      expect(screen.getByText("12 of 28")).toBeTruthy();
      expect(screen.queryByText("available")).toBeNull();
      expect(screen.queryByText("not in this cube")).toBeNull();
    });

    it("omits the section when there are no partners", async () => {
      await setLocalClient(true);
      setupStoreMocks({ partners: [] });

      render(<CardStatsModal />);

      expect(screen.queryByText("Played with")).toBeNull();
    });

    it("does not render off localhost", () => {
      setupStoreMocks({ partners });

      render(<CardStatsModal />);

      expect(screen.queryByText("Played with")).toBeNull();
    });

    it("shows no Worth Model or Desire by Pick block, even on localhost", async () => {
      await setLocalClient(true);
      setupStoreMocks({ partners });

      render(<CardStatsModal />);

      expect(screen.queryByText("Worth Model")).toBeNull();
      expect(screen.queryByText("Desire by Pick")).toBeNull();
    });
  });
});
