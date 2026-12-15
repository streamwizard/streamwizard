import { SectionView } from "@/components/public/analytics/section-view";
import { TrackedLink } from "@/components/shared/tracked-link";

/*
 * The IRL guides, linked from the page that sells IRL. Search Console showed
 * the guides were crawled but never ranked; a link from a product page tells
 * Google they belong to this topic, and a visitor still weighing SRT against
 * SRTLA gets the long answer. A renamed guide keeps working: old slugs
 * redirect (components/public/cms/content-detail.tsx).
 */
const GUIDES = [
  { slug: "srt-vs-srtla-vs-rtmp", title: "SRT vs SRTLA vs RTMP for IRL streaming on Twitch" },
  { slug: "keep-irl-stream-live-when-signal-drops", title: "Keep your IRL stream live when your phone loses signal" },
  { slug: "irl-streaming-mobile-data-usage", title: "How much data does IRL streaming use per hour?" },
] as const;

export function IrlGuidesSection() {
  return (
    <section className="pt-8">
      <SectionView section="irl_guides" className="container mx-auto px-4">
        <div className="mx-auto max-w-2xl rounded-2xl border border-white/[0.08] bg-white/[0.03] p-6 sm:p-8">
          <p className="text-center font-mono text-xs tracking-widest text-purple-300 uppercase">IRL guides</p>
          <ul className="mt-4 space-y-3">
            {GUIDES.map(({ slug, title }) => (
              <li key={slug}>
                <TrackedLink
                  href={`/guides/${slug}`}
                  cta={`guide_${slug}`}
                  section="irl_guides"
                  className="text-sm text-purple-300 transition-colors hover:text-purple-200"
                >
                  {title}
                </TrackedLink>
              </li>
            ))}
          </ul>
        </div>
      </SectionView>
    </section>
  );
}
