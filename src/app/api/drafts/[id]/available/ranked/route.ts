import { NextRequest, NextResponse } from "next/server";
import * as queries from "@/core/db/queries";
import { intParam, requiredIntParam } from "@/app/api/_utils";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

// Timing fields (usual_range, gone_by_next_pick, overdue, timing_pick, horizon)
// are only available in non-production environments. Using an env check
// rather than trusting the client-supplied Host header, which can be spoofed
// and also appears in server/CDN logs when used for auth decisions.
const TIMING_ENABLED = process.env.NODE_ENV !== "production";

const LEGACY_SORT_VALUES = ["geomean_pick", "win_rate", "play_rate"] as const;
const TIMING_SORT_VALUES = ["gone_by_next_pick"] as const;
const ALL_SORT_VALUES = [...LEGACY_SORT_VALUES, ...TIMING_SORT_VALUES] as const;
type SortBy = (typeof ALL_SORT_VALUES)[number];

export const GET = withApiErrors(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const { searchParams } = request.nextUrl;
    const beforePickN = requiredIntParam(searchParams.get("before_pick_n"));
    if (beforePickN === null) {
      return NextResponse.json(
        { error: "before_pick_n is required and must be an integer" },
        { status: 400 }
      );
    }

    const seat = intParam(searchParams.get("seat"));
    if (seat !== undefined && seat < 1) {
      return NextResponse.json(
        { error: "seat must be a positive integer (1-indexed)" },
        { status: 400 }
      );
    }

    // Unrecognized legacy sort_by values silently fall through to undefined
    // rather than erroring. Only the timing sort value participates in
    // the production gating rule below.
    const rawSortBy = searchParams.get("sort_by");
    const sortBy =
      rawSortBy !== null && (ALL_SORT_VALUES as readonly string[]).includes(rawSortBy)
        ? (rawSortBy as SortBy)
        : undefined;

    const timingRequested = sortBy === "gone_by_next_pick" || seat !== undefined;
    if (timingRequested && !TIMING_ENABLED) {
      // Explicit rejection beats silently downgrading to a non-timing ranking.
      return NextResponse.json(
        { error: "timing fields are not available in production" },
        { status: 400 }
      );
    }

    const result = await queries.rankAvailableCards({
      draft_id: id,
      before_pick_n: beforePickN,
      color: searchParams.get("color") ?? undefined,
      type_contains: searchParams.get("type_contains") ?? undefined,
      deck_colors: searchParams.get("deck_colors") ?? undefined,
      limit: Math.max(1, Math.min(Number(searchParams.get("limit")) || 50, 1000)),
      sort_by: sortBy,
      seat,
      include_timing: (TIMING_ENABLED && timingRequested) || undefined,
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "public, s-maxage=60" },
    });
  },
  "[/api/drafts/[id]/available/ranked] Error:"
);
