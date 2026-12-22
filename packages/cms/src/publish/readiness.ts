import { checkAccessibility, needsAltText, type A11yIssueCode } from "../a11y";
import { CHALLENGE_BLOCKS, challengeFromDoc, hasChallengeBlock, type ChallengeBlockType } from "../challenge-blocks";
import { CONTENT_TYPES, type ContentType } from "../content-types";
import { walk, type Doc } from "../doc";
import { canonicalProblem, isPlaceholderSlug, type ContentDraft } from "../draft/content-draft";
import { fitsShareCard } from "../share-card";
import { textBlocks } from "../text";
import { linkFindings, type LinkCheck, type LinkCode } from "./link-check";
import { textsOf, type CheckPlace } from "./place";
import { slugInUse, slugNote, slugProblem, type SlugUse } from "./slug-use";
import { isToneCode, toneFindings, toneIndex, type ToneCode } from "./tone";
import { tooLong } from "./too-long";

// What stands between a draft and the Publish button. Errors block
// publishing; warnings are worth fixing but don't. Pure: the editor shows the
// list live, the publish action checks it again on the server, and so does the
// scheduler when a scheduled post is about to go live.

export type CheckCode =
  | A11yIssueCode
  | LinkCode
  | ToneCode
  | "title_missing"
  | "slug_invalid"
  | "slug_placeholder"
  | "slug_taken"
  | "slug_moved"
  | "authors_missing"
  | "excerpt_missing"
  | "excerpt_short"
  | "cover_missing"
  | "cover_missing_alt"
  | "social_image_type"
  | "canonical_invalid"
  | "summary_missing"
  | "category_missing"
  | "sections_missing"
  | "section_title_missing"
  | "difficulty_missing"
  | "download_missing"
  | "reference_missing"
  | "reference_empty"
  | "too_long"
  | "too_many_sections"
  | "too_many_prerequisites";

export interface ReadinessItem {
  code: CheckCode;
  severity: "error" | "warning";
  message: string;
  /** Where to fix it. Null when that isn't one place. */
  place: CheckPlace | null;
  /** A link the "Update link" button can point at its new address. */
  update?: { from: string; to: string };
}

/** The guide section a problem is in. Tone is counted over the whole page: its place is only the first one. */
export function itemSection({ code, place }: ReadinessItem): number | undefined {
  return place && place.kind !== "field" && !isToneCode(code) ? place.section : undefined;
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

type PlaceField = Extract<CheckPlace, { kind: "field" }>["field"];
const at = (field: PlaceField): CheckPlace => ({ kind: "field", field });

/** The first block of a type, or the text it has to go in. */
function blockPlace(body: Doc, type: ChallengeBlockType): CheckPlace {
  let found: number[] | null = null;
  walk(body, (node, path) => {
    if (node.type === type) found ??= path;
  });
  return found ? { kind: "block", path: found, node: type } : at("body");
}

/** Every text a reader sees, each with its place. */
function placedTexts(type: ContentType, draft: ContentDraft): { text: string; place: CheckPlace }[] {
  return [
    ...(["title", "summary", "excerpt", "seoTitle", "seoDescription"] as const).map((field) => ({
      text: draft[field],
      place: at(field),
    })),
    ...textsOf(draft, CONTENT_TYPES[type].hasSections).flatMap(({ doc, section }) => [
      ...(section === undefined ? [] : [{ text: draft.sections[section]!.title, place: { kind: "section", section } as const }]),
      ...textBlocks(doc).map(({ text, path, node }) => ({ text, place: { kind: "block", section, path, node } as const })),
    ]),
  ];
}

export function publishReadiness(
  type: ContentType,
  draft: ContentDraft,
  context: ReadinessContext = {},
): ReadinessItem[] {
  const { hasSections, hasChallengeBlocks, label } = CONTENT_TYPES[type];
  const items: ReadinessItem[] = [];
  const error = (code: CheckCode, message: string, place: CheckPlace) =>
    items.push({ code, severity: "error", message, place });
  const warning = (code: CheckCode, message: string, place: CheckPlace | null) =>
    items.push({ code, severity: "warning", message, place });
  const movedNote = context.slugUse?.kind === "moved" ? slugNote(context.slugUse) : null;
  const badSlug = slugProblem(draft.slug);

  if (!draft.title.trim()) error("title_missing", "Add a title.", at("title"));
  if (badSlug) error("slug_invalid", badSlug, at("slug"));
  else if (isPlaceholderSlug(draft.slug.trim()))
    error("slug_placeholder", "Give it a real slug: it becomes the page's URL.", at("slug"));
  else if (context.slugUse?.kind === "taken") error("slug_taken", slugInUse(context.slugUse.title), at("slug"));
  else if (movedNote) warning("slug_moved", movedNote, at("slug"));
  if (draft.authorIds.length === 0) error("authors_missing", "Add at least one author.", at("authorIds"));
  if (!draft.excerpt.trim())
    error(
      "excerpt_missing",
      "Write an excerpt: it shows on cards, in search results and in link previews.",
      at("excerpt"),
    );
  else if (draft.excerpt.trim().length < MIN_EXCERPT)
    warning("excerpt_short", "The excerpt is very short. Aim for one or two full sentences.", at("excerpt"));
  if (!draft.coverAssetId) error("cover_missing", "Pick a cover image.", at("coverAssetId"));
  else if (context.coverAlt === null || (context.coverAlt && needsAltText(context.coverAlt)))
    error("cover_missing_alt", "The cover image needs alt text.", at("coverAssetId"));
  if (draft.ogAssetId && context.socialImageType && !fitsShareCard(context.socialImageType))
    warning(
      "social_image_type",
      "Link previews can't show this social image, so they use the generated card. Pick a PNG or JPG.",
      at("ogAssetId"),
    );
  const canonical = canonicalProblem(draft.canonicalUrl);
  if (canonical) error("canonical_invalid", canonical, at("canonicalUrl"));
  items.push(...tooLong(type, draft));

  if (!draft.summary.trim())
    warning("summary_missing", "Add a summary: a short, direct answer at the top. AI assistants quote it.", at("summary"));
  if (draft.categoryIds.length === 0)
    warning("category_missing", "Pick a category so readers can find related posts.", at("categoryIds"));

  if (hasSections) {
    if (draft.sections.length === 0)
      warning("sections_missing", `${label}s read best in sections. Add at least one.`, at("sections"));
    draft.sections.forEach(({ title }, section) => {
      if (!title.trim())
        error("section_title_missing", `Section ${section + 1} needs a title.`, { kind: "section", section });
    });
    if (!draft.difficulty)
      warning("difficulty_missing", "Set a difficulty so readers know what they're in for.", at("difficulty"));
  }

  if (hasChallengeBlocks) {
    // The download block holds what the download box needs; it keeps only valid values.
    const challenge = challengeFromDoc(draft.body);
    if (!challenge.release_slug || !challenge.minecraft_version)
      error(
        "download_missing",
        "Add a Download block with the release slug and Minecraft version.",
        blockPlace(draft.body, CHALLENGE_BLOCKS.download),
      );
    const kinds = ["commands", "settings"] as const;
    const missing = kinds
      .filter((kind) => !hasChallengeBlock(draft.body, CHALLENGE_BLOCKS[kind]))
      .map((kind) => (kind === "commands" ? "Commands" : "Settings"));
    const empty = kinds.find((kind) => challenge[kind].length === 0);
    if (missing.length === 1)
      warning("reference_missing", `Add a ${missing[0]} block, then import it from the README.`, at("body"));
    else if (missing.length === 2)
      warning(
        "reference_missing",
        "Add the Commands and Settings blocks, then import them from the README.",
        at("body"),
      );
    else if (empty)
      warning(
        "reference_empty",
        "No commands or settings yet. Import them from the README.",
        blockPlace(draft.body, CHALLENGE_BLOCKS[empty]),
      );
  }

  const bodies: Doc[] = hasSections ? draft.sections.map((section) => section.body) : [];
  for (const { code, severity, message, section, path, node } of checkAccessibility(draft.body, bodies))
    items.push({ code, severity, message, place: { kind: "block", section: section ?? undefined, path, node } });

  if (context.links !== undefined) items.push(...linkFindings(type, draft, context.links));

  const texts = placedTexts(type, draft);
  for (const { code, message } of toneFindings(texts.map(({ text }) => text)))
    warning(code, message, texts.find(({ text }) => toneIndex(code, text) >= 0)?.place ?? null);
  return items;
}

/** What blocks publishing, one line per problem, with the guide section it is in. */
export function blockingProblems(items: ReadinessItem[]): string[] {
  return items
    .filter((item) => item.severity === "error")
    .map((item) => {
      const { message } = item;
      const section = itemSection(item);
      const where = `Section ${(section ?? 0) + 1}`;
      // "Section 2 needs a title." says it already.
      return section === undefined || message.startsWith(`${where} `) ? message : `${where}: ${message}`;
    });
}

export function canPublish(items: ReadinessItem[]): boolean {
  return !items.some((item) => item.severity === "error");
}
