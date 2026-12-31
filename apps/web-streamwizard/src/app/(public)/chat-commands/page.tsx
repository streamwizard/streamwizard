import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { FactGrid } from "@/components/public/common/fact-grid";
import { FeatureSection } from "@/components/public/common/feature-section";
import { FeatureTrustStrip } from "@/components/public/common/feature-trust-strip";
import { HeroActions } from "@/components/public/common/hero-actions";
import { PageFaq } from "@/components/public/common/page-faq";
import { PageHero } from "@/components/public/common/page-hero";
import { SplitSection } from "@/components/public/common/split-section";
import { ChatDemo } from "@/components/public/commands/chat-demo";
import { CommandTable } from "@/components/public/commands/command-table";
import { COMMANDS_FAQ } from "@/components/public/commands/commands-faq";
import { QuoteCard } from "@/components/public/commands/quote-card";
import { TimerDemo } from "@/components/public/commands/timer-demo";
import { FinalCta } from "@/components/public/home/final-cta";
import { JsonLd } from "@/components/public/seo/json-ld";
import { TrackedLink } from "@/components/shared/tracked-link";
import { automationLinks, workflowLibraryLink } from "@/lib/constant";
import { absoluteUrl, breadcrumbSchema, faqPageSchema, softwareApplicationSchema } from "@/lib/seo/seo";

/*
 * Commands, timers and quotes on one page: all three are "the bot says
 * something in chat". The viewer queue has its own page, because playing with
 * viewers is another wish. Many people who search "twitch chat commands" want
 * Twitch's own /commands, so the first lines say these are your own.
 */
export const metadata: Metadata = {
  title: "Custom Twitch chat commands and timers",
  description:
    "Make your own Twitch chat commands, timers that wait until chat is awake, and quotes. Your mods can add commands from chat. Free, up to 100 commands.",
  alternates: { canonical: absoluteUrl(automationLinks.chatCommands) },
};

const LIMITS = [
  { value: "100", label: "commands" },
  { value: "20", label: "timers, with 10 messages each" },
  { value: "1,000", label: "quotes" },
  { value: "€0", label: "and no card" },
] as const;

const MORE = [
  { href: workflowLibraryLink, cta: "workflows", title: "A command that does more than talk", text: "Let !so play the streamer's clip, or !death count up. That's a workflow, and it starts with a command." },
  { href: automationLinks.viewerQueue, cta: "viewer_queue", title: "Play with your viewers", text: "They type !join, you take the next four. The queue keeps the order, so you don't have to." },
] as const;

export default function ChatCommandsPage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Chat commands", automationLinks.chatCommands)} />
      <JsonLd schema={softwareApplicationSchema()} />
      <JsonLd schema={faqPageSchema(COMMANDS_FAQ)} />

      <PageHero
        eyebrow="Chat commands"
        eyebrowClassName="text-purple-300"
        title={
          <>
            Chat asks. <br /> You don&apos;t have to answer.
          </>
        }
        lede="Make your own commands for your Twitch chat, like !socials or !rules. The bot types the answer, so you can stay in the game."
      />
      <HeroActions
        main={{ redirect: "/dashboard/commands", source: "commands_hero" }}
        second={{ label: "See the ready-made ones", href: "#ready-made", cta: "ready_made" }}
      />
      <div className="container mx-auto mt-12 max-w-3xl px-4 md:mt-16">
        <ChatDemo />
      </div>

      <FeatureSection section="commands_own" title="One word in, one answer out." lede="Name it, write the answer, choose who may use it. That's a command.">
        <dl className="mx-auto grid max-w-5xl gap-x-12 gap-y-8 sm:grid-cols-2">
          {[
            ["Who may use it", "Everyone, followers, subs, VIPs or mods. Or only people who follow for a month, if your chat needs that."],
            ["How often", "A cooldown for everybody or per viewer. So one excited person can't make the bot repeat itself forty times."],
            ["When it works", "Always, only while you're live, or only while you're offline."],
            ["What's in it", "The viewer's name, a random number, what they typed after it, or a count you keep. Type @ to add one."],
          ].map(([title, text]) => (
            <div key={title}>
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1.5 leading-relaxed text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      </FeatureSection>

      <SplitSection
        section="commands_timers"
        title="Timers that don't talk to an empty room."
        lede="Post your Discord link or your schedule every so often. The bot waits until enough people have said something."
        points={[
          "Every 5 minutes, once a day, or anything in between.",
          "Up to 10 messages per timer, one each time, so chat doesn't read the same line all night.",
          "Only while you're live. Your mods can switch one off with !timer.",
        ]}
        visual={<TimerDemo />}
      />

      <SplitSection
        section="commands_quotes"
        flip
        title="Quotes. You said it, we kept it."
        lede="A mod types !addquote and it's saved with the game and the date. Anyone can bring it back with !quote."
        points={["Ask for a number, or let chance decide.", "Change or delete them on your dashboard, before your boss finds the channel."]}
        visual={<QuoteCard />}
      />

      <CommandTable />

      <FeatureSection section="commands_limits" title="Free, and this is where it stops.">
        <FactGrid facts={LIMITS} note="The same commands also work in Discord, up to 10 of them, once our Discord bot is in your server. The bot is invite only for now." />
      </FeatureSection>

      <FeatureSection section="commands_more" title="When an answer isn't enough.">
        <ul className="mx-auto grid max-w-4xl gap-4 md:grid-cols-2">
          {MORE.map(({ href, cta, title, text }) => (
            <li key={href}>
              <TrackedLink href={href} cta={cta} section="commands_more" className="group block h-full rounded-2xl border border-white/[0.08] bg-white/[0.03] p-6 transition-colors hover:bg-white/[0.06]">
                <span className="flex items-center justify-between gap-3 text-lg font-semibold">
                  {title}
                  <ArrowRight className="size-5 shrink-0 text-purple-300 transition-transform group-hover:translate-x-1 motion-reduce:transition-none" aria-hidden="true" />
                </span>
                <span className="mt-2 block text-sm leading-relaxed text-muted-foreground">{text}</span>
              </TrackedLink>
            </li>
          ))}
        </ul>
      </FeatureSection>

      <PageFaq section="commands_faq" title="Before you fire your other bot." items={COMMANDS_FAQ} />
      <FeatureTrustStrip path={automationLinks.chatCommands} />
      <FinalCta title="Type the answer one last time." text="Log in with Twitch and make it a command. Free, no card needed." redirect="/dashboard/commands" source="commands_final_cta" />
    </div>
  );
}
