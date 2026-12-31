import { FeatureSection } from "@/components/public/common/feature-section";
import { Reveal } from "@/components/public/common/reveal";
import { FaqAccordion, type FaqItem } from "@/components/public/home/faq-accordion";

/** A product page's questions. The same items feed the page's FAQPage JSON-LD, so each answer stands on its own. */
export function PageFaq({ section, title, items }: { section: string; title: string; items: readonly FaqItem[] }) {
  return (
    <FeatureSection section={section} eyebrow="FAQ" title={title}>
      <Reveal>
        <div className="mx-auto max-w-3xl">
          <FaqAccordion items={items} />
        </div>
      </Reveal>
    </FeatureSection>
  );
}
