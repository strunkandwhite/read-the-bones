import { NextRequest, NextResponse } from "next/server";
import * as queries from "@/core/db/queries";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

// Partners are dev-only tooling and disabled in production.
// Using an env check rather than trusting the client-supplied Host header, which
// can be spoofed and also appears in server/CDN logs when used for auth decisions.
const PARTNERS_ENABLED = process.env.NODE_ENV !== "production";

export const GET = withApiErrors(async (request: NextRequest) => {
  if (!PARTNERS_ENABLED) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const cardName = request.nextUrl.searchParams.get("card_name");
  if (!cardName) {
    return NextResponse.json({ error: "card_name is required" }, { status: 400 });
  }

  // No cache-control header: dev-only, always fresh (the query layer memoizes).
  return NextResponse.json({ partners: await queries.getPartners(cardName) });
}, "[/api/cards/partners] Error:");
