import type { FaqItem } from "@/components/public/home/faq-accordion";
import { docsLink } from "@/lib/constant";

/** Also the page's FAQPage JSON-LD: every answer stands on its own. */
export const COMMANDS_FAQ: readonly FaqItem[] = [
  {
    question: "Does it work next to Nightbot or StreamElements?",
    answer:
      "Yes. StreamWizard's ready-made commands all start switched off, so you turn on only what your other bot doesn't answer. If both know the same command, chat gets two answers.",
  },
  {
    question: "Can my mods add and change commands?",
    answer:
      "Yes, from chat. Switch on !cmd, and a mod can type: !cmd add !rules Be nice. They don't need a StreamWizard account. Ready-made commands and commands that start a workflow can only be changed on your dashboard.",
    link: { label: "All command settings.", href: `${docsLink}/workflows/chat-commands`, cta: "docs_commands" },
  },
  {
    question: "Why isn't my timer posting?",
    answer:
      "A StreamWizard timer only posts while you're live. The first message comes one full round after you go live, so a timer of 15 minutes starts after 15 minutes. If you set it to wait for chat, it also needs that many messages from viewers since its last one.",
  },
  {
    question: "Does the bot filter spam or time people out?",
    answer: "Not by itself. StreamWizard has no spam filter, so keep Twitch AutoMod or your current bot for that. A workflow can time out a viewer, but you decide when.",
  },
  {
    question: "What do chat commands cost?",
    answer: "Nothing. StreamWizard gives you 100 commands, 20 timers and 1,000 quotes for free, with a Twitch login and no card.",
  },
  {
    question: "Do these commands work in Discord too?",
    answer:
      "Yes, once our Discord bot is in your server, which is invite only for now. There the same command is a slash command, like /socials. The free plan has room for 10 of them in Discord.",
  },
];
