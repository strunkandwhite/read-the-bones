// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { useDraftStore, _resetPollingState, POLL_INTERVAL_MS, type BoardData } from "./draftStore";

function resetStore() {
  useDraftStore.setState({
    selectedDrafts: new Set(),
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
  });
  _resetPollingState();
}

// ---------------------------------------------------------------------------
// Selection state
// ---------------------------------------------------------------------------
describe("draftStore — selection state", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
  });

  it("has correct initial state", () => {
    const s = useDraftStore.getState();
    expect(s.selectedDrafts).toEqual(new Set());
    expect(s.activeDraft).toBeNull();
    expect(s.selectedSeat).toBeNull();
    expect(s.hideTaken).toBe(true);
    expect(s.hydrated).toBe(false);
    expect(s.dataVersion).toBe(0);
  });

  it("setSelectedDrafts updates selectedDrafts", () => {
    useDraftStore.getState().setSelectedDrafts(new Set(["a", "b"]));
    expect(useDraftStore.getState().selectedDrafts).toEqual(new Set(["a", "b"]));
  });

  it("setActiveDraft updates activeDraft and resets selectedSeat from localStorage", () => {
    // Pre-populate stored seats map
    localStorage.setItem("selectedSeats", JSON.stringify({ "draft-1": 3 }));

    useDraftStore.getState().setActiveDraft("draft-1");
    const s = useDraftStore.getState();
    expect(s.activeDraft).toBe("draft-1");
    expect(s.selectedSeat).toBe(3);
  });

  it("setActiveDraft resets selectedSeat to null when no stored seat", () => {
    useDraftStore.getState().setActiveDraft("draft-unknown");
    expect(useDraftStore.getState().selectedSeat).toBeNull();
  });

  it("setViewTarget changes the draft and seat without remembering them", () => {
    localStorage.setItem("activeDraft", "draft-1");
    localStorage.setItem("selectedSeats", JSON.stringify({ "draft-1": 3 }));

    useDraftStore.getState().setViewTarget("draft-2", 4);

    expect(useDraftStore.getState().activeDraft).toBe("draft-2");
    expect(useDraftStore.getState().selectedSeat).toBe(4);
    expect(localStorage.getItem("activeDraft")).toBe("draft-1");
    expect(JSON.parse(localStorage.getItem("selectedSeats")!)).toEqual({ "draft-1": 3 });
  });

  it("setSelectedSeat persists to localStorage selectedSeats map", () => {
    useDraftStore.getState().setActiveDraft("draft-1");
    useDraftStore.getState().setSelectedSeat(5);
    expect(useDraftStore.getState().selectedSeat).toBe(5);

    const stored = JSON.parse(localStorage.getItem("selectedSeats")!);
    expect(stored["draft-1"]).toBe(5);
  });

  it("setSelectedSeat removes entry when null", () => {
    localStorage.setItem("selectedSeats", JSON.stringify({ "draft-1": 2 }));
    useDraftStore.getState().setActiveDraft("draft-1");
    useDraftStore.getState().setSelectedSeat(null);

    const stored = JSON.parse(localStorage.getItem("selectedSeats")!);
    expect(stored["draft-1"]).toBeUndefined();
  });

  it("setHideTaken persists to localStorage", () => {
    useDraftStore.getState().setHideTaken(false);
    expect(localStorage.getItem("hideTaken")).toBe("false");
    expect(useDraftStore.getState().hideTaken).toBe(false);
  });

  it("hydrate restores from localStorage", () => {
    localStorage.setItem("activeDraft", "saved-draft");
    localStorage.setItem("hideTaken", "false");
    localStorage.setItem("selectedSeats", JSON.stringify({ "saved-draft": 7 }));

    useDraftStore.getState().hydrate({ completedDraftIds: ["c1", "c2"] });
    const s = useDraftStore.getState();
    expect(s.activeDraft).toBe("saved-draft");
    expect(s.hideTaken).toBe(false);
    expect(s.selectedSeat).toBe(7);
    expect(s.selectedDrafts).toEqual(new Set(["c1", "c2"]));
    expect(s.completedDraftIds).toEqual(["c1", "c2"]);
    expect(s.hydrated).toBe(true);
  });

  it("hydrate with initialDraftId takes priority over localStorage", () => {
    localStorage.setItem("activeDraft", "old-draft");

    useDraftStore.getState().hydrate({
      completedDraftIds: ["c1"],
      initialDraftId: "url-draft",
    });
    expect(useDraftStore.getState().activeDraft).toBe("url-draft");
  });

  it("hydrate falls back to SSR completedDraftIds for selectedDrafts", () => {
    useDraftStore.getState().hydrate({ completedDraftIds: ["d1", "d2"] });
    expect(useDraftStore.getState().selectedDrafts).toEqual(new Set(["d1", "d2"]));
  });

  it("hydrate with identical completedDraftIds does NOT replace selectedDrafts reference (no spurious subscription fire)", () => {
    // Pre-populate the store with the same set the SSR default would have
    const initialSet = new Set(["d1", "d2"]);
    useDraftStore.setState({ selectedDrafts: initialSet });

    // Track subscription fires
    let subscriptionFired = false;
    const unsub = useDraftStore.subscribe(
      (s) => s.selectedDrafts,
      () => {
        subscriptionFired = true;
      }
    );

    useDraftStore.getState().hydrate({ completedDraftIds: ["d1", "d2"] });
    unsub();

    // selectedDrafts reference unchanged — the subscription must not have fired
    expect(subscriptionFired).toBe(false);
    // The set content is still correct
    expect(useDraftStore.getState().selectedDrafts).toEqual(new Set(["d1", "d2"]));
  });

  it("hydrate with a different completedDraftIds DOES update selectedDrafts and fires subscription", () => {
    const initialSet = new Set(["d1"]);
    useDraftStore.setState({ selectedDrafts: initialSet });

    let subscriptionFired = false;
    const unsub = useDraftStore.subscribe(
      (s) => s.selectedDrafts,
      () => {
        subscriptionFired = true;
      }
    );

    useDraftStore.getState().hydrate({ completedDraftIds: ["d1", "d2", "d3"] });
    unsub();

    expect(subscriptionFired).toBe(true);
    expect(useDraftStore.getState().selectedDrafts).toEqual(new Set(["d1", "d2", "d3"]));
  });
});

// ---------------------------------------------------------------------------
// JSON.parse guards (corrupt localStorage)
// ---------------------------------------------------------------------------
describe("draftStore — corrupt localStorage resilience", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
  });

  it("getStoredSeat (via setActiveDraft) returns null on corrupt selectedSeats", () => {
    localStorage.setItem("selectedSeats", "not-valid-json{{{");
    // setActiveDraft calls getStoredSeat internally
    useDraftStore.getState().setActiveDraft("draft-1");
    expect(useDraftStore.getState().selectedSeat).toBeNull();
  });

  it("setSelectedSeat overwrites corrupt selectedSeats without throwing", () => {
    localStorage.setItem("selectedSeats", "corrupt");
    useDraftStore.getState().setActiveDraft("draft-1");
    expect(() => useDraftStore.getState().setSelectedSeat(3)).not.toThrow();
    expect(useDraftStore.getState().selectedSeat).toBe(3);
    const stored = JSON.parse(localStorage.getItem("selectedSeats")!);
    expect(stored["draft-1"]).toBe(3);
  });

  it("hydrate ignores corrupt selectedSeats and leaves selectedSeat null", () => {
    localStorage.setItem("activeDraft", "draft-1");
    localStorage.setItem("selectedSeats", "{bad json");
    expect(() =>
      useDraftStore.getState().hydrate({ completedDraftIds: ["draft-1"] })
    ).not.toThrow();
    expect(useDraftStore.getState().selectedSeat).toBeNull();
    expect(useDraftStore.getState().activeDraft).toBe("draft-1");
  });
});

// ---------------------------------------------------------------------------
// poolAsOfDraft
// ---------------------------------------------------------------------------
describe("draftStore — poolAsOfDraft", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
  });

  it("defaults to null", () => {
    expect(useDraftStore.getState().poolAsOfDraft).toBeNull();
  });

  it("setPoolAsOfDraft sets and clears the value", () => {
    useDraftStore.getState().setPoolAsOfDraft("draft-1");
    expect(useDraftStore.getState().poolAsOfDraft).toBe("draft-1");

    useDraftStore.getState().setPoolAsOfDraft(null);
    expect(useDraftStore.getState().poolAsOfDraft).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Polling logic
// ---------------------------------------------------------------------------
describe("draftStore — polling", () => {
  // What the mocked server answers, read when each request arrives.
  let live: unknown;
  let liveStatus: number | "network error";
  let sync: unknown;

  beforeEach(() => {
    localStorage.clear();
    resetStore();
    vi.useFakeTimers();
    live = baseLiveData;
    liveStatus = 200;
    sync = baseSyncData;
  });

  afterEach(() => {
    useDraftStore.getState().stopPolling();
    setVisibility("visible");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const baseLiveData = {
    phase: "drafting",
    latestPickN: 5,
    nextSeat: 2,
    seatNames: { "1": "Alice", "2": "Bob" },
    numSeats: 8,
    picksPerPlayer: 45,
    doublePickAfterRound: null,
    matchCount: 0,
    picks: [
      { pickN: 1, seat: 1, cardName: "Bolt", oracleId: "x", colorIdentity: ["R"], manaCost: "{R}" },
    ],
    bannedCards: [],
    redactedSeats: [],
    liveSig: "drafting|0",
  };

  const baseSyncData = {
    lastSyncedAt: "2026-01-01T00:00:00Z",
    syncInProgress: false,
    activeDrafts: [],
  };

  function urlOf(input: string | URL | Request): string {
    return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  }

  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status });
  }

  /** Answers /live with `live` (or fails per `liveStatus`) and /api/sync-status with `sync`. */
  function serve() {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = urlOf(input);
      if (url.includes("/live")) {
        if (liveStatus === "network error") throw new TypeError("Failed to fetch");
        return jsonResponse(live, liveStatus);
      }
      if (url.includes("/api/sync-status")) return jsonResponse(sync);
      return new Response("not found", { status: 404 });
    });
  }

  /**
   * Holds every /live request open until the test answers it, in the order they
   * were made. /api/sync-status answers at once with `sync`.
   */
  function holdLiveResponses() {
    const answers: Array<(body: unknown, status?: number) => void> = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (!urlOf(input).includes("/live")) return Promise.resolve(jsonResponse(sync));
      return new Promise<Response>((resolve) => {
        answers.push((body, status = 200) => resolve(jsonResponse(body, status)));
      });
    });
    return { answers, spy };
  }

  function liveUrls(spy: ReturnType<typeof serve>): string[] {
    return spy.mock.calls.map((call) => urlOf(call[0])).filter((url) => url.includes("/live"));
  }

  /** Selects a draft, which starts polling, and lets the first poll finish. */
  async function openDraft(draftId = "draft-1") {
    useDraftStore.setState({ activeDraft: draftId });
    await vi.advanceTimersByTimeAsync(0);
  }

  /** Lets the next interval poll run and finish. */
  async function nextPoll() {
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
  }

  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  it("startPolling triggers fetch of /live and /sync-status", async () => {
    const fetchSpy = serve();

    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.getState().startPolling();

    // Advance through 3 full poll cycles so the 3rd cycle (syncPollCounter % 3 === 0)
    // triggers the sync-status fetch (poll interval is 10s, so 20_001ms covers cycles 2+3)
    await vi.advanceTimersByTimeAsync(20_001);

    const urls = fetchSpy.mock.calls.map((c) => urlOf(c[0]));
    expect(urls).toContain("/api/drafts/draft-1/live");
    expect(urls).toContain("/api/sync-status");
  });

  it("stopPolling clears interval", async () => {
    serve();

    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.getState().startPolling();
    await vi.advanceTimersByTimeAsync(0);

    useDraftStore.getState().stopPolling();
    const callCount = vi.mocked(globalThis.fetch).mock.calls.length;

    await vi.advanceTimersByTimeAsync(20_000);
    // No new fetches after stopping
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(callCount);
  });

  it("polls at once when a draft is selected and applies the response", async () => {
    serve();

    await openDraft();

    expect(useDraftStore.getState().draftStatus).toEqual({
      latestPickN: 5,
      nextSeat: 2,
      matchCount: 0,
    });
    expect(useDraftStore.getState().board?.picks).toEqual(baseLiveData.picks);
  });

  it("a new pick updates draftStatus without bumping dataVersion", async () => {
    serve();
    await openDraft();
    const dv1 = useDraftStore.getState().dataVersion;

    live = { ...baseLiveData, latestPickN: 10 };
    await nextPoll();

    // dataVersion is reserved for ingestion/sync changes
    expect(useDraftStore.getState().draftStatus?.latestPickN).toBe(10);
    expect(useDraftStore.getState().dataVersion).toBe(dv1);
  });

  it("a seat-name change does not bump dataVersion, but the board updates", async () => {
    serve();
    await openDraft();
    const dv1 = useDraftStore.getState().dataVersion;

    live = { ...baseLiveData, seatNames: { "1": "Charlie", "2": "Bob" } };
    await nextPoll();

    // A rename leaves card/stats data unaffected
    expect(useDraftStore.getState().dataVersion).toBe(dv1);
    // But the board must still carry the updated seat names
    expect(useDraftStore.getState().board?.seatNames["1"]).toBe("Charlie");
  });

  it("dataVersion increments when lastSyncedAt changes", async () => {
    serve();
    // Polls 1–3: the 3rd fetches sync-status and establishes prevSyncedAt
    await openDraft();
    await nextPoll();
    await nextPoll();
    const v1 = useDraftStore.getState().dataVersion;

    sync = { ...baseSyncData, lastSyncedAt: "2026-02-01T00:00:00Z" };

    // Polls 4–6: the 6th fetches sync-status with the new timestamp,
    // detects the change, and triggers a version bump
    await nextPoll();
    await nextPoll();
    await nextPoll();
    expect(useDraftStore.getState().dataVersion).toBe(v1 + 1);
  });

  it("dataVersion does NOT increment when poll returns same data", async () => {
    serve();

    await openDraft();
    const v1 = useDraftStore.getState().dataVersion;

    await nextPoll();
    expect(useDraftStore.getState().dataVersion).toBe(v1);
  });

  it("starts polling when activeDraft is set via setActiveDraft", async () => {
    const fetchSpy = serve();

    useDraftStore.getState().setActiveDraft("draft-1");

    // Wait for the subscription and initial fetch to fire
    await vi.advanceTimersByTimeAsync(0);

    expect(liveUrls(fetchSpy)).toContain("/api/drafts/draft-1/live");
  });

  it("stops polling when activeDraft is cleared", async () => {
    serve();

    useDraftStore.getState().setActiveDraft("draft-1");
    await vi.advanceTimersByTimeAsync(0);

    useDraftStore.getState().setActiveDraft(null);
    const callCountAfterStop = vi.mocked(globalThis.fetch).mock.calls.length;

    // Advance well past the poll interval — no new fetches should occur
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(callCountAfterStop);
  });

  // ---------------------------------------------------------------------------
  // Response ordering
  // ---------------------------------------------------------------------------

  it("of two overlapping polls, the one that started first is ignored if it finishes last", async () => {
    const { answers, spy } = holdLiveResponses();
    useDraftStore.setState({ activeDraft: "draft-1" });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(answers).toHaveLength(2);

    answers[1]({ ...baseLiveData, latestPickN: 10, liveSig: "drafting|1" });
    await vi.advanceTimersByTimeAsync(0);
    const applied = useDraftStore.getState();
    expect(applied.draftStatus?.latestPickN).toBe(10);

    answers[0]({ ...baseLiveData, latestPickN: 5, liveSig: "drafting|0" });
    await vi.advanceTimersByTimeAsync(0);

    const after = useDraftStore.getState();
    expect(after.draftStatus).toBe(applied.draftStatus);
    expect(after.board).toBe(applied.board);
    // The next poll echoes the signature of the response that was applied.
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(liveUrls(spy).at(-1)).toContain(`since=10&sig=${encodeURIComponent("drafting|1")}`);
  });

  it("a discarded poll's sync-status moves neither dataVersion nor syncStatus", async () => {
    const { answers } = holdLiveResponses();
    async function answerLatest() {
      answers.at(-1)!(baseLiveData);
      await vi.advanceTimersByTimeAsync(0);
    }

    // Polls 1–3, each answered before the next: the 3rd applies sync-status,
    // so a later lastSyncedAt would bump dataVersion.
    useDraftStore.setState({ activeDraft: "draft-1" });
    await answerLatest();
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await answerLatest();
    }
    expect(useDraftStore.getState().syncStatus.lastSyncedAt).toBe(baseSyncData.lastSyncedAt);

    // Polls 4–5 answered; poll 6 fetches the newer sync-status and is
    // overtaken by poll 7.
    sync = { ...baseSyncData, lastSyncedAt: "2026-02-01T00:00:00Z" };
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      await answerLatest();
    }
    const before = useDraftStore.getState();
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(answers).toHaveLength(7);
    await answerLatest();
    answers[5](baseLiveData);
    await vi.advanceTimersByTimeAsync(0);

    const after = useDraftStore.getState();
    expect(after.dataVersion).toBe(before.dataVersion);
    expect(after.syncStatus).toBe(before.syncStatus);
  });

  it("a failure older than the last applied poll leaves pollFailed alone", async () => {
    const { answers } = holdLiveResponses();
    useDraftStore.setState({ activeDraft: "draft-1" });
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

    answers[1](baseLiveData);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]({ error: "Internal server error" }, 500);
    await vi.advanceTimersByTimeAsync(0);

    expect(useDraftStore.getState().pollFailed).toBe(false);
  });

  it("ignores a response for a draft just left", async () => {
    const { answers, spy } = holdLiveResponses();
    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.setState({ activeDraft: "draft-2" });
    expect(answers).toHaveLength(2);

    answers[0]({ ...baseLiveData, liveSig: "drafting|0" });
    await vi.advanceTimersByTimeAsync(0);

    expect(useDraftStore.getState().board).toBeNull();
    expect(useDraftStore.getState().draftStatus).toBeNull();
    // draft-1's signature is not echoed in draft-2's next poll.
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
    expect(liveUrls(spy).at(-1)).toBe("/api/drafts/draft-2/live");
  });

  it("an unchanged response leaves board, draftStatus and dataVersion untouched", async () => {
    serve();
    await openDraft();
    const before = useDraftStore.getState();
    expect(before.board).not.toBeNull();

    live = { unchanged: true };
    await nextPoll();

    const after = useDraftStore.getState();
    expect(after.board).toBe(before.board);
    expect(after.draftStatus).toBe(before.draftStatus);
    expect(after.dataVersion).toBe(before.dataVersion);
  });

  it("any successful response, including unchanged, clears pollFailed", async () => {
    serve();
    await openDraft();
    expect(useDraftStore.getState().pollFailed).toBe(false);

    liveStatus = 500;
    await nextPoll();
    expect(useDraftStore.getState().pollFailed).toBe(true);

    liveStatus = 200;
    live = { unchanged: true };
    await nextPoll();
    expect(useDraftStore.getState().pollFailed).toBe(false);

    liveStatus = "network error";
    await nextPoll();
    expect(useDraftStore.getState().pollFailed).toBe(true);

    live = baseLiveData;
    liveStatus = 200;
    await nextPoll();
    expect(useDraftStore.getState().pollFailed).toBe(false);
  });

  it("sends ?since=<pickN>&sig=<sig> from the last full response, and keeps it after unchanged", async () => {
    const liveSig = "drafting|0";
    const fetchSpy = serve();
    live = { ...baseLiveData, latestPickN: 7, liveSig };

    await openDraft();
    live = { unchanged: true };
    await nextPoll();
    await nextPoll();

    const urls = liveUrls(fetchSpy);
    expect(urls).toHaveLength(3);
    // First poll: nothing applied yet, so no since/sig
    expect(urls[0]).not.toContain("since=");
    // Later polls: since + sig echoed from the full response
    expect(urls[1]).toContain(`since=7&sig=${encodeURIComponent(liveSig)}`);
    expect(urls[2]).toContain(`since=7&sig=${encodeURIComponent(liveSig)}`);
  });

  it("draft switch resets lastLiveSig so next poll does not send stale since/sig", async () => {
    const fetchSpy = serve();
    live = { ...baseLiveData, latestPickN: 3, liveSig: "drafting|0" };
    await openDraft("draft-1");

    // Switch to draft-2 — subscription resets lastLiveSig before starting new polling
    await openDraft("draft-2");

    const draft2LiveCalls = liveUrls(fetchSpy).filter((u) => u.includes("draft-2"));
    expect(draft2LiveCalls.length).toBeGreaterThan(0);
    for (const url of draft2LiveCalls) {
      expect(url).not.toContain("since=");
    }
  });

  // ---------------------------------------------------------------------------
  // Reference-equality stability on idle polls (P4 — identity churn)
  // ---------------------------------------------------------------------------

  it("idle polls keep draftStatus and board references stable when content is unchanged", async () => {
    // Every poll returns the full payload, so this exercises compare-before-set
    // rather than the server's unchanged short-circuit.
    serve();

    await openDraft();
    const boardRef1 = useDraftStore.getState().board;
    const statusRef1 = useDraftStore.getState().draftStatus;
    expect(boardRef1).not.toBeNull();
    expect(statusRef1).not.toBeNull();

    // Second poll — identical content, same reference expected
    await nextPoll();
    expect(useDraftStore.getState().board).toBe(boardRef1);
    expect(useDraftStore.getState().draftStatus).toBe(statusRef1);

    // Third poll — still identical
    await nextPoll();
    expect(useDraftStore.getState().board).toBe(boardRef1);
    expect(useDraftStore.getState().draftStatus).toBe(statusRef1);
  });

  it("new pick changes board and draftStatus references", async () => {
    serve();

    await openDraft();
    const boardRef1 = useDraftStore.getState().board;
    const statusRef1 = useDraftStore.getState().draftStatus;

    // Simulate a new pick arriving
    const newPick = {
      pickN: 2,
      seat: 2,
      cardName: "Counterspell",
      oracleId: "y",
      colorIdentity: ["U"],
      manaCost: "{U}{U}",
    };
    live = { ...baseLiveData, latestPickN: 6, picks: [...baseLiveData.picks, newPick] };

    await nextPoll();

    // Pick changed → both references must be new objects
    expect(useDraftStore.getState().board).not.toBe(boardRef1);
    expect(useDraftStore.getState().draftStatus).not.toBe(statusRef1);
  });

  it("syncStatus keeps reference stable when content is unchanged on re-fetch", async () => {
    serve();

    // Run polls until syncStatus is fetched (every 3rd poll, syncPollCounter % 3 === 0)
    await openDraft(); // counter=1
    await nextPoll(); // counter=2
    await nextPoll(); // counter=3 → fetches sync-status
    const syncRef1 = useDraftStore.getState().syncStatus;
    // Must have the sync data (not the initial "0" placeholder)
    expect(syncRef1.lastSyncedAt).toBe(baseSyncData.lastSyncedAt);

    // Three more polls — identical sync data → same reference
    await nextPoll(); // counter=4
    await nextPoll(); // counter=5
    await nextPoll(); // counter=6 → fetches sync-status again (same data)
    expect(useDraftStore.getState().syncStatus).toBe(syncRef1);
  });

  // ---------------------------------------------------------------------------
  // Visibility-based polling pause (Task 25)
  // ---------------------------------------------------------------------------

  it("hiding the tab clears the interval — no fetches occur while hidden", async () => {
    serve();

    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.getState().startPolling();
    // Let the immediate fetch fire
    await vi.advanceTimersByTimeAsync(0);

    setVisibility("hidden");

    const callCountAfterHide = vi.mocked(globalThis.fetch).mock.calls.length;

    // Advance well past several poll intervals — no new fetches should fire
    await vi.advanceTimersByTimeAsync(40_000);
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(callCountAfterHide);
  });

  it("becoming visible polls at once and restarts the interval", async () => {
    const fetchSpy = serve();
    await openDraft();
    await vi.advanceTimersByTimeAsync(6_000);

    setVisibility("hidden");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(liveUrls(fetchSpy)).toHaveLength(2);

    // The interval runs from the moment the tab became visible, not from the first poll.
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS - 1);
    expect(liveUrls(fetchSpy)).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(liveUrls(fetchSpy)).toHaveLength(3);
  });

  it("stopPolling removes the visibilitychange listener — hiding after stop causes no fetches", async () => {
    serve();

    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.getState().startPolling();
    await vi.advanceTimersByTimeAsync(0);

    useDraftStore.getState().stopPolling();
    const callCountAfterStop = vi.mocked(globalThis.fetch).mock.calls.length;

    // Even if visibility changes, nothing should fire because the listener was removed
    setVisibility("hidden");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(15_000);

    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(callCountAfterStop);
  });

  it("rapid hide/show does not register duplicate listeners or double-poll", async () => {
    serve();

    useDraftStore.setState({ activeDraft: "draft-1" });
    useDraftStore.getState().startPolling();
    await vi.advanceTimersByTimeAsync(0);

    // Rapidly toggle visibility — should not stack up multiple interval timers
    setVisibility("hidden");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);

    setVisibility("hidden");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);

    const callCountAfterFlap = vi.mocked(globalThis.fetch).mock.calls.length;

    // After all the flapping, advancing exactly one interval should yield exactly
    // one more interval-tick fetch (not N per stacked interval). We assert that
    // only a bounded number of fetches occur (≤3 covers the interval tick + any
    // micro-timing variance — what we're ruling out is an unbounded explosion).
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS + 100);
    const newCalls = vi.mocked(globalThis.fetch).mock.calls.length - callCountAfterFlap;
    expect(newCalls).toBeLessThanOrEqual(3);
  });
});

// ---------------------------------------------------------------------------
// fetchStandings — store action (Task 29: component fetch consolidation)
// ---------------------------------------------------------------------------
describe("draftStore — fetchStandings", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GETs /api/drafts/{id}/standings and populates standings/standingsMatches", async () => {
    const standingsPayload = {
      standings: [
        {
          seat: 1,
          matchWins: 3,
          matchLosses: 1,
          gameWins: 6,
          gameLosses: 2,
          omwPct: 0.6,
          ogwPct: 0.58,
        },
        {
          seat: 2,
          matchWins: 1,
          matchLosses: 3,
          gameWins: 2,
          gameLosses: 6,
          omwPct: null,
          ogwPct: null,
        },
      ],
      matches: [{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }],
    };
    // Use mockImplementation to return a fresh Response per call (body can only be read once)
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) => {
      if (String(url).includes("/standings")) {
        return Promise.resolve(new Response(JSON.stringify(standingsPayload), { status: 200 }));
      }
      // Other calls (e.g. polling /live) return a minimal unchanged response
      return Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }));
    });

    useDraftStore.setState({ activeDraft: "draft-1" });

    await useDraftStore.getState().fetchStandings();

    const s = useDraftStore.getState();
    expect(s.standings).toHaveLength(2);
    expect(s.standings[0]).toMatchObject({ seat: 1, matchWins: 3, matchLosses: 1, omwPct: 0.6 });
    expect(s.standings[1]).toMatchObject({ seat: 2, matchWins: 1, omwPct: null });
    expect(s.standingsMatches).toHaveLength(1);
    expect(s.standingsMatches[0]).toEqual({ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 });
    expect(s.standingsLoading).toBe(false);
  });

  it("sets standingsLoading true during fetch, false after", async () => {
    let resolveStandings!: (v: Response) => void;
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) => {
      if (String(url).includes("/standings")) {
        return new Promise<Response>((resolve) => {
          resolveStandings = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }));
    });

    useDraftStore.setState({ activeDraft: "draft-1" });

    const fetchPromise = useDraftStore.getState().fetchStandings();
    expect(useDraftStore.getState().standingsLoading).toBe(true);

    resolveStandings(new Response(JSON.stringify({ standings: [], matches: [] }), { status: 200 }));
    await fetchPromise;
    expect(useDraftStore.getState().standingsLoading).toBe(false);
  });

  it("does nothing when no activeDraft", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    useDraftStore.setState({ activeDraft: null });
    await useDraftStore.getState().fetchStandings();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useDraftStore.getState().standingsLoading).toBe(false);
  });

  it("ignores network errors and clears loading flag", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network error"));

    useDraftStore.setState({ activeDraft: "draft-1" });
    await useDraftStore.getState().fetchStandings();

    expect(useDraftStore.getState().standingsLoading).toBe(false);
    // standings remain empty (no crash)
    expect(useDraftStore.getState().standings).toEqual([]);
  });

  it("ignores a response that arrives after the active draft changed", async () => {
    const pending: Record<string, (v: Response) => void> = {};
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/standings")) {
        return new Promise<Response>((resolve) => {
          pending[u.includes("draft-1") ? "draft-1" : "draft-2"] = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }));
    });

    useDraftStore.setState({ activeDraft: "draft-1" });
    const staleFetch = useDraftStore.getState().fetchStandings();

    useDraftStore.setState({ activeDraft: "draft-2" });
    const currentFetch = useDraftStore.getState().fetchStandings();
    expect(useDraftStore.getState().standingsLoading).toBe(true);

    pending["draft-1"](
      new Response(
        JSON.stringify({
          standings: [{ seat: 1, matchWins: 1, matchLosses: 0 }],
          matches: [{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }],
        }),
        { status: 200 }
      )
    );
    await staleFetch;

    const afterStale = useDraftStore.getState();
    expect(afterStale.standings).toEqual([]);
    expect(afterStale.standingsMatches).toEqual([]);
    expect(afterStale.standingsLoading).toBe(true);

    pending["draft-2"](
      new Response(JSON.stringify({ standings: [], matches: [] }), { status: 200 })
    );
    await currentFetch;
    expect(useDraftStore.getState().standingsLoading).toBe(false);
    useDraftStore.getState().stopPolling();
  });

  it("ignores an older response for a draft that was left and returned to", async () => {
    const pending: Array<(v: Response) => void> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) =>
      String(url).includes("/standings")
        ? new Promise<Response>((resolve) => pending.push(resolve))
        : Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }))
    );
    const standingsBody = (matchWins: number) =>
      new Response(
        JSON.stringify({
          standings: [{ seat: 1, matchWins, matchLosses: 0 }],
          matches: [{ seat1: 1, seat2: 2, seat1Wins: matchWins, seat2Wins: 0 }],
        }),
        { status: 200 }
      );

    useDraftStore.setState({ activeDraft: "draft-1" });
    const olderFetch = useDraftStore.getState().fetchStandings();
    useDraftStore.setState({ activeDraft: "draft-2" });
    useDraftStore.setState({ activeDraft: "draft-1" });
    const newerFetch = useDraftStore.getState().fetchStandings();

    pending[1](standingsBody(2));
    await newerFetch;
    pending[0](standingsBody(1));
    await olderFetch;

    const s = useDraftStore.getState();
    expect(s.standings[0].matchWins).toBe(2);
    expect(s.standingsMatches).toEqual([{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }]);
    expect(s.standingsLoading).toBe(false);
    useDraftStore.getState().stopPolling();
  });

  it("a failed request does not stop an older one that succeeds from applying", async () => {
    const pending: Array<(v: Response) => void> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) =>
      String(url).includes("/standings")
        ? new Promise<Response>((resolve) => pending.push(resolve))
        : Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }))
    );

    useDraftStore.setState({ activeDraft: "draft-1" });
    const olderFetch = useDraftStore.getState().fetchStandings();
    const newerFetch = useDraftStore.getState().fetchStandings();

    pending[1](new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 }));
    await newerFetch;
    expect(useDraftStore.getState().standingsLoading).toBe(false);

    pending[0](
      new Response(
        JSON.stringify({
          standings: [{ seat: 1, matchWins: 1, matchLosses: 0 }],
          matches: [{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }],
        }),
        { status: 200 }
      )
    );
    await olderFetch;

    const s = useDraftStore.getState();
    expect(s.standings).toHaveLength(1);
    expect(s.standings[0].matchWins).toBe(1);
    expect(s.standingsMatches).toEqual([{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }]);
    expect(s.standingsLoading).toBe(false);
    useDraftStore.getState().stopPolling();
  });

  it("clears the loading flag when the active draft changes mid-fetch", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((url: string | URL | Request) =>
      String(url).includes("/standings")
        ? new Promise<Response>(() => {})
        : Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }))
    );

    useDraftStore.setState({ activeDraft: "draft-1" });
    void useDraftStore.getState().fetchStandings();
    expect(useDraftStore.getState().standingsLoading).toBe(true);

    useDraftStore.setState({ activeDraft: "draft-2" });

    expect(useDraftStore.getState().standingsLoading).toBe(false);
    useDraftStore.getState().stopPolling();
  });

  it("switching drafts drops the previous draft's standings", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ unchanged: true }), { status: 200 }))
    );

    useDraftStore.setState({ activeDraft: "draft-A" });
    useDraftStore.setState({
      standingsLoading: true,
      standings: [
        {
          seat: 1,
          matchWins: 2,
          matchLosses: 0,
          gameWins: 4,
          gameLosses: 0,
          omwPct: null,
          ogwPct: null,
        },
      ],
      standingsMatches: [{ seat1: 1, seat2: 2, seat1Wins: 2, seat2Wins: 0 }],
    });

    useDraftStore.setState({ activeDraft: "draft-B" });

    const s = useDraftStore.getState();
    expect(s.standings).toEqual([]);
    expect(s.standingsMatches).toEqual([]);
    expect(s.standingsLoading).toBe(false);
    useDraftStore.getState().stopPolling();
  });
});

// ---------------------------------------------------------------------------
// Draft switch clears board state
// ---------------------------------------------------------------------------

function boardFixture(draftId: string): BoardData {
  return {
    picks: [
      {
        pickN: 1,
        seat: 1,
        cardName: `${draftId}-card`,
        oracleId: "x",
        colorIdentity: ["R"],
        manaCost: "{R}",
      },
    ],
    numSeats: 8,
    picksPerPlayer: 45,
    doublePickAfterRound: null,
    phase: "drafting",
    seatNames: { "1": "Alice" },
    bannedCards: [],
    redactedSeats: [],
  };
}

describe("draftStore — draft switch clears board", () => {
  beforeEach(() => {
    localStorage.clear();
    resetStore();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ unchanged: true }), { status: 200 })
    );
  });

  afterEach(() => {
    useDraftStore.getState().stopPolling();
    vi.restoreAllMocks();
  });

  it("drops the previous draft's board when the active draft changes", () => {
    useDraftStore.setState({ activeDraft: "draft-a" });
    useDraftStore.setState({
      board: boardFixture("draft-a"),
      draftStatus: {
        latestPickN: 5,
        nextSeat: 2,
        matchCount: 0,
      },
    });
    expect(useDraftStore.getState().board).not.toBeNull();

    useDraftStore.setState({ activeDraft: "draft-b" });

    // Consumers derive taken cards from board, and a deck rebuilt in this
    // window would put draft-a's cards in draft-b's seat.
    expect(useDraftStore.getState().board).toBeNull();
    expect(useDraftStore.getState().draftStatus).toBeNull();
  });
});
