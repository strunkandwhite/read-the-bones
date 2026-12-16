import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StandingsRow {
  seat: number;
  matchWins: number;
  matchLosses: number;
  gameWins: number;
  gameLosses: number;
  omwPct: number | null;
  ogwPct: number | null;
}

export interface MatchRecord {
  seat1: number;
  seat2: number;
  seat1Wins: number;
  seat2Wins: number;
}

/**
 * An optimistic match change awaiting server confirmation. `fetchStandings`
 * replaces `standingsMatches` wholesale, and a response can predate the change
 * (stale CDN body, out-of-order concurrent fetch) — so the change is re-applied
 * to every response until one already reflects it.
 */
export type PendingMatchMutation =
  { kind: "report"; record: MatchRecord } | { kind: "delete"; seat1: number; seat2: number };

export interface LiveDraftStatus {
  // Fields unique to liveDraftStatus (not present in BoardData)
  latestPickN: number;
  nextSeat: number | null;
  recentPicks: { pickN: number; seat: number; cardName: string }[];
  matchCount: number;
  totalMatches: number;
}

export interface BoardData {
  picks: {
    pickN: number;
    seat: number;
    cardName: string;
    oracleId: string;
    colorIdentity: string[];
    manaCost: string;
  }[];
  numSeats: number;
  picksPerPlayer: number;
  /**
   * Last single-pick round ("Double Picks After:" from the sheet). Null for
   * live drafts, which derive the double-pick region heuristically.
   */
  doublePickAfterRound: number | null;
  phase: string;
  seatNames: Record<string, string>;
  bannedCards: string[];
  /** True when this draft syncs from a Google Sheet (no seat tokens exist). */
  isSheetDraft: boolean;
  /**
   * 1-indexed seats opted out of data collection, sorted ascending. Always
   * present (empty array when nothing is redacted) — components should not
   * have to distinguish absent from empty.
   */
  redactedSeats: number[];
}

export type ActiveDraftInfo = { id: string; numSeats: number };

interface SyncStatusData {
  lastSyncedAt: string;
  syncInProgress: boolean;
  activeDrafts: ActiveDraftInfo[];
  // Server's current ingestion hash — used by cardStore as the ?v= cache-buster
  // when refetching /api/cards, so the param reflects the data the client WANTS
  // (server's current state) rather than what it already has.
  ingestionHash?: string;
}

// ---------------------------------------------------------------------------
// Store state & actions
// ---------------------------------------------------------------------------

interface DraftState {
  // Selection
  selectedDrafts: Set<string>;
  activeDraft: string | null;
  selectedSeat: number | null;
  hideTaken: boolean;
  completedDraftIds: string[];
  hydrated: boolean;

  // Polling / data
  //
  // Two separate change signals let subscribers react with the right scope:
  //   pickVersion  — a live pick landed (latestPickN advanced). Card data may
  //                  change (taken cards). Draft-stats do NOT change — they cover
  //                  completed drafts only.  Task 21 will stop triggering
  //                  fetchCardData here once card data is derived client-side.
  //   dataVersion  — ingestion/sync data changed (lastSyncedAt advanced). Both
  //                  card data AND draft-stats must be refetched.
  //
  // Seat-name changes do NOT bump either version — board consumers already
  // receive updated names directly from the poll response.
  pickVersion: number;
  dataVersion: number;
  pollCount: number;
  liveDraftStatus: LiveDraftStatus | null;
  board: BoardData | null;
  poolAsOfDraft: string | null;
  syncStatus: SyncStatusData;
  // Minimal staleness signal: true when the last /live poll failed (network or
  // non-ok response). Reset to false on next successful poll. Components may
  // show a subtle indicator when this is true.
  pollFailed: boolean;

  // Standings — fetched from /api/drafts/[id]/standings, keyed on matchCount.
  // fetchStandings() populates these; StandingsSection subscribes instead of
  // fetching directly.
  standings: StandingsRow[];
  standingsMatches: MatchRecord[];
  standingsLoading: boolean;
  // Optimistic overlay for a match report or deletion awaiting confirmation.
  // Standings responses can predate the change (CDN-cached body, out-of-order
  // concurrent fetch); the change is kept applied to standingsMatches until a
  // response actually reflects it. Set by liveStore's reportMatch/deleteMatch;
  // cleared by fetchStandings on confirmation, by those actions on failure, and
  // on draft switch.
  pendingMatch: PendingMatchMutation | null;

  // Standings actions
  fetchStandings: () => Promise<void>;

  // Selection actions
  setSelectedDrafts: (drafts: Set<string>) => void;
  setActiveDraft: (draft: string | null) => void;
  setSelectedSeat: (seat: number | null) => void;
  /**
   * Show a draft and seat without remembering them as the viewer's own choice:
   * a reload returns to whatever setActiveDraft/setSelectedSeat last stored.
   */
  setViewTarget: (draftId: string | null, seat: number | null) => void;
  setHideTaken: (hide: boolean) => void;
  hydrate: (props: { completedDraftIds: string[]; initialDraftId?: string }) => void;

  // Data actions
  setPoolAsOfDraft: (draftId: string | null) => void;
  patchSeatName: (seat: number, name: string) => void;

  // Selector: returns the effective pool-as-of draft.
  // When an active draft is selected it takes precedence; otherwise falls back
  // to the user-chosen poolAsOfDraft. One canonical computation shared by
  // Settings.tsx and cardStore.
  getEffectivePoolAsOfDraft: () => string | null;

  // Polling actions
  startPolling: () => void;
  stopPolling: () => void;
  refreshNow: () => Promise<void>;
}

// ---------------------------------------------------------------------------
// Module-scoped polling state
// ---------------------------------------------------------------------------

export const POLL_INTERVAL_MS = 10_000;

let pollInterval: ReturnType<typeof setInterval> | null = null;
let prevPickN = -1; // -1 = no previous data (first poll)
let prevSyncedAt = "0";
let syncPollCounter = 0;

// Fetch-generation counter: each poll fetch captures the generation at START.
// refreshNow() bumps the generation so any interval response that was in-flight
// before the refreshNow fetch is considered stale and discarded by applyPollResults.
// This prevents a slow interval response from regressing liveDraftStatus/board to
// pre-pick data after a faster refreshNow response has already committed newer state.
let fetchGeneration = 0;
let appliedGeneration = -1;

// Last acknowledged /live state signature, echoed back to the server as ?since=&sig=
// for the change short-circuit. null means "no previous successful response" (first
// poll or draft switch) — ensures the first poll always fetches the full payload.
// When a seat token is present, the server includes a per-seat freshness marker
// (~queueLen:floatCount) in the sig so cross-device queue/float changes also break it.
let lastLiveSig: { pickN: number; sig: string } | null = null;

// Visibility-change listener reference — stored so it can be removed in
// stopPolling and _resetPollingState without leaking duplicate handlers.
let visibilityHandler: (() => void) | null = null;

// Provider callback registered by liveStore to supply the current seat token
// without creating a circular import (draftStore → liveStore → draftStore).
// Initialized to null; liveStore registers it at module load time.
let getSeatToken: (() => string | null) | null = null;

/**
 * Register a callback that returns the currently active seat token.
 * Called once by liveStore at initialization so poll fetches can attach the
 * token as X-Seat-Token, enabling the /live route to include per-seat data.
 */
export function registerSeatTokenProvider(provider: () => string | null): void {
  getSeatToken = provider;
}

// Per-seat data shape included in /live responses for authenticated callers.
export interface LiveMeData {
  seat: number;
  autoPick: boolean | null;
  displayName: string | null;
  queue: unknown[] | null;
  floatedCards: string[] | null;
}

// Callback registered by liveStore to apply per-seat `me` data from poll responses
// without creating a circular import.
let applyMeDataCallback: ((me: LiveMeData) => void) | null = null;

/**
 * Register a callback that applies the per-seat `me` payload from /live.
 * Called once by liveStore at initialization.
 */
export function registerApplyMeData(callback: (me: LiveMeData) => void): void {
  applyMeDataCallback = callback;
}

/** Reset module-scoped polling state (for tests). */
export function _resetPollingState() {
  prevPickN = -1;
  prevSyncedAt = "0";
  syncPollCounter = 0;
  fetchGeneration = 0;
  appliedGeneration = -1;
  lastLiveSig = null;
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
  if (
    visibilityHandler &&
    typeof document !== "undefined" &&
    typeof document.removeEventListener === "function"
  ) {
    document.removeEventListener("visibilitychange", visibilityHandler);
    visibilityHandler = null;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface SeatPairing {
  seat1: number;
  seat2: number;
}

function isSamePairing(a: SeatPairing, b: SeatPairing): boolean {
  return (
    (a.seat1 === b.seat1 && a.seat2 === b.seat2) || (a.seat1 === b.seat2 && a.seat2 === b.seat1)
  );
}

/** True when `matches` contains a record equal to `record` (either seat order). */
function containsMatchRecord(matches: MatchRecord[], record: MatchRecord): boolean {
  return matches.some(
    (m) =>
      isSamePairing(m, record) &&
      (m.seat1 === record.seat1
        ? m.seat1Wins === record.seat1Wins && m.seat2Wins === record.seat2Wins
        : m.seat1Wins === record.seat2Wins && m.seat2Wins === record.seat1Wins)
  );
}

/**
 * True when a fetched matches array already reflects the pending mutation —
 * the reported record is present, or the deleted pairing is absent.
 */
function isPendingMatchApplied(matches: MatchRecord[], pending: PendingMatchMutation): boolean {
  return pending.kind === "report"
    ? containsMatchRecord(matches, pending.record)
    : !matches.some((m) => isSamePairing(m, pending));
}

/**
 * Apply the optimistic pending mutation to a fetched matches array: a reported
 * record replaces an existing record for the same seat pairing (correction) or
 * is appended (new report); a deletion drops the pairing. Returns `matches`
 * unchanged when there is no pending mutation.
 */
export function mergePendingMatch(
  matches: MatchRecord[],
  pending: PendingMatchMutation | null
): MatchRecord[] {
  if (!pending) return matches;
  if (pending.kind === "delete") {
    return matches.filter((m) => !isSamePairing(m, pending));
  }
  const index = matches.findIndex((m) => isSamePairing(m, pending.record));
  if (index === -1) return [...matches, pending.record];
  const merged = matches.slice();
  merged[index] = pending.record;
  return merged;
}

function getStoredSeat(draftId: string | null): number | null {
  if (!draftId) return null;
  const raw = localStorage.getItem("selectedSeats");
  if (!raw) return null;
  try {
    const seatsMap = JSON.parse(raw) as Record<string, number>;
    return draftId in seatsMap ? seatsMap[draftId] : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Fetch helpers
// ---------------------------------------------------------------------------

async function fetchPollData(draftId: string, generation: number) {
  // Only fetch sync-status every 3rd poll cycle (~30s) since it rarely changes
  syncPollCounter++;
  const shouldFetchSync = syncPollCounter % 3 === 0;

  // Build the /live URL with change short-circuit params if we have a prior sig.
  // The server runs two cheap queries and returns {unchanged:true} when nothing moved,
  // avoiding the heavy board queries on the common idle-poll path.
  let liveUrl = `/api/drafts/${draftId}/live`;
  if (lastLiveSig !== null) {
    liveUrl += `?since=${lastLiveSig.pickN}&sig=${encodeURIComponent(lastLiveSig.sig)}`;
  }

  // Attach seat token when available so /live can return per-seat data (queue,
  // floatedCards, autoPick, displayName), eliminating separate poll requests.
  const seatToken = getSeatToken?.() ?? null;
  const liveHeaders: Record<string, string> = {};
  if (seatToken) liveHeaders["X-Seat-Token"] = seatToken;

  const fetches: [Promise<Response>, Promise<Response> | null] = [
    fetch(liveUrl, seatToken ? { headers: liveHeaders } : undefined),
    shouldFetchSync ? fetch("/api/sync-status") : null,
  ];

  const liveRes = await fetches[0];
  const syncRes = fetches[1] ? await fetches[1] : null;

  let liveData = null;
  let syncData: SyncStatusData | null = null;

  const liveFailed = !liveRes.ok;
  if (liveRes.ok) {
    const json = (await liveRes.json()) as Record<string, unknown>;
    // Server returns {unchanged:true} when nothing changed — treat as a no-op.
    // Do NOT update lastLiveSig (it's already current), and return null liveData
    // so applyPollResults skips the board/status update and generation counters
    // are not bumped wrongly. pollFailed is also not set (response was 200 ok).
    if (!json.unchanged) {
      liveData = json;
    }
  }
  if (syncRes?.ok) {
    syncData = await syncRes.json();
  }

  return { liveData, syncData, generation, liveFailed };
}

function applyPollResults(
  liveData: Record<string, unknown> | null,
  syncData: SyncStatusData | null,
  generation: number
) {
  // Discard responses from a generation older than the last applied generation.
  // This prevents a slow interval response that started before a refreshNow() call
  // from overwriting the newer state that refreshNow already committed.
  if (generation < appliedGeneration) return;
  appliedGeneration = generation;

  const state = useDraftStore.getState();
  let versionBump = false;

  if (liveData) {
    const status: LiveDraftStatus = {
      latestPickN: liveData.latestPickN as number,
      nextSeat: liveData.nextSeat as number | null,
      recentPicks: liveData.recentPicks as LiveDraftStatus["recentPicks"],
      matchCount: liveData.matchCount as number,
      totalMatches: liveData.totalMatches as number,
    };

    const board: BoardData = {
      picks: liveData.picks as BoardData["picks"],
      numSeats: liveData.numSeats as number,
      picksPerPlayer: liveData.picksPerPlayer as number,
      doublePickAfterRound: (liveData.doublePickAfterRound as number | null) ?? null,
      phase: liveData.phase as string,
      seatNames: liveData.seatNames as Record<string, string>,
      bannedCards: liveData.bannedCards as string[],
      isSheetDraft: liveData.isSheetDraft === true,
      // Defensive fallback: an old cached response predating this field
      // should not leave downstream consumers with `undefined` where the
      // type promises an array.
      redactedSeats: (liveData.redactedSeats as number[] | undefined) ?? [],
    };

    // Detect pick changes. prevPickN === -1 means "first poll, no previous data" —
    // skip the version bump to avoid double-fetching card data (SSR hydration already
    // provided initial data). Subsequent changes (including 0→1) correctly bump.
    // prevPickN must never regress: only advance it when the incoming value is higher
    // (or equal on first poll), ensuring stale responses that slipped through the
    // generation guard (same-generation concurrent fetches) can't roll back state.
    const incomingPickN = status.latestPickN as number;
    let pickBump = false;
    if (incomingPickN !== prevPickN) {
      if (prevPickN !== -1 && incomingPickN > prevPickN) pickBump = true;
      if (incomingPickN > prevPickN || prevPickN === -1) prevPickN = incomingPickN;
    }

    // Seat-name changes are intentionally NOT bumped into any version signal.
    // Board consumers receive updated seat names directly from the poll response
    // — no card or stats refetch is needed for a rename.

    // Capture the server's state sig so the next poll can send it back for the
    // change short-circuit. The sig is opaque to the client — we store it and
    // echo it without recomputing.
    const liveSig = liveData.liveSig as string | undefined;
    if (liveSig !== undefined) {
      lastLiveSig = { pickN: incomingPickN, sig: liveSig };
    }

    // Compare-before-set: keep previous object references when content is identical
    // so subscribers that use reference equality (e.g. selectors, React memoization)
    // don't re-render on idle polls where nothing actually changed.
    const prev = useDraftStore.getState();
    const nextStatus: LiveDraftStatus =
      prev.liveDraftStatus !== null &&
      status.latestPickN === prev.liveDraftStatus.latestPickN &&
      status.nextSeat === prev.liveDraftStatus.nextSeat &&
      status.matchCount === prev.liveDraftStatus.matchCount &&
      status.totalMatches === prev.liveDraftStatus.totalMatches &&
      JSON.stringify(status.recentPicks) === JSON.stringify(prev.liveDraftStatus.recentPicks)
        ? prev.liveDraftStatus
        : status;

    const nextBoard: BoardData =
      prev.board !== null &&
      board.phase === prev.board.phase &&
      board.numSeats === prev.board.numSeats &&
      board.picksPerPlayer === prev.board.picksPerPlayer &&
      board.doublePickAfterRound === prev.board.doublePickAfterRound &&
      JSON.stringify(board.picks) === JSON.stringify(prev.board.picks) &&
      JSON.stringify(board.seatNames) === JSON.stringify(prev.board.seatNames) &&
      JSON.stringify(board.bannedCards) === JSON.stringify(prev.board.bannedCards) &&
      board.isSheetDraft === prev.board.isSheetDraft &&
      JSON.stringify(board.redactedSeats) === JSON.stringify(prev.board.redactedSeats)
        ? prev.board
        : board;

    // If the route returned per-seat `me` data (authenticated caller), delegate
    // to liveStore via the registered callback — avoids a circular import.
    //
    // This runs BEFORE the setState below, which fires the nextSeat subscription
    // and with it the auto-pick trigger. Applying `me` second would decide whether
    // to auto-pick from the previous poll's autoPick/queue — so a seat whose
    // auto-pick was disabled server-side would still fire once on the poll that
    // announces its turn.
    if (liveData.me !== undefined && applyMeDataCallback) {
      applyMeDataCallback(liveData.me as LiveMeData);
    }

    const stateUpdate: Partial<typeof state> = { pollCount: prev.pollCount + 1 };
    if (nextStatus !== prev.liveDraftStatus) stateUpdate.liveDraftStatus = nextStatus;
    if (nextBoard !== prev.board) stateUpdate.board = nextBoard;
    useDraftStore.setState(stateUpdate);

    if (pickBump) {
      useDraftStore.setState({ pickVersion: state.pickVersion + 1 });
    }
  }

  if (syncData) {
    if (prevSyncedAt !== "0" && syncData.lastSyncedAt !== prevSyncedAt) {
      versionBump = true;
    }
    prevSyncedAt = syncData.lastSyncedAt;
    // Only replace syncStatus reference when content has changed (stable reference avoids
    // spurious subscription fires for unchanged sync data on the every-3rd-cycle path).
    const prevSyncStatus = useDraftStore.getState().syncStatus;
    if (
      syncData.lastSyncedAt !== prevSyncStatus.lastSyncedAt ||
      syncData.syncInProgress !== prevSyncStatus.syncInProgress ||
      JSON.stringify(syncData.activeDrafts) !== JSON.stringify(prevSyncStatus.activeDrafts) ||
      syncData.ingestionHash !== prevSyncStatus.ingestionHash
    ) {
      useDraftStore.setState({ syncStatus: syncData });
    }
  }

  if (versionBump) {
    useDraftStore.setState({ dataVersion: state.dataVersion + 1 });
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useDraftStore = create<DraftState>()(
  subscribeWithSelector((set, get) => ({
    // Initial state
    selectedDrafts: new Set<string>(),
    activeDraft: null,
    selectedSeat: null,
    hideTaken: true,
    completedDraftIds: [],
    hydrated: false,
    pickVersion: 0,
    dataVersion: 0,
    pollCount: 0,
    liveDraftStatus: null,
    board: null,
    poolAsOfDraft: null,
    syncStatus: { lastSyncedAt: "0", syncInProgress: false, activeDrafts: [] },
    pollFailed: false,
    standings: [],
    standingsMatches: [],
    standingsLoading: false,
    pendingMatch: null,

    // --- Data actions ---

    setPoolAsOfDraft: (draftId) => set({ poolAsOfDraft: draftId }),

    patchSeatName: (seat, name) => {
      set((state) =>
        state.board
          ? {
              board: {
                ...state.board,
                seatNames: { ...state.board.seatNames, [String(seat)]: name },
              },
            }
          : {}
      );
    },

    fetchStandings: async () => {
      const { activeDraft } = get();
      if (!activeDraft) return;

      set({ standingsLoading: true });
      try {
        const res = await fetch(`/api/drafts/${activeDraft}/standings`);
        if (res.ok) {
          const data = (await res.json()) as { standings?: unknown[]; matches?: unknown[] };
          if (Array.isArray(data.standings)) {
            set({
              standings: data.standings.map((row: unknown) => {
                const r = row as Record<string, unknown>;
                return {
                  seat: r.seat as number,
                  matchWins: (r.matchWins ?? 0) as number,
                  matchLosses: (r.matchLosses ?? 0) as number,
                  gameWins: (r.gameWins ?? 0) as number,
                  gameLosses: (r.gameLosses ?? 0) as number,
                  omwPct: (r.omwPct as number | null) ?? null,
                  ogwPct: (r.ogwPct as number | null) ?? null,
                } satisfies StandingsRow;
              }),
            });
          }
          if (Array.isArray(data.matches)) {
            const fetched = data.matches as MatchRecord[];
            const pending = get().pendingMatch;
            if (pending && isPendingMatchApplied(fetched, pending)) {
              // Server data now reflects the optimistic change — drop the
              // overlay and show server truth as-is.
              set({ standingsMatches: fetched, pendingMatch: null });
            } else {
              // Keep the change visible even when this response predates it
              // (stale CDN-cached body or out-of-order fetch).
              set({ standingsMatches: mergePendingMatch(fetched, pending) });
            }
          }
        }
      } catch {
        /* ignore network errors */
      }
      set({ standingsLoading: false });
    },

    getEffectivePoolAsOfDraft: () => {
      const { activeDraft, poolAsOfDraft } = get();
      return activeDraft ?? poolAsOfDraft;
    },

    // --- Selection actions ---

    setSelectedDrafts: (drafts) => set({ selectedDrafts: drafts }),

    setActiveDraft: (draft) => {
      set({ activeDraft: draft, selectedSeat: getStoredSeat(draft) });
      if (draft) {
        localStorage.setItem("activeDraft", draft);
      } else {
        localStorage.removeItem("activeDraft");
      }
    },

    setSelectedSeat: (seat) => {
      set({ selectedSeat: seat });
      const { activeDraft } = get();
      if (!activeDraft) return;
      const raw = localStorage.getItem("selectedSeats");
      let seatsMap: Record<string, number> = {};
      if (raw) {
        try {
          seatsMap = JSON.parse(raw) as Record<string, number>;
        } catch {
          seatsMap = {};
        }
      }
      if (seat === null) {
        delete seatsMap[activeDraft];
      } else {
        seatsMap[activeDraft] = seat;
      }
      localStorage.setItem("selectedSeats", JSON.stringify(seatsMap));
    },

    setViewTarget: (draftId, seat) => set({ activeDraft: draftId, selectedSeat: seat }),

    setHideTaken: (hide) => {
      set({ hideTaken: hide });
      localStorage.setItem("hideTaken", String(hide));
    },

    hydrate: ({ completedDraftIds, initialDraftId }) => {
      const draftId = initialDraftId ?? localStorage.getItem("activeDraft");
      let hideTaken = true;
      const storedHideTaken = localStorage.getItem("hideTaken");
      if (storedHideTaken !== null) hideTaken = storedHideTaken !== "false";

      let selectedSeat: number | null = null;
      if (draftId) {
        const storedSeats = localStorage.getItem("selectedSeats");
        if (storedSeats) {
          try {
            const seatsMap = JSON.parse(storedSeats) as Record<string, number>;
            if (draftId in seatsMap) selectedSeat = seatsMap[draftId];
          } catch {
            // Corrupt localStorage — ignore and start with no seat selection
          }
        }
      }

      // Only update selectedDrafts when the hydrated set differs from current.
      // On initial page load the store already holds the SSR completedDraftIds as
      // its default, so a same-content Set would fire the cardStore subscription
      // and trigger a duplicate fetch of data already baked into the SSR snapshot.
      const currentDrafts = get().selectedDrafts;
      const newDrafts = new Set(completedDraftIds);
      const setsEqual =
        currentDrafts.size === newDrafts.size &&
        [...newDrafts].every((id) => currentDrafts.has(id));

      set({
        activeDraft: draftId,
        hideTaken,
        selectedSeat,
        ...(setsEqual ? {} : { selectedDrafts: newDrafts }),
        completedDraftIds,
        hydrated: true,
      });
    },

    // --- Polling actions ---

    startPolling: () => {
      const { activeDraft } = get();
      if (!activeDraft) return;

      // Fetch immediately
      const doFetch = async () => {
        const { activeDraft: currentDraft } = useDraftStore.getState();
        if (!currentDraft) return;
        // Capture the generation at the START of the fetch so a concurrent
        // refreshNow() that bumps the generation will make this response stale.
        const gen = fetchGeneration;
        try {
          const { liveData, syncData, liveFailed } = await fetchPollData(currentDraft, gen);
          if (useDraftStore.getState().activeDraft !== currentDraft) return;
          // Update stale flag based on whether the live fetch succeeded
          if (liveFailed) {
            useDraftStore.setState({ pollFailed: true });
          } else if (liveData) {
            useDraftStore.setState({ pollFailed: false });
          }
          applyPollResults(liveData, syncData, gen);
        } catch {
          // Mark as stale so the UI can show a subtle indicator
          useDraftStore.setState({ pollFailed: true });
        }
      };

      doFetch();

      if (pollInterval) clearInterval(pollInterval);
      pollInterval = setInterval(doFetch, POLL_INTERVAL_MS);

      // Register a visibility listener if the environment supports it and one is
      // not already registered. When the tab is hidden we stop the interval to
      // avoid burning requests while the user isn't watching; when it becomes
      // visible again we run an immediate refresh and restart the interval.
      if (
        typeof document !== "undefined" &&
        typeof document.addEventListener === "function" &&
        visibilityHandler === null
      ) {
        visibilityHandler = () => {
          if (document.visibilityState === "hidden") {
            if (pollInterval) {
              clearInterval(pollInterval);
              pollInterval = null;
            }
          } else {
            // Visible again — refresh immediately then resume the interval.
            // Only act when an activeDraft is still selected (the user may have
            // navigated away or cleared the draft while the tab was hidden).
            if (useDraftStore.getState().activeDraft) {
              void useDraftStore.getState().refreshNow();
              if (pollInterval) clearInterval(pollInterval);
              pollInterval = setInterval(doFetch, POLL_INTERVAL_MS);
            }
          }
        };
        document.addEventListener("visibilitychange", visibilityHandler);
      }
    },

    stopPolling: () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
      // Remove the visibility listener when polling stops (draft deselected or
      // component unmounted) so we never accumulate duplicate handlers.
      if (
        visibilityHandler &&
        typeof document !== "undefined" &&
        typeof document.removeEventListener === "function"
      ) {
        document.removeEventListener("visibilitychange", visibilityHandler);
        visibilityHandler = null;
      }
    },

    refreshNow: async () => {
      const { activeDraft } = get();
      if (!activeDraft) return;
      // Bump the generation so any in-flight interval fetch becomes stale.
      const gen = ++fetchGeneration;
      try {
        const { liveData, syncData } = await fetchPollData(activeDraft, gen);
        if (get().activeDraft !== activeDraft) return;
        applyPollResults(liveData, syncData, gen);
      } catch {
        // Silently ignore
      }
    },
  }))
);

// ---------------------------------------------------------------------------
// Auto-manage polling on activeDraft changes
// ---------------------------------------------------------------------------

useDraftStore.subscribe(
  (state) => state.activeDraft,
  (activeDraft) => {
    useDraftStore.getState().stopPolling();
    prevPickN = -1;
    lastLiveSig = null; // draft switched — never reuse a sig from the previous draft
    // Drop everything scoped to the draft we just left. Consumers derive taken
    // cards, local-deck mode and the pick matrix from board, and a deck save
    // triggered from stale picks would write the previous draft's cards to
    // this draft's seat.
    useDraftStore.setState({
      board: null,
      liveDraftStatus: null,
      standings: [],
      standingsMatches: [],
      standingsLoading: false,
      pendingMatch: null,
    });
    if (activeDraft) useDraftStore.getState().startPolling();
  }
);
