import type { FaqItem } from "@/components/public/home/faq-accordion";
import { docsLink } from "@/lib/constant";

/** Also the page's FAQPage JSON-LD: every answer stands on its own. */
export const QUEUE_FAQ: readonly FaqItem[] = [
  {
    question: "Can I make the queue for subs only?",
    answer:
      "Yes. In StreamWizard you choose who can use !join: everyone, followers, subs, VIPs or mods. You can also let everybody in and put subs in front.",
  },
  {
    question: "Do viewers need a StreamWizard account?",
    answer: "No. They type !join in your Twitch chat and they're in the queue. In Discord they press Join.",
  },
  {
    question: "What if I forget to close the queue?",
    answer: "StreamWizard closes and empties it about half an hour after your stream ends. The next stream starts with an empty list.",
  },
  {
    question: "Can my mods run the queue?",
    answer:
      "Yes, from chat. Switch on !next and !setqueue. Then a mod types !next for the next group, !next 2 for two people, or !setqueue close when you've had enough.",
    link: { label: "How to set up the queue.", href: `${docsLink}/workflows/viewer-queue`, cta: "docs_queue" },
  },
  {
    question: "Can viewers give their name in the game?",
    answer: "Yes. Switch that on and they type it after the command, like !join AnnaPlays. Only you see those names: they don't show up in your overlay.",
  },
  {
    question: "Does it work with my game?",
    answer:
      "Yes, because StreamWizard doesn't touch the game. It keeps the list and tells people it's their turn. You still invite them in the game yourself.",
  },
];
