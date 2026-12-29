import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { PreviewBar } from "@/components/public/cms/preview/preview-bar";
import { PreviewBridge } from "@/components/public/cms/preview/preview-bridge";
import { PreviewLinks } from "@/components/public/cms/preview/preview-links";
import { PreviewScrollKeeper } from "@/components/public/cms/preview/preview-scroll-keeper";
import { PreviewStopped } from "@/components/public/cms/preview/preview-stopped";
import { SharingPreview } from "@/components/public/cms/preview/sharing-preview";
import { editorOriginFor } from "@/lib/cms/admin-origin";
import { cmsImageUrl } from "@/lib/cms/images";
import { loadSharing } from "@/lib/cms/preview";
import { notePreviewOpened } from "@/lib/cms/preview-opened";
import { isFramed, previewNotice } from "@/lib/cms/preview-page";
import { articleMeta, socialUpload } from "@/lib/cms/article-schema";
import { toCard } from "@/lib/cms/published";
import { absoluteUrl } from "@/lib/seo/seo";

// The same draft and the same rules as the page above it (../page.tsx): its
// card on the site, its share card and its search result.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Draft preview: shared and in lists",
  robots: { index: false, follow: false, nocache: true },
};

export default async function SharingPreviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const sharing = await loadSharing(token);
  if (sharing.state === "missing") notFound();
  if (sharing.state !== "active") return <PreviewStopped {...sharing} />;

  const requestHeaders = await headers();
  const userAgent = requestHeaders.get("user-agent");
  after(() => notePreviewOpened(sharing.link, userAgent));
  const editorOrigin = editorOriginFor(sharing.link.purpose);

  const { row, taxonomy } = sharing;
  const upload = socialUpload(row);
  return (
    <>
      <PreviewBar token={token} view="sharing" notice={previewNotice(sharing.live)} framed={isFramed(requestHeaders)} />
      <SharingPreview
        // The post has no address of its own yet, so its card opens the preview.
        card={{ ...toCard(row, taxonomy, cmsImageUrl), path: `/preview/${token}` }}
        meta={articleMeta(row, absoluteUrl)}
        // Another address per version: a refresh in place then loads the new one.
        image={`/preview/${token}/sharing/image?v=${sharing.lockVersion}`}
        unusableUpload={upload !== null && !upload.fits}
      />
      <PreviewScrollKeeper contentId={`${sharing.contentId}:sharing`} />
      <PreviewLinks />
      {editorOrigin && (
        <PreviewBridge editorOrigin={editorOrigin} shows={{ page: "draft", lockVersion: sharing.lockVersion }} />
      )}
    </>
  );
}
