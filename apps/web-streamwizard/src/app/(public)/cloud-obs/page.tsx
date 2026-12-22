import type { Metadata } from "next";
import { absoluteUrl, breadcrumbSchema, faqPageSchema } from "@/lib/seo/seo";
import { JsonLd } from "@/components/public/seo/json-ld";
import { CloudObsShowcase } from "@/components/public/home/obs/cloud-obs-showcase";
import { IngestSection } from "@/components/public/cloud-obs/ingest-section";
import { AutoSwitcherSection } from "@/components/public/cloud-obs/switcher/auto-switcher-section";
import { SwitcherPresetsSection } from "@/components/public/cloud-obs/switcher/switcher-presets-section";
import { ChatNoticesSection } from "@/components/public/cloud-obs/chat/chat-notices-section";
import { DeckSection } from "@/components/public/cloud-obs/deck/deck-section";
import { SwitcherDemoProvider } from "@/components/public/cloud-obs/switcher/switcher-demo-store";
import { IrlOverlaysSection } from "@/components/public/cloud-obs/irl-overlays-section";
import { CloudObsFaqSection, CLOUD_OBS_FAQ_ITEMS } from "@/components/public/cloud-obs/cloud-obs-faq-section";
import { BetaNote } from "@/components/public/cloud-obs/beta-note";
import { IrlGuidesSection } from "@/components/public/cloud-obs/irl-guides-section";
import { FinalCta } from "@/components/public/home/final-cta";
import { FeatureTrustStrip } from "@/components/public/common/feature-trust-strip";

/*
 * Cloud OBS for IRL streamers. The showcase is the summary, shared with the
 * landing page; everything after it is the detail that page has no room for:
 * the ingest server, the auto switcher and how it decides, the places with
 * their actual numbers, chat notices, the deck, and the FAQ.
 *
 * The three switcher sections share one demo through SwitcherDemoProvider: the
 * place table and the deck mock retune the walk in the demo frame, and the chat feed
 * shows the messages that walk produced. Keeping them under one provider is
 * what makes the numbers on the page the same numbers throughout.
 */
export const metadata: Metadata = {
  title: "Cloud OBS for IRL streaming",
  description:
    "OBS for your channel in the cloud, run from your phone. SRT and SRTLA ingest, and an auto switcher that covers for your connection. Stream IRL without a PC.",
  alternates: { canonical: absoluteUrl("/cloud-obs") },
};

export default function CloudObsPage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Cloud OBS", "/cloud-obs")} />
      <JsonLd schema={faqPageSchema(CLOUD_OBS_FAQ_ITEMS)} />
      <section className="pt-16 md:pt-20">
        <div className="container mx-auto px-4">
          <div className="mx-auto max-w-3xl text-center">
            <p className="font-mono text-xs tracking-widest text-purple-300 uppercase">Cloud OBS</p>
            <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl md:text-6xl">
              Your OBS, in the cloud. <br /> Your phone runs it.
            </h1>
            <p className="mx-auto mt-6 max-w-2xl text-lg text-muted-foreground sm:text-xl">
              Built for IRL streamers. A dedicated OBS for your channel, an ingest that speaks SRT and SRTLA, and an
              auto switcher that covers for your connection before chat notices.
            </p>
          </div>
        </div>
      </section>

      <CloudObsShowcase showProductLink={false} showHeader={false} />
      <IngestSection />

      <SwitcherDemoProvider>
        <AutoSwitcherSection />
        <SwitcherPresetsSection />
        <ChatNoticesSection />
      </SwitcherDemoProvider>

      <DeckSection />
      <IrlOverlaysSection />
      <CloudObsFaqSection />
      <BetaNote />
      <IrlGuidesSection />
      <FeatureTrustStrip path="/cloud-obs" />
      <FinalCta />
    </div>
  );
}
