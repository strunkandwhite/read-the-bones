import { useEffect, useState } from "react";
import type { SeasonResult } from "@/core/db/queries/seasons";

// Matches the route's CDN lifetime: polling faster would only re-read the cache.
const REFRESH_INTERVAL_MS = 60_000;

type SeasonError = "not-found" | "failed";

interface SeasonState {
  /** The date this state was loaded for, which can be "latest". */
  requestedDate: string | null;
  season: SeasonResult | null;
  error: SeasonError | null;
  dates: string[];
}

interface UseSeasonReturn {
  season: SeasonResult | null;
  /** "failed" can accompany a season, which is then the last one loaded. */
  error: SeasonError | null;
  /** Every season's date, newest first. Kept while switching seasons. */
  dates: string[];
}

/** Load a season and keep it current while mounted. */
export function useSeason(date: string): UseSeasonReturn {
  const [state, setState] = useState<SeasonState>({
    requestedDate: null,
    season: null,
    error: null,
    dates: [],
  });

  useEffect(() => {
    let latestRequest = 0;
    let isCurrent = true;

    async function load() {
      const request = ++latestRequest;
      const isSuperseded = () => !isCurrent || request !== latestRequest;

      const fail = (error: SeasonError) => {
        if (isSuperseded()) return;
        setState((prev) => ({
          requestedDate: date,
          season: prev.requestedDate === date && error === "failed" ? prev.season : null,
          error,
          dates: prev.dates,
        }));
      };

      try {
        const res = await fetch(`/api/seasons/${encodeURIComponent(date)}`);
        if (!res.ok) return fail(res.status === 404 ? "not-found" : "failed");
        const season = (await res.json()) as SeasonResult;
        if (isSuperseded()) return;
        setState({ requestedDate: date, season, error: null, dates: season.dates });
      } catch {
        fail("failed");
      }
    }

    const refreshIfVisible = () => {
      if (document.visibilityState !== "hidden") void load();
    };

    void load();
    const interval = setInterval(refreshIfVisible, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      isCurrent = false;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refreshIfVisible);
    };
  }, [date]);

  const isForThisDate = state.requestedDate === date;
  return {
    season: isForThisDate ? state.season : null,
    error: isForThisDate ? state.error : null,
    dates: state.dates,
  };
}
