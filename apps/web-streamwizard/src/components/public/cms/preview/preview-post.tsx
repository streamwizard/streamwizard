import { headers } from "next/headers";
import type { PreviewShown } from "@repo/schemas/cms-preview-messages";
import { ContentArticle } from "@/components/public/cms/content-article";
import { editorOriginFor } from "@/lib/cms/admin-origin";
import { imageResolver } from "@/lib/cms/images";
import type { PreviewResult } from "@/lib/cms/preview";
import { forEditorPane, isFramed } from "@/lib/cms/preview-page";
import { PreviewBar } from "./preview-bar";
import { PreviewBridge } from "./preview-bridge";
import { PreviewLinks } from "./preview-links";
import { PreviewScrollKeeper } from "./preview-scroll-keeper";

// The block the cursor is in, and the one a click would take it to. A video
// takes the click itself.
const PLACES =
  "contents [&_[data-place]]:cursor-pointer [&_[data-place]]:rounded-sm [&_[data-place]]:outline-offset-4 " +
  "[&_[data-place]:not(:has(iframe)):hover]:outline-1 [&_[data-place]:hover]:outline-foreground/20 " +
  "[&_[data-place-current]]:outline-2 [&_[data-place-current]]:outline-[var(--color-three)]/60";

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
  const places = editorOrigin !== null && forEditorPane(requestHeaders);
  const article = (
    <ContentArticle
      data={post.article}
      resolveImage={imageResolver(post.assets)}
      parentHost={host}
      release={post.release}
      places={places}
    />
  );
  return (
    <>
      <PreviewBar token={token} view={view} notice={notice} framed={isFramed(requestHeaders)} />
      {places ? <div className={PLACES}>{article}</div> : article}
      <PreviewScrollKeeper contentId={view === "live" ? `${post.contentId}:live` : post.contentId} />
      <PreviewLinks />
      {editorOrigin && <PreviewBridge editorOrigin={editorOrigin} shows={shows} />}
    </>
  );
}
