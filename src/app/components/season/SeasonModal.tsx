"use client";

import { useEffect } from "react";
import { useSeason } from "@/app/hooks/useSeason";
import { SeasonPodSection } from "./SeasonPodSection";

interface SeasonModalProps {
  /** A draft date (YYYY-MM-DD) or "latest". */
  date: string;
  /** True while another modal is open on top, which Escape should close instead. */
  escapeDisabled: boolean;
  onDateChange: (date: string) => void;
  onSeatClick: (draftId: string, seat: number) => void;
  onClose: () => void;
}

/** Every pod in a season, side by side. */
export function SeasonModal({
  date,
  escapeDisabled,
  onDateChange,
  onSeatClick,
  onClose,
}: SeasonModalProps) {
  const { season, error, dates } = useSeason(date);

  useEffect(() => {
    if (escapeDisabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [escapeDisabled, onClose]);

  const shownDate = season?.date ?? date;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label="Season standings"
        className="mx-3 flex max-h-[95dvh] w-full max-w-[95vw] flex-col overflow-hidden rounded-xl border border-zinc-700/40 bg-zinc-950 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800/60 bg-zinc-900/80 px-5 py-3">
          <div className="flex items-center gap-3">
            <label
              htmlFor="season-date"
              className="text-sm font-semibold tracking-tight text-zinc-200"
            >
              Season
            </label>
            {dates.length > 0 && (
              <select
                id="season-date"
                value={shownDate}
                onChange={(event) => onDateChange(event.target.value)}
                className="rounded-md border border-zinc-600 bg-zinc-800 px-2 py-1 text-sm text-zinc-100 focus:ring-2 focus:ring-blue-500 focus:outline-none"
              >
                {!dates.includes(shownDate) && <option value={shownDate}>{shownDate}</option>}
                {dates.map((seasonDate) => (
                  <option key={seasonDate} value={seasonDate}>
                    {seasonDate}
                  </option>
                ))}
              </select>
            )}
            {season && error === "failed" && (
              <span
                className="text-[11px] text-amber-400/70"
                title="Results may be out of date: the last refresh failed"
              >
                ⚠ stale
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-white"
            aria-label="Close season standings"
          >
            ✕
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4">
          {season ? (
            <div className="grid gap-x-8 gap-y-6 xl:grid-cols-2">
              {season.pods.map((pod) => (
                <SeasonPodSection
                  key={pod.draftId}
                  pod={pod}
                  onSeatClick={(seat) => onSeatClick(pod.draftId, seat)}
                />
              ))}
            </div>
          ) : error === "not-found" ? (
            <div className="py-10 text-center text-[13px] text-zinc-500">
              <p>{date === "latest" ? "No seasons yet." : `No season on ${date}.`}</p>
              {date !== "latest" && (
                <button
                  type="button"
                  onClick={() => onDateChange("latest")}
                  className="mt-2 cursor-pointer text-blue-400 hover:underline"
                >
                  Go to the latest season
                </button>
              )}
            </div>
          ) : (
            <div className="py-10 text-center text-[13px] text-zinc-500">
              {error === "failed"
                ? "Couldn't load the season. Trying again in a minute."
                : "Loading season..."}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
