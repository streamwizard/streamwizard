import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "Twitch viewer queue – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Title lines mirror the page's H1.
export default function Image() {
  return renderOgImage({
    eyebrow: "Viewer queue",
    title: ["Next four.", "No arguing."],
    subline: "Viewers type !join. You take the next group with one button.",
  });
}
