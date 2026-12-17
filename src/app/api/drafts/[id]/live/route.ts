import { NextRequest, NextResponse } from "next/server";
import { getClient } from "@/core/db/client";
import { getNextPick } from "@/core/snakeDraft";
import { getLiveStateSig, getRecentPicks, getPicksWithCardDetails } from "@/core/db/queries/picks";
import { getSeatDisplayNames } from "@/core/db/queries/seatNames";
import { getMatchCount } from "@/core/db/queries/matches";
import { getDraftMeta } from "@/core/db/queries/drafts";
import { getOptedOutSeats } from "@/core/db/queries/helpers";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

export const GET = withApiErrors(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id: draftId } = await params;
    const client = await getClient();

    // --- Change short-circuit ---
    // Client sends ?since=<latestPickN>&sig=<metaSig> from its last successful response.
    // We run getLiveStateSig (cheap queries) to check if anything changed. If the
    // pick number and sig are both identical, return {unchanged:true} without running
    // the heavy board queries.
    const url = new URL(request.url);
    const sinceParam = url.searchParams.get("since");
    const sigParam = url.searchParams.get("sig");

    const { latestPickN: currentPickN, sig: currentSig } = await getLiveStateSig(client, draftId);

    // If getLiveStateSig found no draft (sig would be "||"), the draft-not-found check
    // below (via getDraftMeta) will still handle it correctly.
    if (
      sinceParam !== null &&
      sigParam !== null &&
      Number(sinceParam) === currentPickN &&
      sigParam === currentSig
    ) {
      return NextResponse.json({ unchanged: true }, { headers: { "Cache-Control": "no-cache" } });
    }

    const meta = await getDraftMeta(client, draftId);
    if (!meta) {
      return NextResponse.json({ error: "Draft not found" }, { status: 404 });
    }

    const { phase, numSeats, picksPerPlayer } = meta;
    // Use display names (original casing) for the API response
    const bannedCards = meta.bannedCardsDisplay;

    // Opt-outs no longer gate the pick queries (redaction now happens at ingest
    // time), but the seat list still drives the pod sheet's [REDACTED] cells.
    // It has no dependency on the other reads below, so it joins their Promise.all.
    const [optedOutSeats, recentPicks, seatNames, matchCount, picks] = await Promise.all([
      getOptedOutSeats(client, draftId),
      getRecentPicks(client, draftId, 10),
      getSeatDisplayNames(client, draftId),
      getMatchCount(client, draftId),
      getPicksWithCardDetails(client, draftId),
    ]);

    const next = picksPerPlayer
      ? getNextPick(currentPickN, numSeats, picksPerPlayer, meta.doublePickAfterRound)
      : null;
    const totalMatches = (numSeats * (numSeats - 1)) / 2;

    return NextResponse.json(
      {
        phase,
        numSeats,
        picksPerPlayer,
        doublePickAfterRound: meta.doublePickAfterRound,
        latestPickN: currentPickN,
        nextSeat: next?.seat ?? null,
        recentPicks,
        seatNames,
        matchCount,
        totalMatches,
        picks,
        bannedCards,
        // Seat-level flag for the pod sheet: cells for opted-out seats render
        // "[REDACTED]" structurally (from draft metadata) rather than from a pick
        // row, since no pick row exists for these seats. Always present, [] when
        // nothing is redacted. Not part of getLiveStateSig's sig: because this
        // field isn't in the signature, an opt-out recorded mid-draft does not
        // change the sig, so a polling client keeps short-circuiting and does not
        // see the new redactedSeats until some other change (a pick, a seat-name
        // change, a phase change) breaks the short-circuit for an unrelated reason.
        redactedSeats: [...optedOutSeats].sort((a, b) => a - b),
        // Client echoes latestPickN + sig back on subsequent polls for the change short-circuit.
        // Including sig in the response avoids the client having to recompute the server's
        // SQL-derived seat-names string.
        liveSig: currentSig,
      },
      { headers: { "Cache-Control": "no-cache" } }
    );
  },
  "[/api/drafts/[id]/live] Error:"
);
