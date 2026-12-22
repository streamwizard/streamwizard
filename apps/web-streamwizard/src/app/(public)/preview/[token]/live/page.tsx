import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PreviewPost } from "@/components/public/cms/preview/preview-post";
import { PreviewStopped } from "@/components/public/cms/preview/preview-stopped";
import { loadLive } from "@/lib/cms/preview";
import { LIVE_NOTICE } from "@/lib/cms/preview-page";

// The published version of a post, for the editor to show next to its draft.
// The post's own page can't be shown in a frame. Like the draft preview it's
// never indexed, cached or tracked.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live version",
  robots: { index: false, follow: false, nocache: true },
};

export default async function LivePreviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const live = await loadLive(token);
  if (live.state === "missing") notFound();
  if (live.state !== "active") return <PreviewStopped {...live} />;

  return <PreviewPost token={token} view="live" notice={LIVE_NOTICE} post={live} shows={{ page: "live" }} />;
}
