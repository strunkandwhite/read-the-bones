import { NextRequest, NextResponse } from "next/server";
import { getClient } from "@/core/db/client";
import { authenticateSeat } from "@/core/tokenAuth";
import { updateDisplayName } from "@/core/db/queries/seatTokens";
import { withApiErrors } from "@/app/api/_lib/withApiErrors";

export const PUT = withApiErrors(
  async (request: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id: draftId } = await params;
    const client = await getClient();
    const { seat, displayName: currentName } = await authenticateSeat(client, request, draftId);

    const body = await request.json();

    if (
      body.display_name !== undefined &&
      body.display_name !== null &&
      typeof body.display_name !== "string"
    ) {
      return NextResponse.json({ error: "display_name must be a string" }, { status: 400 });
    }

    if (
      body.display_name !== undefined &&
      typeof body.display_name === "string" &&
      body.display_name.length > 50
    ) {
      return NextResponse.json(
        { error: "display_name must be 50 characters or fewer" },
        { status: 400 }
      );
    }

    if (body.display_name === undefined) {
      return NextResponse.json({ seat, displayName: currentName });
    }

    const displayName: string | null = body.display_name || null;
    await updateDisplayName(client, draftId, seat, displayName);
    return NextResponse.json({ seat, displayName });
  },
  "[/api/drafts/[id]/seat-settings] Error:"
);
