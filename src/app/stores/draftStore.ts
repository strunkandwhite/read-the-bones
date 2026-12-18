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

export interface DraftStatus {
  // Fields unique to draftStatus (not present in BoardData)
  latestPickN: number;
  nextSeat: number | null;
  matchCount: number;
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
   * drafts that never recorded one, which derive the double-pick region
   * heuristically.
   */
  doublePickAfterRound: number | null;
  phase: string;
  seatNames: Record<string, string>;
  bannedCards: string[];
  /**
   * 1-indexed seats opted out of data collection, sorted ascending. Always
   * present (empty array when nothing is redacted) — components should not
   * have to distinguish absent from empty.
   */
  redactedSeats: number[];
}

/** Body of GET /api/drafts/[id]/live: the full board, or `unchanged` when the echoed signature is current. */
type LiveResponse = { unchanged: true } | LiveBoardResponse;

interface LiveBoardResponse extends BoardData, DraftStatus {
  liveSig: string;
}

/** Body of GET /api/drafts/[id]/standings. */
interface StandingsResponse {
  standings?: unknown[];
  matches?: unknown[];
}

type ActiveDraftInfo = { id: string; numSeats: number };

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
  // dataVersion bumps when ingestion/sync data changed (lastSyncedAt advanced):
  // card data and draft-stats must both be refetched. Picks and seat names
  // arrive in board itself, so they do not bump it.
  dataVersion: number;
  draftStatus: DraftStatus | null;
  board: BoardData | null;
  poolAsOfDraft: string | null;
  syncStatus: SyncStatusData;
  // Minimal staleness signal: true when the last applied /live poll failed
  // (network or non-ok response). Any successful poll, unchanged included,
  // resets it. Components may show a subtle indicator when this is true.
  pollFailed: boolean;

  // Standings — fetched from /api/drafts/[id]/standings, keyed on matchCount.
  // fetchStandings() populates these; StandingsSection subscribes instead of
  // fetching directly.
  standings: StandingsRow[];
  standingsMatches: MatchRecord[];
  standingsLoading: boolean;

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

  // Selector: returns the effective pool-as-of draft.
  // When an active draft is selected it takes precedence; otherwise falls back
  // to the user-chosen poolAsOfDraft. One canonical computation shared by
  // Settings.tsx and cardStore.
  getEffectivePoolAsOfDraft: () => string | null;

  // Polling actions
  startPolling: () => void;
  stopPolling: () => void;
}

// ---------------------------------------------------------------------------
// Module-scoped polling state
// ---------------------------------------------------------------------------

export const POLL_INTERVAL_MS = 10_000;

/**
 * Orders the responses to one kind of request by when each request started:
 * a response is applied only if it started after the last one applied, so a
 * slow response can never overwrite a newer one that finished first.
 */
function createRequestOrder() {
  let started = 0;
  let lastApplied = 0;
  return {
    start: () => ++started,
    /** True, recording the request as applied, if it started after the last applied one. */
    claim: (request: number) => {
      if (request <= lastApplied) return false;
      lastApplied = request;
      return true;
    },
  };
}

let pollInterval: ReturnType<typeof setInterval> | null = null;
let livePolls = createRequestOrder();
let standingsRequests = createRequestOrder();
let prevSyncedAt = "0";
let syncPollCounter = 0;

// Signature of the board on screen, echoed back to the server as ?since=&sig=
// for the change short-circuit. Written only together with board, from the same
// applied response. null means no board yet (first poll or draft switch), so
// the next poll fetches the full payload.
let lastLiveSig: { pickN: number; sig: string } | null = null;

// Visibility-change listener reference — stored so it can be removed in
// stopPolling and _resetPollingState without leaking duplicate handlers.
let visibilityHandler: (() => void) | null = null;

/** Reset module-scoped polling state (for tests). */
export function _resetPollingState() {
  livePolls = createRequestOrder();
  standingsRequests = createRequestOrder();
  prevSyncedAt = "0";
  syncPollCounter = 0;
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
// Polling
// ---------------------------------------------------------------------------

interface PollResponse {
  /** null when the /live request failed with a non-ok status. */
  live: LiveResponse | null;
  /** null on the polls that skip sync-status, or when it failed. */
  sync: SyncStatusData | null;
}

async function fetchPollData(draftId: string): Promise<PollResponse> {
  // Only fetch sync-status every 3rd poll cycle (~30s) since it rarely changes
  syncPollCounter++;
  const shouldFetchSync = syncPollCounter % 3 === 0;

  // With a prior signature the server runs two cheap queries and returns
  // {unchanged:true} when nothing moved, skipping the heavy board queries on
  // the common idle-poll path.
  let liveUrl = `/api/drafts/${draftId}/live`;
  if (lastLiveSig !== null) {
    liveUrl += `?since=${lastLiveSig.pickN}&sig=${encodeURIComponent(lastLiveSig.sig)}`;
  }

  const liveRequest = fetch(liveUrl);
  const syncRequest = shouldFetchSync ? fetch("/api/sync-status") : null;

  const liveRes = await liveRequest;
  const syncRes = syncRequest ? await syncRequest : null;

  const live = liveRes.ok ? ((await liveRes.json()) as LiveResponse) : null;
  const sync = syncRes?.ok ? ((await syncRes.json()) as SyncStatusData) : null;
  return { live, sync };
}

function applyLiveBoard(live: LiveBoardResponse) {
  const status: DraftStatus = {
    latestPickN: live.latestPickN,
    nextSeat: live.nextSeat,
    matchCount: live.matchCount,
  };

  const board: BoardData = {
    picks: live.picks,
    numSeats: live.numSeats,
    picksPerPlayer: live.picksPerPlayer,
    doublePickAfterRound: live.doublePickAfterRound,
    phase: live.phase,
    seatNames: live.seatNames,
    bannedCards: live.bannedCards,
    redactedSeats: live.redactedSeats,
  };

  lastLiveSig = { pickN: live.latestPickN, sig: live.liveSig };

  // Compare-before-set: keep previous object references when content is identical
  // so subscribers that use reference equality (e.g. selectors, React memoization)
  // don't re-render on idle polls where nothing actually changed.
  const prev = useDraftStore.getState();
  const nextStatus: DraftStatus =
    prev.draftStatus !== null &&
    status.latestPickN === prev.draftStatus.latestPickN &&
    status.nextSeat === prev.draftStatus.nextSeat &&
    status.matchCount === prev.draftStatus.matchCount
      ? prev.draftStatus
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
    JSON.stringify(board.redactedSeats) === JSON.stringify(prev.board.redactedSeats)
      ? prev.board
      : board;

  const stateUpdate: Partial<DraftState> = {};
  if (nextStatus !== prev.draftStatus) stateUpdate.draftStatus = nextStatus;
  if (nextBoard !== prev.board) stateUpdate.board = nextBoard;
  useDraftStore.setState(stateUpdate);
}

function applySyncStatus(sync: SyncStatusData) {
  const versionBump = prevSyncedAt !== "0" && sync.lastSyncedAt !== prevSyncedAt;
  prevSyncedAt = sync.lastSyncedAt;
  // Only replace syncStatus reference when content has changed (stable reference avoids
  // spurious subscription fires for unchanged sync data on the every-3rd-cycle path).
  const prevSyncStatus = useDraftStore.getState().syncStatus;
  if (
    sync.lastSyncedAt !== prevSyncStatus.lastSyncedAt ||
    sync.syncInProgress !== prevSyncStatus.syncInProgress ||
    JSON.stringify(sync.activeDrafts) !== JSON.stringify(prevSyncStatus.activeDrafts) ||
    sync.ingestionHash !== prevSyncStatus.ingestionHash
  ) {
    useDraftStore.setState({ syncStatus: sync });
  }
  // After syncStatus: cardStore refetches on dataVersion and reads the new
  // ingestionHash from syncStatus.
  if (versionBump) {
    useDraftStore.setState((s) => ({ dataVersion: s.dataVersion + 1 }));
  }
}

/**
 * The one polling path. A response is applied only if the draft it was asked
 * for is still on screen and no later-started poll has been applied, so a slow
 * response can never overwrite a newer one, pollFailed included.
 */
async function poll(): Promise<void> {
  const draftId = useDraftStore.getState().activeDraft;
  if (!draftId) return;
  const request = livePolls.start();

  let response: PollResponse | null;
  try {
    response = await fetchPollData(draftId);
  } catch {
    response = null;
  }

  if (useDraftStore.getState().activeDraft !== draftId || !livePolls.claim(request)) return;

  // A network error, or a non-ok /live, marks the board stale so the UI can
  // show a subtle indicator.
  const live = response?.live ?? null;
  useDraftStore.setState({ pollFailed: live === null });
  if (live !== null && !("unchanged" in live)) applyLiveBoard(live);
  if (response?.sync) applySyncStatus(response.sync);
}

function restartPollInterval() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(() => void poll(), POLL_INTERVAL_MS);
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
    dataVersion: 0,
    draftStatus: null,
    board: null,
    poolAsOfDraft: null,
    syncStatus: { lastSyncedAt: "0", syncInProgress: false, activeDrafts: [] },
    pollFailed: false,
    standings: [],
    standingsMatches: [],
    standingsLoading: false,

    // --- Data actions ---

    setPoolAsOfDraft: (draftId) => set({ poolAsOfDraft: draftId }),

    fetchStandings: async () => {
      const { activeDraft } = get();
      if (!activeDraft) return;
      const request = standingsRequests.start();

      set({ standingsLoading: true });
      let data: StandingsResponse | null = null;
      try {
        const res = await fetch(`/api/drafts/${activeDraft}/standings`);
        if (res.ok) data = (await res.json()) as StandingsResponse;
      } catch {
        /* ignore network errors */
      }
      // A response for a draft that is no longer on screen changes nothing,
      // including the loading flag.
      if (get().activeDraft !== activeDraft) return;
      // Only a response with data claims its place in the order, so a quick
      // failure cannot block an older request that then succeeds.
      if (data === null) {
        set({ standingsLoading: false });
        return;
      }
      // A response older than one already shown changes nothing.
      if (!standingsRequests.claim(request)) return;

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
        set({ standingsMatches: data.matches as MatchRecord[] });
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

      void poll();
      restartPollInterval();

      // Register a visibility listener if the environment supports it and one is
      // not already registered. When the tab is hidden we stop the interval to
      // avoid burning requests while the user isn't watching; when it becomes
      // visible again we poll at once and restart the interval.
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
            // Only act when an activeDraft is still selected (the user may have
            // navigated away or cleared the draft while the tab was hidden).
            if (useDraftStore.getState().activeDraft) {
              void poll();
              restartPollInterval();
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
  }))
);

// ---------------------------------------------------------------------------
// Auto-manage polling on activeDraft changes
// ---------------------------------------------------------------------------

useDraftStore.subscribe(
  (state) => state.activeDraft,
  (activeDraft) => {
    useDraftStore.getState().stopPolling();
    lastLiveSig = null; // draft switched — never reuse a sig from the previous draft
    // Drop everything scoped to the draft we just left. cardStore derives taken
    // cards and the seat's picks from board, and the pod view its pick matrix,
    // so a stale board would show the previous draft's picks in this one.
    // isDeckOnScreen waits for a board, so the deck is not filled until this
    // draft's arrives.
    useDraftStore.setState({
      board: null,
      draftStatus: null,
      standings: [],
      standingsMatches: [],
      standingsLoading: false,
    });
    if (activeDraft) useDraftStore.getState().startPolling();
  }
);
