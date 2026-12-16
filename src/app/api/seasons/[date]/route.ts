import { NextRequest, NextResponse } from "next/server";
import * as queries from "@/core/db/queries";
import { getClient } from "@/core/db/client";
import { NotFoundError } from "@/core/errors";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

/** Every pod in a season. `date` is a draft date (YYYY-MM-DD) or "latest". */
export const GET = withApiErrors(
  async (_request: NextRequest, { params }: { params: Promise<{ date: string }> }) => {
    const { date } = await params;
    const client = await getClient();
    const season = await queries.getSeason(client, date);
    if (!season) throw new NotFoundError("Season not found");

    return NextResponse.json(season, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60" },
    });
  },
  "[/api/seasons/[date]] Error:"
);
