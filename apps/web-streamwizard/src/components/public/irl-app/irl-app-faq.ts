import type { FaqItem } from "@/components/public/home/faq-accordion";
import { docsLink, githubLink } from "@/lib/constant";

/** Also the page's FAQPage JSON-LD: every answer stands on its own. */
export const IRL_APP_FAQ: readonly FaqItem[] = [
  {
    question: "When can I use StreamWizard Live?",
    answer: "Not yet. The app is in development and isn't in the Play Store. We don't have a date, so we won't make one up. News goes in our Discord first.",
  },
  {
    question: "What will it cost?",
    answer: "We don't know yet. StreamWizard Live needs Cloud OBS, which is a paid plan and invite only for now.",
  },
  {
    question: "Do I need two SIM cards?",
    answer: "No. StreamWizard Live works on one connection. With Wi-Fi and mobile data on together it can lose one and keep going.",
  },
  {
    question: "What if my phone gets too hot?",
    answer:
      "StreamWizard Live gives up the extras first. When the phone gets critically hot, it stops recording and picture in picture before it touches your stream. We have only tested it on a few Samsung phones so far.",
  },
  {
    question: "How much mobile data does an IRL stream use?",
    answer: "That depends on your bitrate and how long you stream. We wrote a guide with the math per hour.",
    link: { label: "Mobile data per hour, worked out.", href: "/guides/irl-streaming-mobile-data-usage", cta: "guide_mobile_data" },
  },
  {
    question: "Is there an iPhone version?",
    answer: "Not now. StreamWizard Live is Android only. iPhone comes later, if it comes: first this one has to be good.",
  },
  {
    question: "Can I stream in portrait?",
    answer: "No. StreamWizard Live streams in landscape only, and it uses the cameras in your phone. External cameras don't work with it.",
  },
  {
    question: "Is the app open source?",
    answer: "Yes, under the MIT license. You can read the code while we build it.",
    link: { label: "The code on GitHub.", href: githubLink, cta: "github_irl_app" },
  },
  {
    question: "What can I use until then?",
    answer: "IRL Pro on Android works with StreamWizard's Cloud OBS today.",
    link: { label: "Set up IRL Pro.", href: `${docsLink}/irl/irl-pro`, cta: "docs_irl_pro" },
  },
];
