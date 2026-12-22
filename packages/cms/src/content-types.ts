// Every kind of post the CMS has, and what is different about it. Paths, cache
// tags, checks and Zod enums are built from this list, so a new type starts
// here. After that the type check names each place that needs a decision.

interface ContentTypeInfo {
  /** Where its posts live on the public site. */
  basePath: `/${string}`;
  /** In a sentence: "1 post", "More posts". */
  noun: { one: string; many: string };
  /** On its own: "Blog post". */
  label: string;
  /** Next to a title, where there's little room: "Blog". */
  badge: string;
  /** The schema.org type its page describes itself as. */
  schemaOrg: "BlogPosting" | "TechArticle" | "SoftwareApplication";
  /** Written in sections after an intro, with a difficulty, a time to complete and things to have before you start. */
  hasSections: boolean;
  /** Its body takes the Minecraft challenge blocks, and the site shows what is in them (cms_content.challenge). */
  hasChallengeBlocks: boolean;
  /** An admin can open it for comments from readers. */
  hasReaderComments: boolean;
}

export const CONTENT_TYPES = {
  blog: {
    basePath: "/blog",
    noun: { one: "post", many: "posts" },
    label: "Blog post",
    badge: "Blog",
    schemaOrg: "BlogPosting",
    hasSections: false,
    hasChallengeBlocks: false,
    hasReaderComments: true,
  },
  guide: {
    basePath: "/guides",
    noun: { one: "guide", many: "guides" },
    label: "Guide",
    badge: "Guide",
    schemaOrg: "TechArticle",
    hasSections: true,
    hasChallengeBlocks: false,
    hasReaderComments: true,
  },
  challenge: {
    basePath: "/minecraft-challenges",
    noun: { one: "challenge", many: "challenges" },
    label: "Challenge",
    badge: "Challenge",
    schemaOrg: "SoftwareApplication",
    hasSections: false,
    hasChallengeBlocks: true,
    hasReaderComments: false,
  },
} as const satisfies Record<string, ContentTypeInfo>;

export type ContentType = keyof typeof CONTENT_TYPES;

/** In the order of the list. For loops, menus and `z.enum`. */
export const CONTENT_TYPE_IDS = Object.keys(CONTENT_TYPES) as [ContentType, ...ContentType[]];

export function isContentType(value: unknown): value is ContentType {
  return typeof value === "string" && Object.hasOwn(CONTENT_TYPES, value);
}

const unknownType = (value: unknown) => new Error(`Unknown content type: ${JSON.stringify(value)}`);

/** A database `type` value as a ContentType. Throws on one that isn't in the list, for example from a newer deploy. */
export function asContentType(value: unknown): ContentType {
  if (isContentType(value)) return value;
  throw unknownType(value);
}

/**
 * For lists of posts of any type: one row of an unknown type is left out and
 * handed to `onUnknown` (for Sentry), so it doesn't take the others with it.
 */
export function withKnownType<Row extends { type: unknown }>(
  rows: readonly Row[],
  onUnknown: (error: unknown) => void,
): (Row & { type: ContentType })[] {
  return rows.filter((row): row is Row & { type: ContentType } => {
    if (isContentType(row.type)) return true;
    onUnknown(unknownType(row.type));
    return false;
  });
}
