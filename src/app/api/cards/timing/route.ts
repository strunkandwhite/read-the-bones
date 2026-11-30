import { NextResponse } from "next/server";
import * as queries from "@/core/db/queries";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

// The timing table is dev-only tooling and disabled in production.
// Using an env check rather than trusting the client-supplied Host header, which
// can be spoofed and also appears in server/CDN logs when used for auth decisions.
const TIMING_ENABLED = process.env.NODE_ENV !== "production";

export const GET = withApiErrors(async () => {
  if (!TIMING_ENABLED) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // No cache-control header: dev-only, always fresh (the query layer memoizes).
  return NextResponse.json(await queries.getTimingTable());
}, "[/api/cards/timing] Error:");
