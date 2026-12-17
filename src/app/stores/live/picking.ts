/**
 * Match action module: reportMatch and deleteMatch.
 */
import {
  useDraftStore,
  mergePendingMatch,
  type MatchRecord,
  type PendingMatchMutation,
} from "../draftStore";
import type { GetState } from "../liveStore";

// ---------------------------------------------------------------------------
// makeReportMatch — POST match result, then refresh standings
// ---------------------------------------------------------------------------

export interface MatchReportParams {
  opponentSeat: number;
  wins: number;
  losses: number;
}

/**
 * Builds the canonical match record for a report, using the same seat
 * normalization as the /match route (seat1 < seat2).
 */
function toMatchRecord(
  mySeat: number,
  { opponentSeat, wins, losses }: MatchReportParams
): MatchRecord {
  const seat1 = Math.min(mySeat, opponentSeat);
  const seat2 = Math.max(mySeat, opponentSeat);
  return {
    seat1,
    seat2,
    seat1Wins: mySeat === seat1 ? wins : losses,
    seat2Wins: mySeat === seat2 ? wins : losses,
  };
}

/**
 * Shared machinery for the two match mutations. The change is merged into
 * standingsMatches (as pendingMatch) before the request so the matrix shows it
 * continuously; on failure the overlay is reverted via a refetch. Token
 * plumbing follows the same pattern as the float mutations — seatToken from
 * get(), activeDraft from draftStore.
 *
 * On success, this function deliberately does NOT clear pendingMatch itself.
 * A standings response can predate the mutation that just succeeded (a stale
 * CDN-cached body, or a concurrent poll fetch that started before this request
 * landed and resolves after it), so clearing the overlay here could momentarily
 * show pre-mutation data. Instead fetchStandings owns clearing pendingMatch,
 * and only once a response actually reflects this mutation.
 *
 * Returns an error message string on failure, or null on success.
 */
async function sendMatchMutation(
  get: GetState,
  method: "POST" | "DELETE",
  body: Record<string, unknown>,
  buildPending: (mySeat: number) => PendingMatchMutation
): Promise<string | null> {
  const { seatToken, mySeat } = get();
  const activeDraft = useDraftStore.getState().activeDraft;
  if (!seatToken || !activeDraft) return "Not authenticated";

  const pending = mySeat !== null ? buildPending(mySeat) : null;
  if (pending) {
    useDraftStore.setState((s) => ({
      pendingMatch: pending,
      standingsMatches: mergePendingMatch(s.standingsMatches, pending),
    }));
  }

  const revertOptimistic = async (): Promise<void> => {
    if (!pending) return;
    useDraftStore.setState({ pendingMatch: null });
    await useDraftStore.getState().fetchStandings();
  };

  try {
    const res = await fetch(`/api/drafts/${activeDraft}/match`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Seat-Token": seatToken,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: "Request failed" }));
      await revertOptimistic();
      return (data.error as string | undefined) ?? `HTTP ${res.status}`;
    }

    await useDraftStore.getState().fetchStandings();
    return null;
  } catch (err) {
    await revertOptimistic();
    return err instanceof Error ? err.message : "Unknown error";
  }
}

/** Reports (or corrects) a match result via POST /api/drafts/[id]/match. */
export function makeReportMatch(get: GetState) {
  return (params: MatchReportParams): Promise<string | null> =>
    sendMatchMutation(
      get,
      "POST",
      {
        opponent_seat: params.opponentSeat,
        wins: params.wins,
        losses: params.losses,
      },
      (mySeat) => ({ kind: "report", record: toMatchRecord(mySeat, params) })
    );
}

/** Deletes a reported match result via DELETE /api/drafts/[id]/match. */
export function makeDeleteMatch(get: GetState) {
  return (opponentSeat: number): Promise<string | null> =>
    sendMatchMutation(get, "DELETE", { opponent_seat: opponentSeat }, (mySeat) => ({
      kind: "delete",
      seat1: Math.min(mySeat, opponentSeat),
      seat2: Math.max(mySeat, opponentSeat),
    }));
}
