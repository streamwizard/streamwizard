import { NextRequest, NextResponse } from "next/server";
import { getClipDownloadUrl } from "@/server/twitch/clip-download";
import { createClient } from "@repo/supabase/next/server";
import { reportError } from "@repo/sentry";
import { track } from "@/lib/tracking/track";
import { twitchClipIdSchema } from "@repo/schemas/ids";
import { z } from "zod";

// The client also sends broadcaster_id; it is dropped. The channel is looked
// up on the server from the clip id and the signed-in user.
const bodySchema = z.object({
  clipId: twitchClipIdSchema,
  layout: z.enum(["landscape", "portrait"]),
});

export async function POST(request: NextRequest) {
  try {
    // Authenticate the user
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    
    if (authError || !user) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      );
    }
    
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Missing or invalid clipId or layout" },
        { status: 400 }
      );
    }
    const { clipId, layout } = parsed.data;

    // Get the download URL
    const urlResult = await getClipDownloadUrl(clipId, user.id);
    if (!urlResult.success || !urlResult.data) {
      return NextResponse.json(
        { error: urlResult.message },
        { status: 400 }
      );
    }

    const downloadUrl = layout === "landscape" 
      ? urlResult.data.data[0].landscape_download_url 
      : urlResult.data.data[0].portrait_download_url;

    if (!downloadUrl) {
      return NextResponse.json(
        { error: `No ${layout} download URL available` },
        { status: 404 }
      );
    }

    // Stream video from Twitch CDN (supports range-based streaming)
    const forwardHeaders: Record<string, string> = {};
    const range = request.headers.get("range");
    if (range) {
      forwardHeaders["Range"] = range;
    }
    // A ranged request is a player seeking through the same file, not
    // another download.
    if (!range) {
      await track("clip_downloaded", { orientation: layout }, user);
    }

    const videoResponse = await fetch(downloadUrl, {
      headers: forwardHeaders,
    });
    
    if (!videoResponse.ok) {
      return NextResponse.json(
        { error: "Failed to fetch video from Twitch" },
        { status: videoResponse.status }
      );
    }

    const responseHeaders: Record<string, string> = {
      "Content-Type": videoResponse.headers.get("content-type") ?? "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Disposition": `attachment; filename="clip-${layout}.mp4"`,
    };

    const contentLength = videoResponse.headers.get("content-length");
    if (contentLength) responseHeaders["Content-Length"] = contentLength;

    const contentRange = videoResponse.headers.get("content-range");
    if (contentRange) responseHeaders["Content-Range"] = contentRange;

    // Return a streamed response instead of buffering the whole file first.
    return new NextResponse(videoResponse.body, {
      status: videoResponse.status,
      headers: responseHeaders,
    });
  } catch (error) {
    reportError(error, "api/twitch/download-clip");
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

