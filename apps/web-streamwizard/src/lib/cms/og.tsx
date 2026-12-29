import { ImageResponse } from "next/og";
import { CONTENT_TYPES, asContentType, type ContentType } from "@repo/cms";
import { OG_SIZE, renderOgImage } from "@/lib/seo/og-image";
import { refuseShareImage } from "@/lib/seo/share-image-limit";
import { cmsImageUrl } from "./images";
import { findAuthor } from "./author-page";
import { findCategory } from "./category-page";
import { getPublicTaxonomy, getPublishedPost } from "./public";
import { LOADER_LABELS, toChallengeSummary } from "./challenge";
import { socialUpload } from "./article-schema";
import { DIFFICULTY_LABELS, type PublishedRow } from "./published";
import { shortDescription } from "./post-list";
import { splitTitle } from "./split-title";

// The share card of one post, guide or challenge: the OG image uploaded for it, or else
// the site's card with the post's title. Only a type fitsShareCard() allows is
// used as is; the CMS warns about the others. A draft's card, on the preview's
// sharing page, is drawn by the same code.

export async function renderContentOgImage(type: ContentType, slug: string) {
  const refusal = await refuseShareImage();
  if (refusal) return refusal;
  const row = await getPublishedPost(type, slug);
  return row ? drawShareCard(row) : nothingHere();
}

const LISTS_POSTS = "Posts and guides on StreamWizard";

export async function renderAuthorOgImage(slug: string) {
  const refusal = await refuseShareImage();
  if (refusal) return refusal;
  const author = findAuthor(await getPublicTaxonomy(), slug);
  if (!author) return nothingHere();
  return renderOgImage({
    eyebrow: "Author",
    title: splitTitle(author.name),
    subline: author.roleTitle ?? LISTS_POSTS,
  });
}

export async function renderCategoryOgImage(slug: string) {
  const refusal = await refuseShareImage();
  if (refusal) return refusal;
  const category = findCategory(await getPublicTaxonomy(), slug);
  if (!category) return nothingHere();
  return renderOgImage({
    eyebrow: "Category",
    title: splitTitle(category.name),
    subline: category.description ? shortDescription(category.description) : LISTS_POSTS,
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
        style={{ objectFit: "cover", objectPosition: upload.position }}
      />,
      OG_SIZE,
    );
  }

  const { badge, hasSections, hasChallengeBlocks } = CONTENT_TYPES[asContentType(row.type)];
  if (hasChallengeBlocks) {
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

  const level =
    hasSections && row.difficulty && row.difficulty in DIFFICULTY_LABELS
      ? DIFFICULTY_LABELS[row.difficulty as keyof typeof DIFFICULTY_LABELS]
      : null;
  return renderOgImage({
    eyebrow: badge,
    title: splitTitle(row.title),
    subline: [level, `${row.reading_time_minutes} min read`].filter(Boolean).join(" · "),
  });
}
