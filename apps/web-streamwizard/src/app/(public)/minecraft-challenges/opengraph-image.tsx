import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "Minecraft challenges – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Lines mirror the page's H1 and description (components/public/cms/content-index.tsx).
export default function Image() {
  return renderOgImage({
    eyebrow: "Minecraft challenges",
    title: ["Minecraft challenges", "that fight back."],
    subline: "Free Paper plugins and Fabric mods that twist the rules of Minecraft.",
  });
}
