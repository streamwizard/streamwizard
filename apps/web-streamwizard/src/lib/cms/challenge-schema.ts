import type { ChallengeRelease } from "@/lib/minecraft/releases";
import { LOADER_LABELS, type ChallengeView } from "./challenge";
import { articleMeta, shareImage, type PublishedRow } from "./published";

// Pure: a challenge page as a SoftwareApplication. The version and download
// link only appear once a release exists; before that the page is still the
// app's home, just without a build to point at.

const OPERATING_SYSTEMS: Record<ChallengeView["loader"], string> = {
  paper: "Paper or Purpur server (Windows, macOS, Linux)",
  fabric: "Fabric Loader (Windows, macOS, Linux)",
};

export function challengeSchema(
  row: PublishedRow,
  challenge: ChallengeView,
  release: ChallengeRelease | null,
  urls: { absoluteUrl: (path: string) => string; imageUrl: (key: string) => string },
): Record<string, unknown> {
  const meta = articleMeta(row, urls.absoluteUrl);
  const url = urls.absoluteUrl(meta.path);
  const image = shareImage(row);
  const minecraft = challenge.minecraftVersion ? `Minecraft ${challenge.minecraftVersion}` : "Minecraft";
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${url}#software`,
    name: row.title,
    description: row.summary?.trim() || meta.description,
    url,
    mainEntityOfPage: url,
    inLanguage: "en",
    applicationCategory: "GameApplication",
    applicationSubCategory: `${LOADER_LABELS[challenge.loader]} for ${minecraft}`,
    operatingSystem: OPERATING_SYSTEMS[challenge.loader],
    datePublished: row.first_published_at,
    dateModified: row.content_updated_at,
    ...(image ? { image: [urls.imageUrl(image.key)] } : {}),
    ...(challenge.gallery.length ? { screenshot: challenge.gallery.map((item) => item.src) } : {}),
    ...(release
      ? { softwareVersion: release.version, downloadUrl: release.jar.url, fileSize: `${release.jar.size}B` }
      : {}),
    ...(challenge.links.length ? { sameAs: challenge.links.map((link) => link.url) } : {}),
    isAccessibleForFree: true,
    license: "https://opensource.org/licenses/MIT",
    offers: { "@type": "Offer", price: "0", priceCurrency: "EUR", url },
    author: { "@id": urls.absoluteUrl("/#organization") },
    publisher: { "@id": urls.absoluteUrl("/#organization") },
    isPartOf: { "@id": urls.absoluteUrl("/#website") },
  };
}
