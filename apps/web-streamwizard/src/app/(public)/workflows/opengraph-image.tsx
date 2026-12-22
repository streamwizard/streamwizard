import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "Workflow library – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Title lines mirror the page's H1.
export default function Image() {
  return renderOgImage({
    eyebrow: "Workflow library",
    title: ["Your stream reacts.", "You keep playing."],
    subline: "Twitch workflows made by other streamers. Copy one.",
  });
}
