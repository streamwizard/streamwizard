import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { PreviewPost } from "@/components/public/cms/preview/preview-post";
import { PreviewStopped } from "@/components/public/cms/preview/preview-stopped";
import { loadPreview } from "@/lib/cms/preview";
import { notePreviewOpened } from "@/lib/cms/preview-opened";
import { previewNotice } from "@/lib/cms/preview-page";

// A draft blog post, guide or challenge, for whoever has the link. Never indexed, never
// cached, never tracked (PostHog drops events here; see @repo/posthog scrub),
// and the token stays out of Referer headers (next.config.ts).

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Draft preview",
  robots: { index: false, follow: false, nocache: true },
};

export default async function PreviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const preview = await loadPreview(token);
  if (preview.state === "missing") notFound();
  if (preview.state !== "active") return <PreviewStopped {...preview} />;

  const userAgent = (await headers()).get("user-agent");
  after(() => notePreviewOpened(preview.link, userAgent));

  return (
    <PreviewPost
      token={token}
      view="page"
      notice={previewNotice(preview.live)}
      post={preview}
      shows={{ page: "draft", lockVersion: preview.lockVersion }}
    />
  );
}
