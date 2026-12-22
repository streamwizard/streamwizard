import { headers } from "next/headers";
import type { PreviewShown } from "@repo/schemas/cms-preview-messages";
import { ContentArticle } from "@/components/public/cms/content-article";
import { editorOriginFor } from "@/lib/cms/admin-origin";
import { imageResolver } from "@/lib/cms/images";
import type { PreviewResult } from "@/lib/cms/preview";
import { isFramed } from "@/lib/cms/preview-page";
import { PreviewBar } from "./preview-bar";
import { PreviewBridge } from "./preview-bridge";
import { PreviewLinks } from "./preview-links";
import { PreviewScrollKeeper } from "./preview-scroll-keeper";

interface PreviewPostProps {
  token: string;
  view: "page" | "live";
  notice: string;
  post: Extract<PreviewResult, { state: "active" }>;
  shows: PreviewShown;
}

/** One version of a post, the way readers get it, behind a preview link. */
export async function PreviewPost({ token, view, notice, post, shows }: PreviewPostProps) {
  const requestHeaders = await headers();
  const host = (requestHeaders.get("host") ?? "streamwizard.org").replace(/:\d+$/, "");
  const editorOrigin = editorOriginFor(post.link.purpose);
  return (
    <>
      <PreviewBar token={token} view={view} notice={notice} framed={isFramed(requestHeaders)} />
      <ContentArticle
        data={post.article}
        resolveImage={imageResolver(post.assets)}
        parentHost={host}
        release={post.release}
      />
      <PreviewScrollKeeper contentId={view === "live" ? `${post.contentId}:live` : post.contentId} />
      <PreviewLinks />
      {editorOrigin && <PreviewBridge editorOrigin={editorOrigin} shows={shows} />}
    </>
  );
}
