import type { Metadata } from "next";
import { FactGrid } from "@/components/public/common/fact-grid";
import { FeatureSection } from "@/components/public/common/feature-section";
import { FeatureTrustStrip } from "@/components/public/common/feature-trust-strip";
import { HeroActions } from "@/components/public/common/hero-actions";
import { PageFaq } from "@/components/public/common/page-faq";
import { PageHero } from "@/components/public/common/page-hero";
import { SplitSection } from "@/components/public/common/split-section";
import { FinalCta } from "@/components/public/home/final-cta";
import { DiscordQueueCard } from "@/components/public/queue/discord-queue-card";
import { OrderExample } from "@/components/public/queue/order-example";
import { QueueDemo } from "@/components/public/queue/queue-demo";
import { QUEUE_FAQ } from "@/components/public/queue/queue-faq";
import { JsonLd } from "@/components/public/seo/json-ld";
import { automationLinks } from "@/lib/constant";
import { env } from "@/lib/env";
import { absoluteUrl, breadcrumbSchema, faqPageSchema, softwareApplicationSchema } from "@/lib/seo/seo";

export const metadata: Metadata = {
  title: "Twitch viewer queue: play with your viewers",
  description:
    "Viewers type !join in your Twitch chat and you take the next group with one button. New people go first, and the list shows on your stream. Free.",
  alternates: { canonical: absoluteUrl(automationLinks.viewerQueue) },
};

const STEPS = [
  { title: "Open it", text: "One button on your dashboard. It works in the browser on your phone too." },
  { title: "Chat types !join", text: "The bot tells them their number. When sixty people join at once, it answers in one message instead of sixty." },
  { title: "Press Next 4", text: "Or 1, or 50: you set the group size. The bot calls their names in chat, and you invite them in the game." },
] as const;

const FACTS = [
  { value: "1 to 50", label: "people per group" },
  { value: "500", label: "can wait at once" },
  { value: "3", label: "overlay designs" },
  { value: "€0", label: "and no card" },
] as const;

export default function ViewerQueuePage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Viewer queue", automationLinks.viewerQueue)} />
      <JsonLd schema={softwareApplicationSchema()} />
      <JsonLd schema={faqPageSchema(QUEUE_FAQ)} />

      <PageHero
        eyebrow="Viewer queue"
        eyebrowClassName="text-purple-300"
        title={
          <>
            Next four. <br /> No arguing.
          </>
        }
        lede="Play with your viewers without keeping a list in your head. They type !join, you press one button, and the bot says whose turn it is."
      />
      <HeroActions
        main={{ redirect: "/dashboard/commands/queue", source: "queue_hero" }}
        second={{ label: "How it works", href: "#how-it-works", cta: "how_it_works" }}
      />
      <div className="container mx-auto mt-12 max-w-5xl px-4 md:mt-16">
        <QueueDemo cdnUrl={env.NEXT_PUBLIC_CDN_URL} />
      </div>

      <FeatureSection id="how-it-works" section="queue_steps" title="Three things to do. One is pressing a button.">
        <ol className="mx-auto grid max-w-5xl gap-8 md:grid-cols-3">
          {STEPS.map(({ title, text }, index) => (
            <li key={title} className="border-t border-white/[0.12] pt-5">
              <h3 className="text-lg font-semibold">
                <span className="mr-2 text-purple-300">{index + 1}.</span>
                {title}
              </h3>
              <p className="mt-2 leading-relaxed text-muted-foreground">{text}</p>
            </li>
          ))}
        </ol>
      </FeatureSection>

      <SplitSection
        section="queue_order"
        title="Everybody gets a turn. Then you get your regulars back."
        lede="Who hasn't played goes in front of who has. So the same four people can't fill every round by typing the fastest."
        points={[
          "Want it plain? Switch it off for first come, first served.",
          "You can let subs go first. That's off until you want it.",
          "Move somebody to the top yourself, or take them out.",
        ]}
        visual={<OrderExample />}
      />

      <SplitSection
        section="queue_discord"
        flip
        title="They can join from Discord too."
        lede="The bot posts a message with a Join and a Leave button, and keeps it up to date. Same queue, same order."
        points={["When it's their turn, they get a private message.", "You need our Discord bot in your server. It's free, and invite only for now."]}
        visual={<DiscordQueueCard />}
      />

      <FeatureSection
        section="queue_overlay"
        title="Nobody has to ask who's next."
        lede="Add the queue to your overlay. It shows who plays now, who is next and how to join, and hides itself when the queue is closed and empty."
      >
        <FactGrid facts={FACTS} note="It closes and empties itself about half an hour after your stream ends, so an old list never haunts your next one." />
      </FeatureSection>

      <PageFaq section="queue_faq" title="Before you open the gates." items={QUEUE_FAQ} />
      <FeatureTrustStrip path={automationLinks.viewerQueue} />
      <FinalCta title="Let chat play. Keep your sanity." text="Log in with Twitch, open the queue, and tell them to type !join. Free, no card needed." redirect="/dashboard/commands/queue" source="queue_final_cta" />
    </div>
  );
}
