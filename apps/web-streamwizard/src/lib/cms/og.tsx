import { ImageResponse } from "next/og";
import type { ContentType } from "@repo/cms";
import { OG_SIZE, renderOgImage } from "@/lib/seo/og-image";
import { cmsImageUrl } from "./images";
import { getPublishedPost } from "./public";
import { LOADER_LABELS, toChallengeSummary } from "./challenge";
import { DIFFICULTY_LABELS, shareImage } from "./published";
import { splitTitle } from "./split-title";

// The share card of one post, guide or challenge: the OG image uploaded for it, or else
// the site's card with the post's title. Satori can't draw WebP or GIF, so
// only a PNG or JPEG upload is used as is.

const DRAWABLE = new Set(["image/png", "image/jpeg"]);

export async function renderContentOgImage(type: ContentType, slug: string) {
  const row = await getPublishedPost(type, slug);
  if (!row) {
    return renderOgImage({ eyebrow: "StreamWizard", title: ["Nothing here.", "Try the blog or guides."], subline: "" });
  }

  const upload = row.og_image ? shareImage({ ...row, cover: null }) : null;
  if (upload && upload.mimeType && DRAWABLE.has(upload.mimeType)) {
    return new ImageResponse(
      // eslint-disable-next-line @next/next/no-img-element -- Satori draws plain <img>
      <img
        src={cmsImageUrl(upload.key)}
        alt=""
        width={OG_SIZE.width}
        height={OG_SIZE.height}
        style={{ objectFit: "cover" }}
      />,
      OG_SIZE,
    );
  }

  if (type === "challenge") {
    const challenge = toChallengeSummary(row.challenge);
    return renderOgImage({
      eyebrow: "Minecraft challenge",
      title: splitTitle(row.title),
      subline: challenge
        ? [LOADER_LABELS[challenge.loader], challenge.minecraftVersion && `Minecraft ${challenge.minecraftVersion}`]
            .filter(Boolean)
            .join(" · ")
        : "Free to download",
    });
  }

  const guide = type === "guide";
  const level =
    guide && row.difficulty && row.difficulty in DIFFICULTY_LABELS
      ? DIFFICULTY_LABELS[row.difficulty as keyof typeof DIFFICULTY_LABELS]
      : null;
  return renderOgImage({
    eyebrow: guide ? "Guide" : "Blog",
    title: splitTitle(row.title),
    subline: [level, `${row.reading_time_minutes} min read`].filter(Boolean).join(" · "),
  });
}
