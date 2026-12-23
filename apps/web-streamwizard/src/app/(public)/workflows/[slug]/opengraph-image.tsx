import { splitTitle } from "@/lib/cms/split-title";
import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";
import { refuseShareImage } from "@/lib/seo/share-image-limit";
import { loadLibraryPage } from "@/lib/workflows/library";
import { sharedSlugSchema } from "@/schemas/workflows";

export const alt = "A Twitch workflow on StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const refusal = await refuseShareImage();
  if (refusal) return refusal;
  const slug = sharedSlugSchema.safeParse((await params).slug);
  const workflow = slug.success ? await loadLibraryPage(slug.data) : null;
  if (!workflow) return renderOgImage({ eyebrow: "Workflow library", title: ["Nothing here.", "Try the library."], subline: "" });
  return renderOgImage({
    eyebrow: "Workflow library",
    title: splitTitle(workflow.name),
    subline: workflow.maker ? `Made by ${workflow.maker}. Copy it and make it yours.` : "Copy it and make it yours.",
  });
}
