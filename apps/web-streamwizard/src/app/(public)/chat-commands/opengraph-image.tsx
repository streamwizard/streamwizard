import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "Custom Twitch chat commands and timers – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Title lines mirror the page's H1.
export default function Image() {
  return renderOgImage({
    eyebrow: "Chat commands",
    title: ["Chat asks.", "You don't have to answer."],
    subline: "Your own commands, timers and quotes for your Twitch chat.",
  });
}
