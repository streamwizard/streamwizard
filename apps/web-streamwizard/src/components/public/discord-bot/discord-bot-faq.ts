import type { FaqItem } from "@/components/public/home/faq-accordion";
import { discordInviteLink, docsLink } from "@/lib/constant";

/** Also the page's FAQPage JSON-LD: every answer stands on its own. */
export const DISCORD_BOT_FAQ: readonly FaqItem[] = [
  {
    question: "How do I get the StreamWizard Discord bot?",
    answer: "Ask for an invite in our Discord. We add it to your account by hand, and then Discord bot shows up in your dashboard. Without an invite you can't add the bot yet.",
    link: { label: "Ask in our Discord.", href: discordInviteLink, cta: "discord_bot_invite_faq" },
  },
  {
    question: "Why does the bot ask to be an administrator?",
    answer:
      "So it can post in your private channels without you fixing permissions one by one. You can turn Administrator off. The StreamWizard bot also asks for each permission it needs by name, and keeps working with those in the channels it can see.",
  },
  {
    question: "Do my viewers need a StreamWizard account?",
    answer:
      "No. For Twitch roles they connect their Twitch to Discord once and approve it with Discord. After that the bot checks their follow, sub, VIP or mod every 15 minutes.",
  },
  {
    question: "Does it post when I stream on YouTube or Kick?",
    answer: "No. StreamWizard's Discord bot follows Twitch channels only: your own, and up to five others on the free plan.",
  },
  {
    question: "Does it have levels, music or birthdays?",
    answer: "No. Keep the bot you use for those. The StreamWizard bot can sit next to it, and you only switch on the parts you want.",
  },
  {
    question: "What does the bot keep about my members?",
    answer:
      "Any member can type /privacy info to see it, /privacy download to get it, or /privacy delete to remove how active they were. You can delete everything about your server from the dashboard.",
    link: { label: "What it keeps, and how to remove it.", href: `${docsLink}/discord-bot/overview`, cta: "docs_discord_bot" },
  },
];
