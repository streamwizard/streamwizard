import { getClipDownloadUrl } from "@/server/twitch/clip-download";
import { createClient } from "@repo/supabase/next/server";
import { NextRequest, NextResponse } from "next/server";
import { reportError } from "@repo/sentry";
import { twitchClipIdSchema } from "@repo/schemas/ids";
import { z } from "zod";

const bodySchema = z.object({ clipId: twitchClipIdSchema });

export async function POST(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Missing or invalid clipId" },
        { status: 400 }
      );
    }
    const { clipId } = parsed.data;

    const result = await getClipDownloadUrl(clipId, user.id);

    if (!result.success || !result.data?.data?.[0]) {
      return NextResponse.json(
        { error: result.message },
        { status: 400 }
      );
    }

    const clip = result.data.data[0];

    return NextResponse.json({
      landscape_url: clip.landscape_download_url,
      portrait_url: clip.portrait_download_url,
    });
  } catch (error) {
    reportError(error, "api/overlays/preview");
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
