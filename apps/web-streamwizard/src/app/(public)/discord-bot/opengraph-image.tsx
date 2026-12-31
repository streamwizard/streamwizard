import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "Discord bot for Twitch streamers – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Title lines mirror the page's H1.
export default function Image() {
  return renderOgImage({
    eyebrow: "Discord bot, invite only",
    title: ["You go live.", "Your Discord knows."],
    subline: "Go-live posts, recaps, clips and Twitch roles in your own server.",
  });
}
