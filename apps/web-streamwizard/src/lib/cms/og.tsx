import { ImageResponse } from "next/og";
import type { ContentType } from "@repo/cms";
import { OG_SIZE, renderOgImage } from "@/lib/seo/og-image";
import { cmsImageUrl } from "./images";
import { findAuthor } from "./author-page";
import { getPublicTaxonomy, getPublishedPost } from "./public";
import { LOADER_LABELS, toChallengeSummary } from "./challenge";
import { DIFFICULTY_LABELS, socialUpload, type PublishedRow } from "./published";
import { splitTitle } from "./split-title";

// The share card of one post, guide or challenge: the OG image uploaded for it, or else
// the site's card with the post's title. Only a type fitsShareCard() allows is
// used as is; the CMS warns about the others. A draft's card, on the preview's
// sharing page, is drawn by the same code.

export async function renderContentOgImage(type: ContentType, slug: string) {
  const row = await getPublishedPost(type, slug);
  return row ? drawShareCard(row) : nothingHere();
}

export async function renderAuthorOgImage(slug: string) {
  const author = findAuthor(await getPublicTaxonomy(), slug);
  if (!author) return nothingHere();
  return renderOgImage({
    eyebrow: "Author",
    title: splitTitle(author.name),
    subline: author.roleTitle ?? "Posts and guides on StreamWizard",
  });
}

function nothingHere() {
  return renderOgImage({ eyebrow: "StreamWizard", title: ["Nothing here.", "Try the blog or guides."], subline: "" });
}

export async function drawShareCard(row: PublishedRow) {
  const upload = socialUpload(row);
  if (upload?.fits) {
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

  if (row.type === "challenge") {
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

  const guide = row.type === "guide";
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
