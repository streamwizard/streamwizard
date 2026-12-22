import { renderContentOgImage } from "@/lib/cms/og";
import { OG_CONTENT_TYPE, OG_SIZE } from "@/lib/seo/og-image";

export const alt = "A Minecraft challenge by StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return renderContentOgImage("challenge", slug);
}
