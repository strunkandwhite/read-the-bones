"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useReactTable,
  getCoreRowModel,
  getSortedRowModel,
  getFilteredRowModel,
  flexRender,
  createColumnHelper,
  SortingState,
  VisibilityState,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { EnrichedCardStats } from "@/core/types";
import { filterCardsByColor } from "@/core/colorFilter";
import { displayManaCost } from "@/core/manaCost";
import { ManaSymbols, ColorPills } from "./ManaSymbols";
import { CardNameCell } from "./CardNameCell";
import { track } from "@vercel/analytics/react";
import { useSlowRenderTracking } from "../hooks/useSlowRenderTracking";
import { InfoTooltip } from "./InfoTooltip";
import { useCardStore } from "../stores/cardStore";
import { useDraftStore } from "../stores/draftStore";
import { useCardStatuses } from "../stores/selectors";
import { isLocalClient } from "@/core/isLocal";
import { clipRange, DEFAULT_TOTAL_PICKS, timingWindow } from "@/core/pickTiming";
import { getTotalPicks } from "@/core/snakeDraft";
import { formatUsualRange, goneCell, type TimingContext } from "./pickTimingCells";

export interface CardTableProps {
  cards: EnrichedCardStats[];
  onCardClick?: (cardName: string) => void;
}

const columnHelper = createColumnHelper<EnrichedCardStats>();

const PICK_EXPLANATION = `Weighted geometric mean of pick positions across all drafts.

Weighting factors:
• Copy weight: 0.5^(n-1) for nth copy
• Unpicked cards: 0.5x weight (position set to pool size)
• Session recency: a recent draft counts for more than an old one, and drafts sharing a date count as one session, not one per pod`;

const USUAL_RANGE_EXPLANATION = `Where this card normally gets picked: the 10th to 90th percentile of the pick positions it has gone at, so about four times in five it goes inside this range. Clipped to the draft's size. "—" = too few picks to say.`;

const GONE_LABELS_EXPLANATION = `"(overdue)" = the card is already past where it usually goes, so the estimate is the cube-wide rate at which overdue cards get taken. "—" = no spread to measure, the first copy is already gone, or your seat has no further turn.`;

/**
 * What the gone column measures, for the header tooltip. `timingPick` is the
 * pick in the header; null when the selected seat has no turn left to wait for.
 */
function goneExplanation(timingPick: number | null, measuredForSeat: boolean): string {
  if (timingPick === null) {
    return `Your seat has no turn after its current or next pick, so nothing can be measured.\n\n${GONE_LABELS_EXPLANATION}`;
  }
  const measured = measuredForSeat
    ? `The measured chance another seat takes this card between your pick ${timingPick} and your following turn. Pick ${timingPick} is your next pick, or the last of a run of back-to-back picks, since you choose those together. If it is not your turn yet, the card can also be taken before your pick ${timingPick} comes; that is not counted here.`
    : `The measured chance this card is taken within two snake turns of pick ${timingPick}: the draft's current pick, or pick 1 when no draft is in progress. Select a seat in a draft to measure it from your own next pick.`;
  return `${measured}\n\n${GONE_LABELS_EXPLANATION}`;
}

export function CardTable({ cards, onCardClick }: CardTableProps) {
  useSlowRenderTracking("card_table");

  // Read from stores
  const colorFilter = useCardStore((s) => s.colorFilter);
  const colorFilterMode = useCardStore((s) => s.colorFilterMode);
  const currentCubeCopies = useCardStore((s) => s.cardData).cubeCopies;
  const takenCardNames = useCardStore((s) => s.takenCardNamesSet);
  const takenCardCounts = useCardStore((s) => s.takenCardCounts);
  const isLocal = useMemo(() => isLocalClient(), []);
  const seatCardNames = useCardStore((s) => s.seatCardNames);
  const timingModel = useCardStore((s) => s.timingModel);
  const board = useDraftStore((s) => s.board);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const liveDraftStatus = useDraftStore((s) => s.liveDraftStatus);

  // Gone-by-next-pick is state-dependent: it starts from the live draft's
  // current pick while drafting, pick 1 (a draft-start priority board)
  // otherwise, and the dev-only settings override wins over both. With a
  // seat selected it is then measured from that seat's timing pick.
  //
  // board.picks.length is not a reliable pick count once ingest-time
  // redaction is live: opted-out seats' picks are never stored, so the
  // array undercounts by the number of redacted picks while pick_n keeps
  // its structural gaps. latestPickN (MAX(pick_n), robust to gaps) is the
  // correct source; board.picks.length is only a fallback for the moment
  // board is populated before liveDraftStatus (both are set together from
  // the same /live response, so in practice they never diverge).
  const timingPickOverride = useCardStore((s) => s.timingPickOverride);
  const isDrafting = board?.phase === "drafting" && Array.isArray(board.picks);
  const currentPick =
    timingPickOverride ??
    (isDrafting ? (liveDraftStatus?.latestPickN ?? board!.picks.length) + 1 : 1);

  // The window comes from the active draft's own settings: pods differ in
  // seat count and length. A draft that has not been configured yet (a sheet
  // draft before its first sync, or one just reset) stores 0 seats and no
  // picks per player; it falls back to the default draft like no draft at
  // all, and its ranges clip to the longest draft the timing table measured.
  const draftSettings =
    board && board.numSeats > 0 && board.picksPerPlayer > 0
      ? {
          numSeats: board.numSeats,
          picksPerPlayer: board.picksPerPlayer,
          doublePickAfterRound: board.doublePickAfterRound,
        }
      : null;
  const totalPicks = draftSettings
    ? getTotalPicks(draftSettings.numSeats, draftSettings.picksPerPlayer)
    : (timingModel?.maxTotalPicks ?? DEFAULT_TOTAL_PICKS);
  const seatWindow = useMemo(
    () => timingWindow({ currentPick, seat: selectedSeat, draft: draftSettings }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draftSettings is rebuilt each render from board; its fields are the real inputs
    [currentPick, selectedSeat, board?.numSeats, board?.picksPerPlayer, board?.doublePickAfterRound]
  );
  // Off localhost the gone column does not exist, so its header inputs stay
  // constant and selecting a seat never rebuilds the column definitions.
  const timingPick = isLocal ? (seatWindow?.timingPick ?? null) : null;
  const goneHeaderExplanation = isLocal
    ? goneExplanation(timingPick, selectedSeat !== null && draftSettings !== null)
    : "";
  const timingContext: TimingContext | null = useMemo(() => {
    if (timingModel === null) return null;
    return {
      pick: seatWindow?.timingPick ?? currentPick,
      picksUntilNextTurn: seatWindow?.picksUntilNextTurn ?? null,
      totalPicks,
      overdueHazard: timingModel.overdueHazard,
    };
  }, [timingModel, seatWindow, currentPick, totalPicks]);

  // Only whether a copy has been taken matters here, and the store rebuilds
  // takenCardCounts on every search or filter change. Keying on the taken
  // names keeps the gone column from rebuilding unless a card is actually
  // taken, and off localhost, where the column does not exist, never.
  const takenNamesKey = useMemo(
    () =>
      isLocal && takenCardCounts
        ? [...takenCardCounts]
            .filter(([, count]) => count > 0)
            .map(([name]) => name)
            .sort()
            .join("\n")
        : "",
    [isLocal, takenCardCounts]
  );
  const takenCardNamesForTiming = useMemo(
    () => new Set(takenNamesKey === "" ? [] : takenNamesKey.split("\n")),
    [takenNamesKey]
  );

  const [sorting, setSorting] = useState<SortingState>([{ id: "pickScore", desc: false }]);

  // Track responsive breakpoint based on actual container width (handles browser zoom)
  const [breakpoint, setBreakpoint] = useState<"mobile" | "tablet" | "desktop" | "wide">("wide");
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      const width = entries[0].contentRect.width;
      if (width >= 1200) setBreakpoint("wide");
      else if (width >= 940) setBreakpoint("desktop");
      else if (width >= 580) setBreakpoint("tablet");
      else setBreakpoint("mobile");
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Mobile: Card + P# only | Tablet: + Cost, Colors | Desktop/Wide: + Type
  const isDesktopOrWider = breakpoint === "desktop" || breakpoint === "wide";
  const columnVisibility: VisibilityState = useMemo(() => {
    const showSm = breakpoint !== "mobile";
    return {
      manaCost: showSm,
      type: isDesktopOrWider,
      colors: showSm,
      usualRange: isDesktopOrWider,
      gone: isDesktopOrWider,
    };
  }, [breakpoint, isDesktopOrWider]);

  // Compute card names for status subscription — derived from the full cards list
  // (not filteredData) so virtualized rows always have a status even before filtering.
  const allCardNames = useMemo(() => cards.map((c) => c.cardName), [cards]);

  // Single subscription for all card statuses — subscribes to queue/float/taken inputs
  // so status icons update reactively without depending on parent re-renders.
  const cardStatusMap = useCardStatuses(allCardNames);

  // Keep a ref updated every render so column cell renderers always read the current
  // status map without the columns memo needing to declare it as a dependency.
  // Assigning during render (not via useEffect) ensures the latest value is available
  // on the same render cycle that caused the status change.
  const cardStatusMapRef = useRef(cardStatusMap);
  cardStatusMapRef.current = cardStatusMap;

  const takenCardCountsRef = useRef(takenCardCounts);
  useEffect(() => {
    takenCardCountsRef.current = takenCardCounts;
  }, [takenCardCounts]);

  const handleSortingChange = useCallback(
    (updater: SortingState | ((prev: SortingState) => SortingState)) => {
      setSorting((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (next.length > 0) {
          track("sort_column", {
            column: next[0].id,
            direction: next[0].desc ? "desc" : "asc",
          });
        }
        return next;
      });
    },
    []
  );

  // Identity changes with every input of the gone column, so it doubles as the
  // dependency that rebuilds the columns and busts the row value caches.
  const goneFor = useCallback(
    (card: EnrichedCardStats) =>
      goneCell(card, takenCardNamesForTiming.has(card.cardName), timingContext),
    [takenCardNamesForTiming, timingContext]
  );

  const columns = useMemo(
    () => [
      columnHelper.accessor((row) => row.cardName, {
        id: "card",
        header: "Card",
        size: 260,
        cell: ({ row }) => {
          const cs = cardStatusMapRef.current?.get(row.original.cardName);
          return (
            <CardNameCell
              card={row.original}
              cubeCopies={currentCubeCopies[row.original.cardName]}
              remainingCopies={
                takenCardCountsRef.current
                  ? (currentCubeCopies[row.original.cardName] ?? 1) -
                    (takenCardCountsRef.current.get(row.original.cardName) ?? 0)
                  : undefined
              }
              cardStatus={cs?.status === "taken" ? "none" : (cs?.status ?? "none")}
              queuePosition={cs?.queuePosition}
            />
          );
        },
      }),
      columnHelper.accessor((row) => row.scryfall?.manaValue ?? 0, {
        id: "manaCost",
        header: "Cost",
        // Wide enough that a two-face cost like {2}{R} // {1}{R} stays on one line.
        size: 112,
        cell: ({ row }) => <ManaSymbols cost={displayManaCost(row.original.scryfall)} />,
      }),
      columnHelper.accessor((row) => row.scryfall?.typeLine || "", {
        id: "type",
        header: "Type",
        size: 160,
        cell: ({ getValue }) => (
          <span className="text-sm text-zinc-600 dark:text-zinc-400">{getValue() || "-"}</span>
        ),
        enableSorting: false,
      }),
      columnHelper.accessor((row) => row.scryfall?.colorIdentity || row.colors, {
        id: "colors",
        header: "Colors",
        size: 70,
        cell: ({ getValue }) => <ColorPills colors={getValue() || []} />,
      }),
      columnHelper.accessor(
        (row) =>
          row.weightedGeomean != null && isFinite(row.weightedGeomean)
            ? row.weightedGeomean
            : undefined,
        {
          id: "pickScore",
          size: 85,
          sortUndefined: "last",
          header: () => (
            <span className="inline-flex items-center">
              P#
              <InfoTooltip text={PICK_EXPLANATION} />
            </span>
          ),
          cell: ({ getValue }) => {
            const value = getValue();
            if (value == null || !isFinite(value)) {
              return (
                <span className="text-sm font-medium text-zinc-400 italic dark:text-zinc-500">
                  New
                </span>
              );
            }
            return (
              <span className="font-mono text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                {value.toFixed(2)}
              </span>
            );
          },
        }
      ),
      ...(isLocal
        ? [
            columnHelper.accessor(
              (row) => (row.pickRange ? clipRange(row.pickRange, totalPicks).low : undefined),
              {
                id: "usualRange",
                size: 110,
                sortUndefined: "last",
                header: () => (
                  <span className="inline-flex items-center">
                    Usual range
                    <InfoTooltip align="right" text={USUAL_RANGE_EXPLANATION} />
                  </span>
                ),
                cell: ({ row }) => (
                  <span className="font-mono text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                    {formatUsualRange(
                      row.original.pickRange ? clipRange(row.original.pickRange, totalPicks) : null
                    )}
                  </span>
                ),
              }
            ),
            columnHelper.accessor((row) => goneFor(row).value ?? undefined, {
              id: "gone",
              size: 140,
              sortUndefined: "last",
              header: () => (
                <span className="inline-flex items-center">
                  {timingPick === null ? "Gone by next pick" : `Gone by next pick (${timingPick})`}
                  <InfoTooltip align="right" text={goneHeaderExplanation} />
                </span>
              ),
              cell: ({ row }) => (
                <span className="font-mono text-sm font-semibold text-zinc-800 dark:text-zinc-200">
                  {goneFor(row.original).label}
                </span>
              ),
            }),
          ]
        : []),
    ],
    [currentCubeCopies, isLocal, timingPick, goneHeaderExplanation, totalPicks, goneFor]
  );

  const filteredData = useMemo(() => {
    return filterCardsByColor(cards, colorFilter, colorFilterMode);
  }, [cards, colorFilter, colorFilterMode]);

  // TanStack caches each row's accessor values keyed ONLY by data identity
  // (getCoreRowModel memoizes on options.data; row.getValue caches per
  // column id). The timing accessors close over store state, so their
  // cached values go stale when that state changes without a data refetch —
  // e.g. the timing model arriving after cards, or the pick override
  // changing. Cloning the array whenever any accessor input changes forces
  // the row model (and its value caches) to rebuild.
  const tableData = useMemo(
    () => [...filteredData],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the "unnecessary" deps ARE the point: they bust TanStack's per-row value caches when accessor inputs change
    [filteredData, goneFor, totalPicks]
  );

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table API is incompatible with React Compiler memoization
  const table = useReactTable({
    data: tableData,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: handleSortingChange,
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
  });

  // Virtualization: scroll container fills remaining viewport height
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [scrollHeight, setScrollHeight] = useState<number>(600);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateHeight = () => {
      const rect = el.getBoundingClientRect();
      // Fill viewport minus bottom space for footer and page margin. The
      // shell is `overflow: hidden` (globals.css), so any height beyond
      // what's actually available is unreachable rather than merely
      // off-screen — never let the container exceed it, even in portrait
      // on a short phone where rect.top plus the old 400px floor could
      // overshoot window.innerHeight.
      const available = window.innerHeight - rect.top - 56;
      setScrollHeight(Math.max(0, available));
    };

    updateHeight();
    window.addEventListener("resize", updateHeight);
    return () => window.removeEventListener("resize", updateHeight);
  }, []);

  const rows = table.getRowModel().rows;
  const ROW_HEIGHT_ESTIMATE = 48;

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => ROW_HEIGHT_ESTIMATE,
    overscan: 10,
    // React 19 concurrent rendering can deliver scroll events mid-render, where
    // the virtualizer's flushSync trips "flushSync was called from inside a
    // lifecycle method" (TanStack/virtual#1094). Batched updates are fine here:
    // fixed-height rows with overscan never visibly lag a scroll frame.
    useFlushSync: false,
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0].start : 0;
  const paddingBottom =
    virtualRows.length > 0 ? totalSize - virtualRows[virtualRows.length - 1].end : 0;

  return (
    <div ref={containerRef}>
      <div className="relative">
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-700">
          <div ref={scrollContainerRef} style={{ height: scrollHeight, overflowY: "auto" }}>
            <table
              className={`w-full text-left ${isDesktopOrWider ? "table-fixed" : "table-auto"}`}
            >
              {isDesktopOrWider && (
                <colgroup>
                  {table.getVisibleLeafColumns().map((col) => (
                    <col key={col.id} style={{ width: col.getSize() }} />
                  ))}
                </colgroup>
              )}
              <thead
                className="bg-zinc-50 dark:bg-zinc-800"
                style={{ position: "sticky", top: 0, zIndex: 20 }}
              >
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className={`px-2 py-2 text-sm font-semibold text-zinc-700 sm:px-4 sm:py-3 dark:text-zinc-300 ${
                          header.column.getCanSort()
                            ? "cursor-pointer select-none hover:bg-zinc-100 dark:hover:bg-zinc-700"
                            : ""
                        }`}
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        <div className="flex items-center gap-1">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {header.column.getCanSort() && (
                            <span className="text-zinc-400">
                              {{
                                asc: " ▲",
                                desc: " ▼",
                              }[header.column.getIsSorted() as string] ?? " ⬍"}
                            </span>
                          )}
                        </div>
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-700">
                {rows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={table.getVisibleLeafColumns().length}
                      className="px-4 py-8 text-center text-zinc-500 dark:text-zinc-400"
                    >
                      No cards found
                    </td>
                  </tr>
                ) : (
                  <>
                    {paddingTop > 0 && (
                      <tr>
                        <td style={{ height: paddingTop, padding: 0, border: "none" }} />
                      </tr>
                    )}
                    {virtualRows.map((virtualRow) => {
                      const row = rows[virtualRow.index];
                      return (
                        <tr
                          key={row.id}
                          data-index={virtualRow.index}
                          ref={rowVirtualizer.measureElement}
                          className="bg-white transition-colors hover:bg-zinc-50 dark:bg-zinc-900 dark:hover:bg-zinc-800"
                          style={{
                            cursor: onCardClick ? "pointer" : undefined,
                            opacity:
                              takenCardNames?.has(row.original.cardName) &&
                              !seatCardNames?.has(row.original.cardName)
                                ? 0.35
                                : 1,
                          }}
                          onClick={() => onCardClick?.(row.original.cardName)}
                        >
                          {row.getVisibleCells().map((cell) => (
                            <td key={cell.id} className="px-2 py-2 sm:px-4 sm:py-3">
                              {flexRender(cell.column.columnDef.cell, cell.getContext())}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                    {paddingBottom > 0 && (
                      <tr>
                        <td style={{ height: paddingBottom, padding: 0, border: "none" }} />
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
