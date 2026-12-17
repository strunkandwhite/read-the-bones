"use client";

import { useEffect, useMemo, useCallback, useState, useRef } from "react";
import { useCardStore } from "@/app/stores/cardStore";
import { useDraftStore } from "@/app/stores/draftStore";
import { useLiveStore } from "@/app/stores/liveStore";
import { useCardStatus, getImageUrl, useIsAuthed, useLocalDeckMode } from "@/app/stores/selectors";
import { isLocalClient } from "@/core/isLocal";
import { colorPairBg } from "@/core/manaColors";
import type { CardStatsData } from "@/app/stores/cardStore";
import { DistributionHistogram } from "./DistributionHistogram";
import { Sparkline } from "./Sparkline";
import { ColorPills } from "./ManaSymbols";
import type { DraftScore } from "@/core/types";

import type { CardStatus } from "@/core/cardStatus";
import { ciMarginPct } from "@/core/wilsonInterval";
import { cardNameKey } from "@/core/cardNames";
import type { PartnerEntry } from "@/core/partners";

// Minimum duration (ms) to show the disabled state after an add or remove,
// so the UI change is perceptible even if the server responds instantly.
const ACTION_PENDING_MIN_MS = 600;

export function CardStatsModal() {
  // Card store
  const selectedCard = useCardStore((s) => s.selectedCard);
  const clearSelectedCard = useCardStore((s) => s.clearSelectedCard);
  const data = useCardStore((s) => s.cardStatsDetail);
  const loading = useCardStore((s) => s.cardStatsLoading);
  const cardPartners = useCardStore((s) => s.cardPartners);
  const cubeCards = useCardStore((s) => s.cardData.cards);
  const cubeCopies = useCardStore((s) => s.cardData.cubeCopies);
  const bannedCardNames = useCardStore((s) => s.cardData.bannedCardNames);

  // Draft store
  const activeDraft = useDraftStore((s) => s.activeDraft);
  const board = useDraftStore((s) => s.board);
  const boardPhase = board?.phase;

  // Live store
  const addFloat = useLiveStore((s) => s.addFloat);
  const removeFloat = useLiveStore((s) => s.removeFloat);

  const isAuthed = useIsAuthed();
  const localDeckMode = useLocalDeckMode();
  const isOpen = !!selectedCard;
  const isLocal = useMemo(() => isLocalClient(), []);
  const isLiveDraft = !!activeDraft && boardPhase === "drafting";

  const partnerStatuses = useMemo(
    () =>
      activeDraft && Array.isArray(board?.picks)
        ? partnerStatusesFor(cardPartners, cubeCards, cubeCopies, bannedCardNames, board!.picks)
        : null,
    [activeDraft, board, cardPartners, cubeCards, cubeCopies, bannedCardNames]
  );

  const scryfallImageUrl = useMemo(() => getImageUrl(selectedCard), [selectedCard]);

  // useCardStatus subscribes to all actual inputs of getCardStatus (float, pick, taken,
  // seat) so this result updates reactively without a hand-mirrored dep list.
  const cardStatus: CardStatus = useCardStatus(selectedCard ?? null);

  // Disable the button briefly after any action to prevent double-clicks.
  // Re-enables after the server confirms (cardStatus changes) or 600ms, whichever is later.
  const [actionPending, setActionPending] = useState(false);
  const actionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const minimumElapsedRef = useRef(false);

  // When cardStatus changes AND minimum time has elapsed, re-enable.
  useEffect(() => {
    if (actionPending && minimumElapsedRef.current) {
      setActionPending(false);
      minimumElapsedRef.current = false;
    }
  }, [cardStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setActionPending(false); // eslint-disable-line react-hooks/set-state-in-effect -- resetting UI state when selected card changes
    minimumElapsedRef.current = false;
    if (actionTimerRef.current) clearTimeout(actionTimerRef.current);
  }, [selectedCard]);

  const startAction = useCallback(() => {
    setActionPending(true);
    minimumElapsedRef.current = false;
    if (actionTimerRef.current) clearTimeout(actionTimerRef.current);
    actionTimerRef.current = setTimeout(() => {
      minimumElapsedRef.current = true;
      // If cardStatus already changed while we were waiting, re-enable now
      setActionPending(false);
    }, ACTION_PENDING_MIN_MS);
  }, []);

  const handleFloat = useCallback(() => {
    if (!selectedCard) return;
    startAction();
    addFloat(selectedCard);
  }, [selectedCard, addFloat, startAction]);

  const handleUnfloat = useCallback(() => {
    if (!selectedCard) return;
    startAction();
    removeFloat(selectedCard);
  }, [selectedCard, removeFloat, startAction]);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") clearSelectedCard();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isOpen, clearSelectedCard]);

  if (!isOpen || !selectedCard) return null;

  const canFloat = (isLiveDraft && isAuthed) || localDeckMode;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onClick={clearSelectedCard}
    >
      <div
        className="mx-4 max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-xl border border-zinc-800 shadow-2xl"
        style={{ background: "#1a1917" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex justify-end px-3 pt-3">
          <button
            type="button"
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-white"
            onClick={clearSelectedCard}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        <div className="-mt-5 flex flex-col gap-5 p-5 sm:flex-row">
          {/* Left / Top: Card image + actions */}
          <div className="shrink-0 sm:w-[220px]">
            {scryfallImageUrl && (
              <img
                src={scryfallImageUrl}
                alt={selectedCard}
                width={220}
                height={308}
                className="mx-auto w-[180px] rounded-lg sm:w-[220px]"
              />
            )}
            {canFloat && (cardStatus === "none" || cardStatus === "floated") && (
              <div className="mt-3 flex flex-col gap-2">
                <FloatButton
                  isFloated={cardStatus === "floated"}
                  disabled={actionPending}
                  localDeckMode={localDeckMode}
                  onFloat={handleFloat}
                  onUnfloat={handleUnfloat}
                />
              </div>
            )}
          </div>

          {/* Right / Bottom: Stats */}
          <div className="min-w-0 flex-1">
            {loading ? (
              <div className="text-sm text-gray-500">Loading stats...</div>
            ) : data ? (
              <StatsContent
                data={data}
                isLocal={isLocal}
                partners={isLocal ? cardPartners : []}
                partnerStatuses={partnerStatuses}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Helpers ---

/** Aggregate same-date drafts into a single sparkline point using geometric mean */
function aggregateByDate(history: StatsData["pick_history"]): DraftScore[] {
  // Group entries by date
  const byDate = new Map<string, StatsData["pick_history"]>();
  for (const h of history) {
    const group = byDate.get(h.draftDate) ?? [];
    group.push(h);
    byDate.set(h.draftDate, group);
  }

  const result: DraftScore[] = [];
  for (const [date, entries] of byDate) {
    if (entries.length === 1) {
      const h = entries[0];
      result.push({
        draftId: h.draftId,
        date,
        draftName: h.draftName,
        pickPosition: h.pickPosition,
        wasPicked: h.picked,
        numDrafters: h.numSeats,
        round: Math.ceil(h.pickPosition / h.numSeats),
      });
    } else {
      // Aggregate: geometric mean of pick positions
      const logSum = entries.reduce((sum, h) => sum + Math.log(Math.max(1, h.pickPosition)), 0);
      const geomean = Math.round(Math.exp(logSum / entries.length));
      const pickedCount = entries.filter((h) => h.picked).length;
      const avgSeats = Math.round(entries.reduce((sum, h) => sum + h.numSeats, 0) / entries.length);
      result.push({
        draftId: entries[0].draftId,
        date,
        draftName: `${entries.length} drafts`,
        pickPosition: geomean,
        wasPicked: pickedCount > 0,
        numDrafters: avgSeats,
        round: Math.ceil(geomean / avgSeats),
        pickedCount,
        totalCount: entries.length,
      });
    }
  }
  return result;
}

/**
 * Where each partner stands in the active draft: in the card table or not,
 * banned, and otherwise whether every copy has been taken (and at which pick).
 * Names are matched by cardNameKey because deck rows, the table, bans and
 * picks can differ in case or double-faced naming.
 */
function partnerStatusesFor(
  partners: PartnerEntry[],
  cubeCards: { cardName: string }[],
  cubeCopies: Record<string, number>,
  bannedCardNames: string[] | undefined,
  picks: { pickN: number; cardName: string }[]
): Map<string, string> {
  const bannedKeys = new Set((bannedCardNames ?? []).map(cardNameKey));
  const copiesByKey = new Map<string, number>();
  for (const { cardName } of cubeCards) {
    copiesByKey.set(cardNameKey(cardName), cubeCopies[cardName] ?? 1);
  }
  const picksByKey = new Map<string, number[]>();
  for (const { cardName, pickN } of picks) {
    const key = cardNameKey(cardName);
    picksByKey.set(key, [...(picksByKey.get(key) ?? []), pickN]);
  }

  const statuses = new Map<string, string>();
  for (const { cardName } of partners) {
    const key = cardNameKey(cardName);
    const copies = copiesByKey.get(key);
    const takenAt = picksByKey.get(key) ?? [];
    if (copies === undefined) statuses.set(key, "not in this cube");
    else if (bannedKeys.has(key)) statuses.set(key, "banned in this draft");
    else if (takenAt.length >= copies) statuses.set(key, `taken, pick ${Math.max(...takenAt)}`);
    else statuses.set(key, "available");
  }
  return statuses;
}

// --- Stats content ---

type StatsData = CardStatsData;

function StatsContent({
  data,
  isLocal,
  partners,
  partnerStatuses,
}: {
  data: StatsData;
  isLocal?: boolean;
  partners: PartnerEntry[];
  partnerStatuses: Map<string, string> | null;
}) {
  const { pick, wins, pick_history, pick_distribution, times_banned, color_pair_breakdown } = data;

  // Transform pick_history to DraftScore[], aggregating same-date drafts
  const sparklineHistory: DraftScore[] = aggregateByDate(pick_history);

  return (
    <div className="space-y-4">
      {/* Key stats */}
      <div className="grid grid-cols-2 gap-3 text-sm">
        <StatRow label="Pick Score" value={pick.geomean_pick.toFixed(1)} />
        <StatRow
          label="Picked"
          value={`${pick.times_picked} / ${pick_history.length}`}
          annotation={times_banned > 0 ? `banned ${times_banned}x` : undefined}
        />
        {isLocal && wins && (
          <StatRow
            label="GPWR"
            value={`${(wins.win_rate * 100).toFixed(0)}%`}
            annotation={`\u00b1${ciMarginPct(wins.win_rate_ci)}%`}
          />
        )}
      </div>

      {partners.length > 0 && (
        <div>
          <div className="mb-1.5 text-xs font-medium text-zinc-400">Played with</div>
          <ul className="space-y-1 text-sm">
            {partners.map((partner) => (
              <li key={partner.cardName} className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate text-white">{partner.cardName}</span>
                <span className="text-zinc-400">
                  {partner.decksTogether} of {partner.decksWithCard}
                </span>
                {partnerStatuses && (
                  <span className="w-28 text-right text-xs text-zinc-500">
                    {partnerStatuses.get(cardNameKey(partner.cardName))}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Color pair breakdown */}
      {color_pair_breakdown.length > 0 && (
        <div>
          <div className="mb-1.5 text-xs font-medium text-zinc-400">Deck Colors</div>
          <div className="flex flex-wrap gap-1.5">
            {color_pair_breakdown.map((cp) => (
              <span
                key={cp.colorPair}
                className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs"
                style={{ backgroundColor: colorPairBg(cp.colorPair) }}
              >
                <ColorPills colors={cp.colorPair.split("")} />
                <span className="text-zinc-300">{cp.percentage}%</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Charts side-by-side */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <div className="mb-1.5 text-xs font-medium text-zinc-400">Pick Distribution</div>
          <DistributionHistogram distribution={pick_distribution} />
        </div>
        {sparklineHistory.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-zinc-400">Draft History</div>
            <Sparkline history={sparklineHistory} />
          </div>
        )}
      </div>
    </div>
  );
}

function StatRow({
  label,
  value,
  annotation,
}: {
  label: string;
  value: string;
  annotation?: string;
}) {
  return (
    <div>
      <div className="text-xs text-zinc-400">{label}</div>
      <div className="font-medium text-white">
        {value}
        {annotation && (
          <span className="ml-1 text-xs font-normal text-zinc-500">({annotation})</span>
        )}
      </div>
    </div>
  );
}

// --- Float button ---

const FLOAT_TOOLTIP = "Private shortlist that shows up in your deck builder.";
const UNFLOAT_TOOLTIP = "Drop this from your shortlist.";
const ADD_TO_DECK_BUILDER_TOOLTIP =
  "Track this in your deck builder as a card you're hoping to get.";
const REMOVE_FROM_DECK_BUILDER_TOOLTIP = "Stop tracking this card.";

interface FloatButtonProps {
  isFloated: boolean;
  disabled: boolean;
  localDeckMode: boolean;
  onFloat: () => void;
  onUnfloat: () => void;
}

/** Add when the card is not floated, Remove when it is. */
function FloatButton({ isFloated, disabled, localDeckMode, onFloat, onUnfloat }: FloatButtonProps) {
  const label = isFloated
    ? localDeckMode
      ? "Remove from Deck Builder"
      : "Unfloat"
    : localDeckMode
      ? "Add to Deck Builder"
      : "Float";
  const tooltip = isFloated
    ? localDeckMode
      ? REMOVE_FROM_DECK_BUILDER_TOOLTIP
      : UNFLOAT_TOOLTIP
    : localDeckMode
      ? ADD_TO_DECK_BUILDER_TOOLTIP
      : FLOAT_TOOLTIP;

  return (
    <button
      className="w-full cursor-pointer rounded-lg bg-zinc-700 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-zinc-600 disabled:cursor-not-allowed disabled:opacity-40"
      onClick={isFloated ? onUnfloat : onFloat}
      disabled={disabled}
      title={tooltip}
    >
      {label}
    </button>
  );
}
