import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { ContentArticle } from "@/components/public/cms/content-article";
import { PreviewBar } from "@/components/public/cms/preview/preview-bar";
import { PreviewBridge } from "@/components/public/cms/preview/preview-bridge";
import { PreviewLinks } from "@/components/public/cms/preview/preview-links";
import { PreviewScrollKeeper } from "@/components/public/cms/preview/preview-scroll-keeper";
import { PreviewStopped } from "@/components/public/cms/preview/preview-stopped";
import { editorOriginFor } from "@/lib/cms/admin-origin";
import { imageResolver } from "@/lib/cms/images";
import { loadPreview } from "@/lib/cms/preview";
import { notePreviewOpened } from "@/lib/cms/preview-opened";
import { isFramed } from "@/lib/cms/preview-page";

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

  const requestHeaders = await headers();
  const userAgent = requestHeaders.get("user-agent");
  after(() => notePreviewOpened(preview.link, userAgent));
  const editorOrigin = editorOriginFor(preview.link.purpose);

  const host = (requestHeaders.get("host") ?? "streamwizard.org").replace(/:\d+$/, "");
  return (
    <>
      <PreviewBar token={token} view="page" live={preview.live} framed={isFramed(requestHeaders)} />
      <ContentArticle
        data={preview.article}
        resolveImage={imageResolver(preview.assets)}
        parentHost={host}
        release={preview.release}
      />
      <PreviewScrollKeeper contentId={preview.contentId} />
      <PreviewLinks />
      {editorOrigin && (
        <PreviewBridge editorOrigin={editorOrigin} shows={{ page: "draft", lockVersion: preview.lockVersion }} />
      )}
    </>
  );
}
