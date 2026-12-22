import { CHALLENGE_BLOCKS, CONTENT_TYPE_IDS, type Doc, type DocNode } from "@repo/cms";
import { emptyDoc, type ContentType } from "@/lib/cms/draft";
import { challengeBlockNode } from "@/lib/cms/editor/challenge-nodes";

// A starting shape for a new post, so nobody faces an empty page. Templates
// are plain content: placeholder headings, prompts in callouts, empty
// sections. They go through deriveDraft like anything typed by hand, so they
// are cleaned, counted and anchored on the way in.

export interface TemplateContent {
  summary: string;
  body: Doc;
  /** Guide sections, or an empty list for a blog post. */
  sections: { title: string; body: Doc }[];
  prerequisites: string[];
}

export interface ContentTemplate {
  id: string;
  name: string;
  description: string;
  /** Which kinds of post it can start. */
  types: readonly ContentType[];
  build: () => TemplateContent;
}

const doc = (...content: DocNode[]): Doc => ({ type: "doc", content });
const p = (text: string): DocNode =>
  text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" };
const h = (level: 2 | 3, text: string): DocNode => ({
  type: "heading",
  attrs: { level },
  content: [{ type: "text", text }],
});
const callout = (variant: "info" | "tip" | "warning", text: string): DocNode => ({
  type: "callout",
  attrs: { variant },
  content: [p(text)],
});
const bullets = (...items: string[]): DocNode => ({
  type: "bulletList",
  content: items.map((item) => ({ type: "listItem", content: [p(item)] })),
});

export const CONTENT_TEMPLATES: readonly ContentTemplate[] = [
  {
    id: "blank",
    name: "Blank",
    description: "Start from nothing.",
    types: CONTENT_TYPE_IDS,
    build: () => ({ summary: "", body: emptyDoc(), sections: [], prerequisites: [] }),
  },
  {
    id: "how-to",
    name: "How-to guide",
    description: "What the reader needs first, then one section per step.",
    types: ["guide"],
    build: () => ({
      summary: "",
      body: doc(
        p("What will the reader have working by the end? Two sentences, no build-up."),
        callout("info", "Delete this note once the intro says what the guide does."),
      ),
      sections: [
        { title: "Step 1", body: doc(p("What to do, then what they should see."), p("")) },
        { title: "Step 2", body: doc(p("")) },
        { title: "Step 3", body: doc(p("")) },
        {
          title: "If it doesn't work",
          body: doc(p("The two or three things that go wrong most, and what to do about each.")),
        },
      ],
      prerequisites: ["A StreamWizard account", "OBS installed"],
    }),
  },
  {
    id: "announcement",
    name: "Release post",
    description: "What changed, why, and what to do about it.",
    types: ["blog"],
    build: () => ({
      summary: "",
      body: doc(
        h(2, "What changed"),
        p(""),
        h(2, "Why"),
        p(""),
        h(2, "What you need to do"),
        bullets("Nothing: it's already on.", "Replace this list with the real steps, or cut it."),
      ),
      sections: [],
      prerequisites: [],
    }),
  },
  {
    id: "troubleshooting",
    name: "Troubleshooting",
    description: "One heading per symptom, with the fix under it.",
    types: ["blog", "guide"],
    build: () => ({
      summary: "",
      body: doc(
        p("Which problem this page solves, in the words someone would search for."),
        h(2, "The first symptom"),
        p("What it looks like."),
        h(3, "Fix"),
        p(""),
        h(2, "The second symptom"),
        p("What it looks like."),
        h(3, "Fix"),
        p(""),
        callout("warning", "Say plainly when something can't be fixed from the dashboard."),
      ),
      sections: [],
      prerequisites: [],
    }),
  },
  {
    id: "challenge",
    name: "Challenge",
    description: "The download, a short intro, the rules, then how to run it.",
    types: ["challenge"],
    build: () => ({
      summary: "",
      body: doc(
        challengeBlockNode(CHALLENGE_BLOCKS.download),
        p("What changes in Minecraft, and how you win. One or two sentences."),
        h(2, "Rules"),
        bullets("The main twist.", "What happens when you die.", "How the challenge ends."),
        h(2, "Run it on your server"),
        challengeBlockNode(CHALLENGE_BLOCKS.quickStart),
        h(3, "Commands"),
        challengeBlockNode(CHALLENGE_BLOCKS.commands),
        h(3, "Settings"),
        challengeBlockNode(CHALLENGE_BLOCKS.settings),
      ),
      sections: [],
      prerequisites: [],
    }),
  },
];

export function templatesFor(type: ContentType): ContentTemplate[] {
  return CONTENT_TEMPLATES.filter((template) => template.types.includes(type));
}

/**
 * What a create button offers. "How to" is what people look for under a new
 * post too, so the how-to guide is there as well, and makes a guide.
 */
export function startsFor(type: ContentType): { type: ContentType; template: ContentTemplate }[] {
  const own = templatesFor(type).map((template) => ({ type, template }));
  const howTo = findTemplate("guide", "how-to");
  return type === "blog" && howTo ? [...own, { type: "guide", template: howTo }] : own;
}

/** The template by id, as long as it fits the kind of post being made. */
export function findTemplate(type: ContentType, id: string | undefined): ContentTemplate | null {
  if (!id) return null;
  return templatesFor(type).find((template) => template.id === id) ?? null;
}
