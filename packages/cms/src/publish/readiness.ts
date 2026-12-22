import { checkAccessibility } from "../a11y";
import { CHALLENGE_BLOCKS, challengeFromDoc, hasChallengeBlock } from "../challenge-blocks";
import type { Doc } from "../doc";
import { canonicalProblem, isPlaceholderSlug, type ContentDraft } from "../draft/content-draft";
import { fitsShareCard } from "../share-card";
import { isValidSlug } from "../slug";
import type { ContentType } from "../tags";
import { extractText } from "../text";
import { linkFindings, type LinkCheck } from "./link-check";
import { slugInUse, slugNote, type SlugUse } from "./slug-use";
import { toneFindings } from "./tone";
import { tooLong } from "./too-long";

// What stands between a draft and the Publish button. Errors block
// publishing; warnings are worth fixing but don't. Pure: the editor shows the
// list live, the publish action checks it again on the server, and so does the
// scheduler when a scheduled post is about to go live.

export interface ReadinessItem {
  severity: "error" | "warning";
  message: string;
  /** The guide section it is in, when it is in one. */
  section?: number;
  /** A link the "Update link" button can point at its new address. */
  update?: { from: string; to: string };
  /** A table without a header row, as child indexes: the list offers to make one. */
  headerlessTable?: number[];
}

export interface ReadinessContext {
  /** Another post with the same slug, when that is known. */
  slugUse?: SlugUse | null;
  /** Alt text of the chosen cover (null: no alt, undefined: unknown here). */
  coverAlt?: { alt: string; decorative: boolean } | null;
  /** Type of the chosen social image (undefined: none, or unknown here). */
  socialImageType?: string;
  /** Where the links to our own posts lead (null: the lookup failed). */
  links?: LinkCheck;
}

const MIN_EXCERPT = 50;

export function publishReadiness(
  type: ContentType,
  draft: ContentDraft,
  context: ReadinessContext = {},
): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  const error = (message: string, section?: number) => items.push({ severity: "error", message, section });
  const warning = (message: string) => items.push({ severity: "warning", message });
  const movedNote = context.slugUse?.kind === "moved" ? slugNote(context.slugUse) : null;

  if (!draft.title.trim()) error("Add a title.");
  if (!isValidSlug(draft.slug.trim())) error("The slug needs lowercase letters, numbers and single dashes.");
  else if (isPlaceholderSlug(draft.slug.trim())) error("Give it a real slug: it becomes the page's URL.");
  else if (context.slugUse?.kind === "taken") error(slugInUse(context.slugUse.title));
  else if (movedNote) warning(movedNote);
  if (draft.authorIds.length === 0) error("Add at least one author.");
  if (!draft.excerpt.trim()) error("Write an excerpt: it shows on cards, in search results and in link previews.");
  else if (draft.excerpt.trim().length < MIN_EXCERPT)
    warning("The excerpt is very short. Aim for one or two full sentences.");
  if (!draft.coverAssetId) error("Pick a cover image.");
  else if (context.coverAlt === null) error("The cover image needs alt text.");
  else if (context.coverAlt && !context.coverAlt.decorative && !context.coverAlt.alt.trim())
    error("The cover image needs alt text.");
  if (draft.ogAssetId && context.socialImageType && !fitsShareCard(context.socialImageType))
    warning("Link previews can't show this social image, so they use the generated card. Pick a PNG or JPG.");
  const canonical = canonicalProblem(draft.canonicalUrl);
  if (canonical) error(canonical);
  for (const item of tooLong(type, draft)) error(item.message, item.section);

  if (!draft.summary.trim()) warning("Add a summary: a short, direct answer at the top. AI assistants quote it.");
  if (draft.categoryIds.length === 0) warning("Pick a category so readers can find related posts.");

  if (type === "guide") {
    if (draft.sections.length === 0) warning("Guides read best in sections. Add at least one.");
    draft.sections.forEach((section, index) => {
      if (!section.title.trim()) error(`Section ${index + 1} needs a title.`, index);
    });
    if (!draft.difficulty) warning("Set a difficulty so readers know what they're in for.");
  }

  if (type === "challenge") {
    // The download block holds what the download box needs; it keeps only valid values.
    const challenge = challengeFromDoc(draft.body);
    if (!challenge.release_slug || !challenge.minecraft_version)
      error("Add a Download block with the release slug and Minecraft version.");
    const missing = (["commands", "settings"] as const)
      .filter((kind) => !hasChallengeBlock(draft.body, CHALLENGE_BLOCKS[kind]))
      .map((kind) => (kind === "commands" ? "Commands" : "Settings"));
    if (missing.length === 1) warning(`Add a ${missing[0]} block, then import it from the README.`);
    else if (missing.length === 2) warning("Add the Commands and Settings blocks, then import them from the README.");
    else if (challenge.commands.length === 0 || challenge.settings.length === 0)
      warning("No commands or settings yet. Import them from the README.");
  }

  const bodies: Doc[] = type === "guide" ? draft.sections.map((section) => section.body) : [];
  for (const issue of checkAccessibility(draft.body, bodies)) {
    items.push({
      severity: issue.severity,
      message: issue.message,
      section: issue.section ?? undefined,
      ...(issue.code === "table_without_header" && { headerlessTable: issue.path }),
    });
  }

  if (context.links !== undefined) items.push(...linkFindings(type, draft, context.links));

  const texts = [
    draft.title,
    draft.summary,
    draft.excerpt,
    draft.seoTitle,
    draft.seoDescription,
    extractText(draft.body),
    ...(type === "guide" ? draft.sections.flatMap((section) => [section.title, extractText(section.body)]) : []),
  ];
  for (const finding of toneFindings(texts)) warning(finding.message);
  return items;
}

/** What blocks publishing, one line per problem, with the guide section it is in. */
export function blockingProblems(items: ReadinessItem[]): string[] {
  return items
    .filter((item) => item.severity === "error")
    .map(({ section, message }) => {
      const where = `Section ${(section ?? 0) + 1}`;
      // "Section 2 needs a title." says it already.
      return section === undefined || message.startsWith(`${where} `) ? message : `${where}: ${message}`;
    });
}

export function canPublish(items: ReadinessItem[]): boolean {
  return !items.some((item) => item.severity === "error");
}
