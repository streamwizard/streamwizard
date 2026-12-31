import { OG_CONTENT_TYPE, OG_SIZE, renderOgImage } from "@/lib/seo/og-image";

export const alt = "StreamWizard Live, an IRL streaming app for Android – StreamWizard";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

// Title lines mirror the page's H1.
export default function Image() {
  return renderOgImage({
    eyebrow: "StreamWizard Live, in development",
    title: ["Your signal drops.", "Your stream stays."],
    subline: "An Android app for IRL streams, over Wi-Fi and mobile data at once.",
  });
}
