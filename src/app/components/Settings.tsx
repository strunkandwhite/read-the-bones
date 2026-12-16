"use client";

import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { track } from "@vercel/analytics/react";
import { DraftSelector, groupDraftsByDate } from "./DraftSelector";
import { PoolSelector } from "./PoolSelector";
import { HowItWorks } from "./HowItWorks";
import { useDraftStore } from "../stores/draftStore";
import { useCardStore } from "../stores/cardStore";
import { useLiveStore } from "../stores/liveStore";
import { useIsAuthed } from "../stores/selectors";
import { isLocalClient } from "@/core/isLocal";

interface SettingsProps {
  /** Season the link opens: the active draft's date, or "latest". */
  linkedSeason: string;
  onOpenSeason: () => void;
}

export function Settings({ linkedSeason, onOpenSeason }: SettingsProps) {
  // Draft store
  const activeDraft = useDraftStore((s) => s.activeDraft);
  const selectedDrafts = useDraftStore((s) => s.selectedDrafts);
  const selectedSeat = useDraftStore((s) => s.selectedSeat);
  const hideTaken = useDraftStore((s) => s.hideTaken);
  const syncStatus = useDraftStore((s) => s.syncStatus);
  const board = useDraftStore((s) => s.board);
  const setActiveDraft = useDraftStore((s) => s.setActiveDraft);
  const setSelectedDrafts = useDraftStore((s) => s.setSelectedDrafts);
  const setSelectedSeat = useDraftStore((s) => s.setSelectedSeat);
  const setHideTaken = useDraftStore((s) => s.setHideTaken);
  const setPoolAsOfDraft = useDraftStore((s) => s.setPoolAsOfDraft);
  const getEffectivePoolAsOfDraft = useDraftStore((s) => s.getEffectivePoolAsOfDraft);
  // Card store
  const drafts = useCardStore((s) => s.drafts);
  const isLoading = useCardStore((s) => s.isLoading);
  const timingPickOverride = useCardStore((s) => s.timingPickOverride);
  const setTimingPickOverride = useCardStore((s) => s.setTimingPickOverride);

  // The pick-timing section only exists on localhost (settings modal renders
  // post-interaction, so this never runs during SSR prerender).
  const isLocal = useMemo(() => isLocalClient(), []);

  // Live store
  const mySeat = useLiveStore((s) => s.mySeat);

  const activeDrafts = syncStatus.activeDrafts;
  const isAuthed = useIsAuthed();
  const seatNames = board?.seatNames;

  // effectivePoolAsOfDraft: canonical computation from the store selector.
  // When an active draft is selected it takes precedence; otherwise falls back
  // to the user-chosen poolAsOfDraft.
  const effectivePoolAsOfDraft = getEffectivePoolAsOfDraft();
  const poolLockedByActiveDraft = activeDraft !== null;

  const activeDraftNumSeats = useMemo(() => {
    if (!activeDraft) return 0;
    const draft = drafts.find((d) => d.id === activeDraft);
    return draft?.numDrafters ?? 10;
  }, [activeDraft, drafts]);

  const activeDraftIds = useMemo(() => new Set(activeDrafts.map((d) => d.id)), [activeDrafts]);
  const completedDrafts = useMemo(
    () => drafts.filter((d) => !activeDraftIds.has(d.id)),
    [drafts, activeDraftIds]
  );

  // Group drafts by date within Active/Completed sections for the draft view selector
  const activeDraftGroups = useMemo(() => {
    const fullActive = [...drafts.filter((d) => activeDraftIds.has(d.id))].sort((a, b) =>
      b.date.localeCompare(a.date)
    );
    return groupDraftsByDate(fullActive);
  }, [drafts, activeDraftIds]);

  const completedDraftGroups = useMemo(() => {
    const sorted = [...completedDrafts].sort((a, b) => b.date.localeCompare(a.date));
    return groupDraftsByDate(sorted);
  }, [completedDrafts]);

  const [isOpen, setIsOpen] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);

  const handleSeasonLinkClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    // Leave opening a new tab or window to the browser.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setIsOpen(false);
    onOpenSeason();
  };

  // Callbacks that compose store actions with side effects
  const handleActiveDraftChange = useCallback(
    (draftId: string | null) => {
      setActiveDraft(draftId);
      if (draftId) {
        track("active_draft_set", { draft: draftId });
      }
    },
    [setActiveDraft]
  );

  const handleSeatChange = useCallback(
    (seat: number | null) => {
      setSelectedSeat(seat);
      if (seat !== null && activeDraft) {
        track("seat_selected", { draft: activeDraft, seat });
      }
    },
    [setSelectedSeat, activeDraft]
  );

  const handlePoolAsOfChange = useCallback(
    (draftId: string | null) => {
      setPoolAsOfDraft(draftId);
      if (draftId) {
        track("pool_as_of_changed", { draft: draftId });
      }
    },
    [setPoolAsOfDraft]
  );

  const onDraftsChange = useCallback(
    (newSelection: Set<string>) => {
      setSelectedDrafts(newSelection);
    },
    [setSelectedDrafts]
  );

  // Close modal when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (modalRef.current && !modalRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  // Close on escape key
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener("keydown", handleEscape);
    }
    return () => document.removeEventListener("keydown", handleEscape);
  }, [isOpen]);

  return (
    <>
      {/* Gear icon button */}
      <button
        onClick={() => {
          setIsOpen(true);
          track("settings_open");
        }}
        className="cursor-pointer rounded-lg p-2 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        title="Settings"
        aria-label="Settings"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.5}
          stroke="currentColor"
          className="h-6 w-6"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"
          />
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
          />
        </svg>
      </button>

      {/* Modal overlay */}
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 py-8">
          <div
            ref={modalRef}
            className="mx-4 flex max-h-[80dvh] w-full max-w-md flex-col rounded-lg border border-zinc-200 bg-white shadow-xl dark:border-zinc-700 dark:bg-zinc-800"
          >
            {/* Fixed header */}
            <div className="flex flex-shrink-0 items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-700">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Settings</h2>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-zinc-500 transition-colors hover:bg-zinc-200 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-white"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Scrollable content */}
            <div className="flex-1 overflow-y-auto px-6 py-4">
              {isAuthed && mySeat != null && (
                <div className="mb-4 flex items-center gap-2 rounded-lg border border-emerald-800/40 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-400">
                  <svg
                    className="h-3.5 w-3.5 shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                    />
                  </svg>
                  Logged in to {drafts.find((d) => d.id === activeDraft)?.name ?? activeDraft} as{" "}
                  {seatNames?.[String(mySeat)] || `Seat ${mySeat}`}
                </div>
              )}

              <HowItWorks />

              {/* Draft view section */}
              <div className="mb-6">
                <h3 className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Draft view
                </h3>
                <div className="flex gap-3">
                  <div className="relative flex-1">
                    <select
                      value={activeDraft ?? ""}
                      onChange={(e) => handleActiveDraftChange(e.target.value || null)}
                      className="block w-full appearance-none rounded-lg border border-zinc-300 bg-white py-1.5 pr-9 pl-3 text-sm text-zinc-900 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                    >
                      <option value="">None</option>
                      {activeDraftGroups.length > 0 ? (
                        <>
                          {activeDraftGroups.map((group) => (
                            <optgroup key={`active-${group.date}`} label={`Active — ${group.date}`}>
                              {group.drafts.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                          {completedDraftGroups.map((group) => (
                            <optgroup key={`completed-${group.date}`} label={group.date}>
                              {group.drafts.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </>
                      ) : (
                        groupDraftsByDate(
                          [...drafts].sort((a, b) => b.date.localeCompare(a.date))
                        ).map((group) => (
                          <optgroup key={group.date} label={group.date}>
                            {group.drafts.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </optgroup>
                        ))
                      )}
                    </select>
                    <svg
                      className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-zinc-400"
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </div>

                  {activeDraft && (
                    <div className="relative flex-1">
                      <select
                        value={selectedSeat ?? ""}
                        onChange={(e) =>
                          handleSeatChange(e.target.value ? Number(e.target.value) : null)
                        }
                        className="block w-full appearance-none rounded-lg border border-zinc-300 bg-white py-1.5 pr-9 pl-3 text-sm text-zinc-900 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                      >
                        <option value="">No seat</option>
                        {Array.from({ length: activeDraftNumSeats }, (_, i) => i + 1).map((n) => (
                          <option key={n} value={n}>
                            {seatNames?.[String(n)] || `Seat ${n}`}
                          </option>
                        ))}
                      </select>
                      <svg
                        className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-zinc-400"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <path
                          fillRule="evenodd"
                          d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
                          clipRule="evenodd"
                        />
                      </svg>
                    </div>
                  )}
                </div>

                {activeDraft && (
                  <label className="mt-2 flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
                    <input
                      type="checkbox"
                      checked={hideTaken}
                      onChange={(e) => {
                        setHideTaken(e.target.checked);
                        track("hide_taken_toggled", { enabled: e.target.checked });
                      }}
                      className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                    />
                    Hide taken cards (including yours)
                  </label>
                )}
              </div>

              {/* Pool as-of section */}
              <div className="mb-6 border-t border-zinc-200 pt-6 dark:border-zinc-700">
                <h3 className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Show pool as of...
                  {poolLockedByActiveDraft && (
                    <span
                      className="ml-1 text-xs font-normal text-zinc-500 dark:text-zinc-400"
                      title="Pool is locked to the active draft"
                    >
                      (locked to active draft)
                    </span>
                  )}
                </h3>
                <PoolSelector
                  drafts={drafts}
                  selectedDraftId={effectivePoolAsOfDraft}
                  onChange={handlePoolAsOfChange}
                  disabled={isLoading || poolLockedByActiveDraft}
                />
              </div>

              {/* Season section */}
              <div className="mb-6 border-t border-zinc-200 pt-6 dark:border-zinc-700">
                <h3 className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Season standings
                </h3>
                <a
                  href={`?season=${linkedSeason}`}
                  onClick={handleSeasonLinkClick}
                  className="text-sm text-blue-600 hover:underline dark:text-blue-400"
                >
                  See every pod from{" "}
                  {linkedSeason === "latest" ? "the latest season" : linkedSeason}
                </a>
              </div>

              {/* Drafts section */}
              <div className="mb-6 border-t border-zinc-200 pt-6 dark:border-zinc-700">
                <h3 className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                  Collect pick data from...
                  {isLoading && <span className="ml-2 text-xs text-zinc-500">(Loading...)</span>}
                </h3>
                <DraftSelector
                  drafts={drafts}
                  selectedDrafts={selectedDrafts}
                  onChange={onDraftsChange}
                  disabled={isLoading}
                />
              </div>

              {/* Pick timing (dev-only) */}
              {isLocal && (
                <div className="mb-6 border-t border-zinc-200 pt-6 dark:border-zinc-700">
                  <h3 className="mb-2 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    Pick timing (localhost)
                  </h3>
                  <label className="flex items-center gap-3 text-sm text-zinc-600 dark:text-zinc-400">
                    Set pick to
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={timingPickOverride ?? ""}
                      placeholder="auto"
                      onChange={(e) =>
                        setTimingPickOverride(e.target.value === "" ? null : Number(e.target.value))
                      }
                      className="w-24 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-900 focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                    />
                    {timingPickOverride !== null && (
                      <button
                        type="button"
                        onClick={() => setTimingPickOverride(null)}
                        className="cursor-pointer text-xs text-zinc-500 underline hover:text-zinc-700 dark:hover:text-zinc-300"
                      >
                        clear
                      </button>
                    )}
                  </label>
                  <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                    Evaluates the Gone by next pick column at this pick instead of the live
                    draft&apos;s current pick. Empty = automatic.
                  </p>
                </div>
              )}

              {/* Clear local state */}
              <div className="border-t border-zinc-200 pt-6 dark:border-zinc-700">
                <button
                  onClick={() => {
                    localStorage.clear();
                    track("clear_local_state");
                    window.location.reload();
                  }}
                  className="w-full cursor-pointer rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 dark:border-red-800 dark:bg-red-950/50 dark:text-red-400 dark:hover:bg-red-950"
                >
                  Clear local state
                </button>
                <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  Resets draft selection, seat tokens, and deck builder data.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
