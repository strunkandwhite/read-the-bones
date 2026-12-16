"use client";

import { useMemo, useEffect, useState, useCallback, useRef } from "react";
import { useSharedDeckLoader } from "../hooks/useSharedDeckLoader";
import { useModalManagement } from "../hooks/useModalManagement";
import { useSeasonView, useSeatPeek } from "../hooks/useSeasonView";
import { track } from "@vercel/analytics/react";
import { CardTable } from "./CardTable";
import { CardStatsModal } from "./CardStatsModal";
import { ColorFilter } from "./ColorFilter";
import { Settings } from "./Settings";
import { StatsModal } from "./StatsModal";
import { PodViewIcon, DeckBuilderIcon } from "./icons";
import type { CardStatsResponse } from "@/core/getCards";
import type { DraftStatsResponse } from "@/core/getDraftStats";
import dynamic from "next/dynamic";
import { useScrollLock } from "@/app/hooks/useScrollLock";
import { isLocalClient } from "@/core/isLocal";

// DeckBuilderPanel pulls in @dnd-kit (heavy); DraftBoardModal is interaction-only.
// Both are gated behind activeDraft + selectedSeat conditionals, so they never
// render during SSR — dynamic imports keep them out of the initial JS bundle.
const DeckBuilderPanel = dynamic(
  () => import("./deck-builder/DeckBuilderPanel").then((m) => m.DeckBuilderPanel),
  { ssr: false }
);
const DraftBoardModal = dynamic(
  () => import("./draft-board/DraftBoardModal").then((m) => m.DraftBoardModal),
  { ssr: false }
);

const SeasonModal = dynamic(() => import("./season/SeasonModal").then((m) => m.SeasonModal), {
  ssr: false,
});

import { useHydration } from "../stores/hydration";
import { useDraftStore } from "../stores/draftStore";
import { useCardStore } from "../stores/cardStore";
import { useLiveStore } from "../stores/liveStore";
import { useIsAuthed, useMyDeckCardNames } from "../stores/selectors";
// Explicit cross-store wiring — ensures initialization order is documented.
// All stores are initialized by this import chain.
import "../stores/wiring";

export interface PageClientProps {
  initialCardData: CardStatsResponse;
  initialDraftStats: DraftStatsResponse;
  initialDraftId?: string;
}

/**
 * Client-side page component — layout shell.
 *
 * Child components subscribe to Zustand stores directly.
 * PageClient handles hydration, modal orchestration, and layout.
 */
export function PageClient({
  initialCardData,
  initialDraftStats,
  initialDraftId,
}: PageClientProps) {
  // Hydrate stores from SSR props
  useHydration({
    cardData: initialCardData,
    draftStats: initialDraftStats,
    completedDraftIds: initialCardData.completedDraftIds,
    initialDraftId,
  });

  // Minimal store reads needed for layout decisions
  const activeDraft = useDraftStore((s) => s.activeDraft);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const setSelectedSeat = useDraftStore((s) => s.setSelectedSeat);

  const cardData = useCardStore((s) => s.cardData);
  const searchQuery = useCardStore((s) => s.searchQuery);
  const setSearchQuery = useCardStore((s) => s.setSearchQuery);
  const clearSearch = useCardStore((s) => s.clearSearch);
  const setColorFilter = useCardStore((s) => s.setColorFilter);
  const searchFilteredCards = useCardStore((s) => s.searchFilteredCards);
  const displayCards = useCardStore((s) => s.displayCards);
  const scryfallMatchNames = useCardStore((s) => s.scryfallMatchNames);
  const selectedDrafts = useDraftStore((s) => s.selectedDrafts);
  const isLoading = useCardStore((s) => s.isLoading);
  const selectCard = useCardStore((s) => s.selectCard);
  const mySeat = useLiveStore((s) => s.mySeat);
  const isMyTurn = useLiveStore((s) => s.isMyTurn);
  const pickError = useLiveStore((s) => s.pickError);
  const setPickError = useLiveStore((s) => s.setPickError);
  const setDeckBuilderActive = useLiveStore((s) => s.setDeckBuilderActive);
  const boardPhase = useDraftStore((s) => s.board?.phase);

  const isAuthed = useIsAuthed();
  const myDeckCardNames = useMyDeckCardNames();
  const deckBuilderActive = useLiveStore((s) => s.deckBuilderActive);

  const { seasonDate, openSeason, changeSeason, closeSeason } = useSeasonView();

  const { deckBuilderModalOpen, setDeckBuilderModalOpen, draftBoardOpen, setDraftBoardOpen } =
    useModalManagement({
      activeDraft,
      selectedSeat,
      seasonOpen: seasonDate !== null,
    });

  // One lock for both: the deck builder opens over the season view, and
  // separate locks would restore the page's overflow out of order.
  useScrollLock(deckBuilderModalOpen || seasonDate !== null);

  const openDeckBuilder = () => {
    setDeckBuilderActive(true);
    setDeckBuilderModalOpen(true);
  };
  const viewSeasonSeat = useSeatPeek({ deckBuilderModalOpen, openDeckBuilder });

  const linkedSeason = (activeDraft && cardData.draftMetadata[activeDraft]?.date) || "latest";
  const handleOpenSeason = () => {
    setDraftBoardOpen(false);
    openSeason(linkedSeason);
  };

  const searchHelpTrackedRef = useRef(false);

  // Track page load performance
  const pageLoadTracked = useRef(false);
  useEffect(() => {
    if (!pageLoadTracked.current && cardData.cards.length > 0) {
      pageLoadTracked.current = true;
      const duration = performance.now();
      track("page_load", {
        duration_ms: Math.round(duration),
        card_count: cardData.cards.length,
      });
    }
  }, [cardData.cards.length]);

  // Clear color filter when viewport drops below lg (color filter icons hidden)
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const handler = (e: MediaQueryListEvent) => {
      if (!e.matches) setColorFilter([]);
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [setColorFilter]);

  // Mobile deck filter: shows only picked/queued/floated cards in card table
  const [deckFilterActive, setDeckFilterActive] = useState(false);

  // SSR-safe localhost detection: isLocalClient() is false during prerender,
  // and this outer shell may never re-render from store changes, so the SSR
  // value would stick without a post-mount state update.
  const [isLocalView, setIsLocalView] = useState(false);
  useEffect(() => {
    setIsLocalView(isLocalClient()); // eslint-disable-line react-hooks/set-state-in-effect -- intentional post-mount client detection
  }, []);

  // When mySeat resolves from token auth, auto-select that seat
  useEffect(() => {
    if (mySeat !== null && selectedSeat === null) {
      setSelectedSeat(mySeat);
    }
  }, [mySeat]); // eslint-disable-line react-hooks/exhaustive-deps

  useSharedDeckLoader({
    setDeckBuilderActive,
    setDeckBuilderModalOpen,
  });

  // Handle card click — opens card stats modal
  const handleCardClick = useCallback(
    (cardName: string) => {
      const excludeId = boardPhase === "drafting" ? (activeDraft ?? undefined) : undefined;
      selectCard(cardName, excludeId);
    },
    [boardPhase, activeDraft, selectCard]
  );

  // When deck filter is active (mobile), show only picked/queued/floated cards
  // Automatically deactivates when not authed (e.g., switching seats)
  const deckFilteredCards = useMemo(() => {
    if (!deckFilterActive || !isAuthed) return searchFilteredCards;
    return searchFilteredCards.filter((c) => myDeckCardNames.has(c.cardName));
  }, [deckFilterActive, isAuthed, searchFilteredCards, myDeckCardNames]);

  return (
    <div className="min-h-dvh bg-zinc-50 dark:bg-zinc-950">
      {/* Localhost shows the extra pick-timing columns (Usual range, Gone by
          next pick), which need more width than the production column set. */}
      <div
        className={`mx-auto px-4 pt-4 pb-0 sm:px-6 lg:px-8 ${
          isLocalView ? "max-w-[100rem]" : "max-w-7xl"
        }`}
      >
        {/* Toolbar — single row: Logo | Search | Color Filters | Actions */}
        <div className="mb-3 flex items-center gap-3">
          {/* Logo + Title */}
          <div className="flex shrink-0 items-center gap-3">
            <img
              src="/read-the-bones-art.jpg"
              alt="Read the Bones"
              title="The dead know lessons the living haven't learned."
              className="h-8 w-10 rounded object-cover shadow-sm"
            />
            <h1 className="hidden text-xl font-bold tracking-tight text-zinc-900 sm:block dark:text-zinc-100">
              Read the Bones
            </h1>
          </div>

          {/* Search — fills available space */}
          <div className="relative min-w-0 flex-1">
            <label htmlFor="search" className="sr-only">
              Search cards
            </label>
            <input
              id="search"
              type="text"
              placeholder="Search cards..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 bg-white py-1.5 pr-8 pl-3 text-sm text-zinc-900 placeholder-zinc-500 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={clearSearch}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-600 focus:ring-2 focus:ring-blue-500 focus:outline-none dark:text-zinc-500 dark:hover:text-zinc-300"
                aria-label="Clear search"
              >
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M6 18L18 6M6 6l12 12"
                  />
                </svg>
              </button>
            )}
          </div>

          {/* Syntax help tooltip */}
          <div className="group relative hidden sm:block">
            <button
              type="button"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-300 text-[10px] font-medium text-zinc-500 hover:border-zinc-400 hover:text-zinc-700 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-300"
              aria-label="Search syntax help"
              onMouseEnter={() => {
                if (!searchHelpTrackedRef.current) {
                  searchHelpTrackedRef.current = true;
                  track("search_help_viewed");
                }
              }}
            >
              ?
            </button>
            <div className="absolute top-full left-1/2 z-50 mt-2 hidden w-64 -translate-x-1/2 rounded-lg border border-zinc-200 bg-white p-3 text-sm shadow-lg group-hover:block dark:border-zinc-700 dark:bg-zinc-800">
              <div className="mb-2 font-medium text-zinc-900 dark:text-zinc-100">Search Syntax</div>
              <ul className="space-y-1 text-zinc-600 dark:text-zinc-300">
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">
                    t:creature
                  </code>{" "}
                  type
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">
                    o:flying
                  </code>{" "}
                  oracle text
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">
                    o:&quot;draw a card&quot;
                  </code>{" "}
                  phrase
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">c:r</code>{" "}
                  color (w/u/b/r/g/c/m)
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">c=ub</code>{" "}
                  exact colors
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">id:ubr</code>{" "}
                  color identity
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">m:GG</code>{" "}
                  mana cost
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">mv=3</code>{" "}
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">
                    mv&lt;=2
                  </code>{" "}
                  mana value
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">-t:land</code>{" "}
                  negation
                </li>
                <li>
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">or</code>{" "}
                  <code className="rounded bg-zinc-100 px-1 text-xs dark:bg-zinc-700">( )</code>{" "}
                  logic
                </li>
              </ul>
              <div className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
                <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-700">t:instant c:u</code> =
                AND,{" "}
                <code className="rounded bg-zinc-100 px-1 dark:bg-zinc-700">
                  (t:instant or t:sorcery) c:u
                </code>{" "}
                = grouped OR
              </div>
            </div>
          </div>

          {/* Color Filter — hidden below lg */}
          <div className="hidden shrink-0 lg:block">
            <ColorFilter />
          </div>

          {/* Divider — visible when color filters are */}
          <div className="hidden h-5 w-px bg-zinc-300 lg:block dark:bg-zinc-600" />

          {/* Action Buttons */}
          <div className="flex shrink-0 items-center gap-1">
            {activeDraft && (
              <button
                onClick={() => setDraftBoardOpen(!draftBoardOpen)}
                className={`cursor-pointer rounded-md p-2 transition-colors hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                  mySeat !== null && isMyTurn
                    ? "animate-pulse text-emerald-400"
                    : "text-zinc-500 dark:text-zinc-400"
                }`}
                title={
                  isMyTurn
                    ? "Your Pick!"
                    : selectedSeat !== null
                      ? `${activeDraft}, Seat ${selectedSeat}`
                      : `Pod View — ${activeDraft}`
                }
                aria-label={
                  isMyTurn
                    ? "Your Pick!"
                    : selectedSeat !== null
                      ? `Pod View — ${activeDraft}, Seat ${selectedSeat}`
                      : `Pod View — ${activeDraft}`
                }
              >
                <PodViewIcon className="h-6 w-6" />
              </button>
            )}
            {activeDraft && selectedSeat !== null && (
              <button
                onClick={() => {
                  // On mobile (< 640px), toggle card table filter instead of modal
                  const isMobile = window.innerWidth < 640;
                  if (isMobile) {
                    setDeckFilterActive((prev) => !prev);
                    return;
                  }
                  const wasOpen = deckBuilderModalOpen;
                  if (!deckBuilderActive) {
                    setDeckBuilderActive(true);
                  }
                  setDeckBuilderModalOpen(!wasOpen);
                  if (!wasOpen && activeDraft && selectedSeat !== null) {
                    track("deck_builder_open", {
                      draft: activeDraft,
                      seat: selectedSeat,
                    });
                  }
                }}
                title="Deck Builder"
                aria-label="Deck Builder"
                className={`cursor-pointer rounded-lg p-2 transition-colors ${
                  deckBuilderModalOpen || deckFilterActive
                    ? "bg-blue-600 text-white shadow-sm shadow-blue-900/40 hover:bg-blue-500"
                    : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <DeckBuilderIcon className="h-6 w-6" />
              </button>
            )}
            <StatsModal />
            <Settings linkedSeason={linkedSeason} onOpenSeason={handleOpenSeason} />
          </div>
        </div>

        {pickError && (
          <div className="mb-2 flex items-center justify-between rounded-md border border-red-800/50 bg-red-950/50 px-3 py-2 text-xs text-red-300">
            <span>{pickError}</span>
            <button
              onClick={() => setPickError(null)}
              className="ml-2 text-red-400 hover:text-red-200"
            >
              &times;
            </button>
          </div>
        )}

        {/* Card Table */}
        {deckFilteredCards.length > 0 ? (
          <CardTable cards={deckFilteredCards} onCardClick={handleCardClick} />
        ) : (
          <div className="rounded-lg border border-zinc-200 bg-white p-12 text-center dark:border-zinc-700 dark:bg-zinc-900">
            <p className="text-zinc-500 dark:text-zinc-400">
              {selectedDrafts.size === 0
                ? "No drafts selected. Open Settings to select drafts."
                : scryfallMatchNames
                  ? "No cards in your pool match that search."
                  : displayCards.length === 0
                    ? "No card data available."
                    : "No cards match your filters."}
            </p>
          </div>
        )}

        {/* Footer */}
        <div className="flex h-10 items-center justify-center gap-1.5 text-xs text-zinc-500">
          <a
            href="https://github.com/strunkandwhite/read-the-bones"
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-zinc-700 dark:hover:text-zinc-400"
            aria-label="GitHub repository"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 16 16"
              fill="currentColor"
              className="h-4 w-4"
            >
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
            </svg>
          </a>
          <span>
            made by{" "}
            <a
              href="https://github.com/strunkandwhite"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-zinc-700 dark:hover:text-zinc-400"
            >
              jack
            </a>
          </span>
        </div>

        {/* Loading overlay */}
        {isLoading && (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/20">
            <div className="rounded-lg bg-white px-6 py-4 shadow-lg dark:bg-zinc-800">
              <p className="text-zinc-700 dark:text-zinc-300">Loading draft data...</p>
            </div>
          </div>
        )}
      </div>

      {/* Draft Board Modal */}
      {draftBoardOpen && activeDraft && (
        <DraftBoardModal
          draftId={activeDraft}
          draftName={cardData.draftMetadata[activeDraft]?.name}
          isOpen={draftBoardOpen}
          onClose={() => setDraftBoardOpen(false)}
          onOpenSeason={handleOpenSeason}
        />
      )}

      {/* Season view — rendered before the deck builder, which opens on top of it */}
      {seasonDate !== null && (
        <SeasonModal
          date={seasonDate}
          escapeDisabled={deckBuilderModalOpen}
          onDateChange={changeSeason}
          onSeatClick={viewSeasonSeat}
          onClose={closeSeason}
        />
      )}

      {/* Deck Builder Modal */}
      {deckBuilderModalOpen && activeDraft && selectedSeat !== null && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-[2px] sm:items-center"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeckBuilderModalOpen(false);
          }}
        >
          <div className="flex max-h-[95dvh] w-full max-w-7xl flex-col rounded-t-xl shadow-[0_0_60px_-12px_rgba(0,0,0,0.8)] sm:mx-3 sm:rounded-xl">
            <DeckBuilderPanel
              draftName={cardData.draftMetadata[activeDraft]?.name ?? activeDraft}
              onClose={() => setDeckBuilderModalOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Card Stats Modal */}
      <CardStatsModal />
    </div>
  );
}
