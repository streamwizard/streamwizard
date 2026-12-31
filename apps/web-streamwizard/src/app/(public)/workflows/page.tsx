import type { Metadata } from "next";
import { FactGrid } from "@/components/public/common/fact-grid";
import { FeatureSection } from "@/components/public/common/feature-section";
import { FeatureTrustStrip } from "@/components/public/common/feature-trust-strip";
import { FootageCredit } from "@/components/public/common/footage-credit";
import { HeroActions } from "@/components/public/common/hero-actions";
import { PageFaq } from "@/components/public/common/page-faq";
import { PageHero } from "@/components/public/common/page-hero";
import { SplitSection } from "@/components/public/common/split-section";
import { FinalCta } from "@/components/public/home/final-cta";
import { JsonLd } from "@/components/public/seo/json-ld";
import { ReadyMadeSection } from "@/components/public/workflows/ready-made-section";
import { RunHistoryDemo } from "@/components/public/workflows/run-history-demo";
import { WorkflowDemo } from "@/components/public/workflows/workflow-demo";
import { WORKFLOWS_FAQ } from "@/components/public/workflows/workflows-faq";
import { WorkflowSketch } from "@/components/public/workflows/workflow-sketch";
import { LibraryCards } from "@/components/workflows/library/library-cards";
import { workflowLibraryLink } from "@/lib/constant";
import { env } from "@/lib/env";
import { absoluteUrl, breadcrumbSchema, faqPageSchema, softwareApplicationSchema, workflowLibrarySchema } from "@/lib/seo/seo";
import { loadLibrary } from "@/lib/workflows/library";

/*
 * Workflows: something to press first, then how it works, then the library of
 * workflows streamers share. The library is on this page and not on one of its
 * own, because `/workflows/<name>` hangs under it.
 */
export const metadata: Metadata = {
  title: "Twitch automation with workflows",
  description:
    "Thank raiders, count deaths and play clips by themselves. Build Twitch workflows without code, or start from a ready-made one. Nothing to install, free to use.",
  alternates: { canonical: absoluteUrl(workflowLibraryLink) },
};

const LIMITS = [
  { value: "5", label: "workflows. Ready-made commands don't count" },
  { value: "20", label: "steps in each one" },
  { value: "30", label: "runs a minute" },
  { value: "7 days", label: "of history" },
] as const;

export default async function PublicWorkflowsPage() {
  const workflows = await loadLibrary();
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Workflows", workflowLibraryLink)} />
      <JsonLd schema={softwareApplicationSchema()} />
      <JsonLd schema={faqPageSchema(WORKFLOWS_FAQ)} />
      {workflows.length > 0 && <JsonLd schema={workflowLibrarySchema(workflows)} />}

      <PageHero
        eyebrow="Workflows"
        eyebrowClassName="text-purple-300"
        title={
          <>
            Your stream reacts. <br /> You keep playing.
          </>
        }
        lede="A workflow does the thing you keep forgetting mid-game: thank the raider, count the death, play the clip. It runs on our servers, not on your PC."
      />
      <HeroActions
        main={{ redirect: "/dashboard/workflows", source: "workflows_hero" }}
        second={{ label: "See the ready-made ones", href: "#ready-made", cta: "ready_made" }}
      />

      <div className="container mx-auto mt-12 max-w-6xl px-4 md:mt-16">
        <WorkflowDemo cdnUrl={env.NEXT_PUBLIC_CDN_URL} />
        <FootageCredit section="workflows_demo" />
      </div>

      <ReadyMadeSection />

      <SplitSection
        section="workflows_build"
        title="Or build your own. It reads like a sentence."
        lede="When this happens, only if that's true, do this. Pick each part from a list and fill in the words."
        points={[
          "Start on a raid, sub, cheer, reward, chat command, a time of day, or the moment you go live.",
          "Wait up to 24 hours, pick a path at random, or hold on until something else happens.",
          "Make a clip, start a poll, run an ad, change your title, or show something in your overlay.",
          "Save counts and points that are still there next stream.",
        ]}
        visual={<WorkflowSketch />}
      />

      <SplitSection
        section="workflows_history"
        flip
        title="Didn't run? It tells you why."
        lede="Every run is in the history, step by step. Fix what broke, then run it again with the same raid."
        points={["Done, failed or skipped, with the reason in words.", "Choose what happens when a step fails: stop, go on, or go another way."]}
        visual={<RunHistoryDemo />}
      />

      <FeatureSection
        id="library"
        section="workflows_library"
        title="Take one another streamer made."
        lede="Read exactly what it does, then copy it. Your copy starts switched off, and we look at every workflow before it goes in here."
      >
        <div className="mx-auto max-w-4xl">
          {workflows.length > 0 ? (
            <LibraryCards workflows={workflows} basePath={workflowLibraryLink} />
          ) : (
            <p className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">Nothing shared yet. Make a good one and yours can be the first.</p>
          )}
        </div>
      </FeatureSection>

      <FeatureSection section="workflows_limits" title="What you get for free." lede="These are the limits of the free plan. No card needed.">
        <FactGrid facts={LIMITS} note="Not in there: YouTube and Kick, and scenes in the OBS on your own PC. Switching scenes works in Cloud OBS only, which is paid and invite only." />
      </FeatureSection>

      <PageFaq section="workflows_faq" title="Before you hand over the raid." items={WORKFLOWS_FAQ} />
      <FeatureTrustStrip path={workflowLibraryLink} />
      <FinalCta
        title="Let the next raid thank itself."
        text="Log in with Twitch, pick Thank raiders, and switch it on. Free, no card needed."
        redirect="/dashboard/workflows"
        source="workflows_final_cta"
      />
    </div>
  );
}
