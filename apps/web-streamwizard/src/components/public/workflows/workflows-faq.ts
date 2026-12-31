import type { FaqItem } from "@/components/public/home/faq-accordion";
import { docsLink } from "@/lib/constant";

/** Also the page's FAQPage JSON-LD: every answer stands on its own. */
export const WORKFLOWS_FAQ: readonly FaqItem[] = [
  {
    question: "Does my PC have to be on?",
    answer:
      "No. StreamWizard workflows run on our servers, so there is no program to keep open. A raid gets its thank you from chat even when you stream from your phone. Only steps that show or play something on stream need your overlay open in OBS.",
  },
  {
    question: "Do I need to know how to code?",
    answer:
      "No. You pick what starts it and what should happen, and fill in the words. To put the viewer's name in a text, you type @ and choose it from a list.",
  },
  {
    question: "What do workflows cost?",
    answer:
      "Nothing on the free plan. You get 5 workflows with up to 20 steps each, 30 runs a minute and 7 days of history. The ready-made chat commands don't count towards those 5.",
  },
  {
    question: "Can I try one without my chat seeing it?",
    answer:
      "Not fully. Try it runs the workflow for real, with you as the viewer. Chat messages are sent and tagged [test], and a ban or an ad really happens. StreamWizard asks first when a step does something to a viewer or your channel.",
    link: { label: "What a test does and leaves out.", href: `${docsLink}/workflows/overview`, cta: "docs_workflows" },
  },
  {
    question: "Can a workflow switch my OBS scenes?",
    answer:
      "Only in Cloud OBS, our OBS on a server, which is a paid plan in invite-only beta. Workflows can't control the OBS on your own PC. They can play clips, sounds and text in your overlay there.",
  },
  {
    question: "Does it work with YouTube or Kick?",
    answer: "No. Workflows listen to Twitch and, with our invite-only bot, to your Discord server. They can't react to YouTube or Kick.",
  },
];
