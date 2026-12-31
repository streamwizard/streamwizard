import type { Metadata } from "next";
import { FactGrid } from "@/components/public/common/fact-grid";
import { FeatureSection } from "@/components/public/common/feature-section";
import { FeatureTrustStrip } from "@/components/public/common/feature-trust-strip";
import { DiscordButton, HeroActions } from "@/components/public/common/hero-actions";
import { PageFaq } from "@/components/public/common/page-faq";
import { PageHero } from "@/components/public/common/page-hero";
import { SplitSection } from "@/components/public/common/split-section";
import { DISCORD_BOT_FAQ } from "@/components/public/discord-bot/discord-bot-faq";
import { RoleTable } from "@/components/public/discord-bot/role-table";
import { ServerDemo } from "@/components/public/discord-bot/server-demo";
import { JsonLd } from "@/components/public/seo/json-ld";
import { automationLinks } from "@/lib/constant";
import { absoluteUrl, breadcrumbSchema, faqPageSchema } from "@/lib/seo/seo";

/*
 * The bot is invite only, so every button asks for an invite: "Connect Twitch"
 * would end on a dashboard without the bot in it. No softwareApplicationSchema
 * either, because its offer says anybody can start.
 */
export const metadata: Metadata = {
  title: "Discord bot for Twitch streamers",
  description:
    "Go-live posts that follow your stream, a recap after it, clips, and Discord roles for followers, subs, VIPs and mods. Free, and invite only for now.",
  alternates: { canonical: absoluteUrl(automationLinks.discordBot) },
};

const LIMITS = [
  { value: "3", label: "servers" },
  { value: "1 + 5", label: "go-live alerts: yours, and five others" },
  { value: "10", label: "messages you write yourself" },
  { value: "3", label: "ticket panels" },
] as const;

const MORE = [
  { title: "Welcome", text: "Greet new people with up to five texts in turn, post your rules, and give a role once they agree." },
  { title: "Tickets", text: "A private channel between one member and your team. No more help questions in general." },
  { title: "Voice rooms", text: "Somebody joins the lobby and gets a room of their own. It's gone when everybody leaves." },
  { title: "Role pickers", text: "A dropdown or buttons, so people choose their own pings. Your mods can stop handing them out." },
  { title: "Schedule", text: "Your Twitch schedule for the next two weeks, as events in your server." },
  { title: "Viewer queue", text: "A Join button in Discord for the same queue as !join in your chat." },
] as const;

export default function DiscordBotPage() {
  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <JsonLd schema={breadcrumbSchema("Discord bot", automationLinks.discordBot)} />
      <JsonLd schema={faqPageSchema(DISCORD_BOT_FAQ)} />

      <PageHero
        eyebrow="Discord bot, invite only"
        eyebrowClassName="text-purple-300"
        title={
          <>
            You go live. <br /> Your Discord knows.
          </>
        }
        lede="A bot for your own server that follows your Twitch. It says when you start, keeps the post up to date, and tells everyone how it went."
      />
      <HeroActions
        main={{ discord: "discord_bot_invite", label: "Ask for an invite" }}
        second={{ label: "What it does", href: "#during-your-stream", cta: "what_it_does" }}
        note="Free to use. We let people in by hand, so ask in our Discord."
      />
      <div className="container mx-auto mt-12 max-w-5xl px-4 md:mt-16">
        <ServerDemo />
      </div>

      <FeatureSection id="during-your-stream" section="discord_stream" title="One post that keeps up with you." lede="It's there within about a minute of going live. One ping, or none. You choose who.">
        <dl className="mx-auto grid max-w-5xl gap-8 md:grid-cols-3">
          {[
            ["While you're live", "The post follows your title and your game. Nobody shows up for Elden Ring and finds a house in Minecraft."],
            ["When you stop", "It changes to how long you were live, or it's deleted, or it stays. No old post that says you're live on a Tuesday morning."],
            ["About 20 minutes later", "A recap with your peak, new followers, new subs and top clips. It never pings."],
          ].map(([title, text]) => (
            <div key={title} className="border-t border-white/[0.12] pt-5">
              <dt className="text-lg font-semibold">{title}</dt>
              <dd className="mt-2 leading-relaxed text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      </FeatureSection>

      <SplitSection
        section="discord_roles"
        title="Subbed on Twitch? It shows in Discord."
        lede="Viewers connect their Twitch once. The bot checks every 15 minutes and gives or takes the role, so you don't have to."
        points={[
          "Followers, subs per tier, VIPs and mods.",
          "Sell a role for channel points, for a day, a month or for good.",
          "You get a live role while you stream. Let Discord show it apart, and you're at the top of the list.",
        ]}
        visual={<RoleTable />}
      />

      <FeatureSection section="discord_clips" title="New clips find their own way there." lede="The bot looks for new ones every 5 minutes while you're live, and posts them in the channel you pick. Or only the clips you put in a folder.">
        <p className="mx-auto max-w-xl text-center text-muted-foreground">
          Somebody says &ldquo;remember that time&rdquo;? They type <code className="text-purple-200">/clip</code> and a word from the title, and there it is.
        </p>
      </FeatureSection>

      <FeatureSection section="discord_more" title="And for when you're not live.">
        <dl className="mx-auto grid max-w-5xl gap-x-12 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {MORE.map(({ title, text }) => (
            <div key={title}>
              <dt className="font-semibold">{title}</dt>
              <dd className="mt-1.5 leading-relaxed text-muted-foreground">{text}</dd>
            </div>
          ))}
        </dl>
      </FeatureSection>

      <FeatureSection section="discord_limits" title="What's free, and where it stops.">
        <FactGrid facts={LIMITS} note="Not in there: levels, music, birthdays, and alerts for YouTube or Kick. If another bot does those for you, keep it." />
      </FeatureSection>

      <PageFaq section="discord_faq" title="Before you give a bot the keys." items={DISCORD_BOT_FAQ} />
      <FeatureTrustStrip path={automationLinks.discordBot} />

      <FeatureSection section="discord_final_cta" title="Stop typing “live now” yourself." lede="Tell us your Twitch name in our Discord and ask for the bot.">
        <p className="text-center">
          <DiscordButton cta="discord_bot_invite" section="discord_final_cta">
            Ask for an invite
          </DiscordButton>
        </p>
      </FeatureSection>
    </div>
  );
}
