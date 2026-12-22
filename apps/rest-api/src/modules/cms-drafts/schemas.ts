import { z } from "zod";
import { CONTENT_TYPE_IDS, isValidSlug } from "@repo/cms";
import { plainTextProblem, type TextProblem } from "@repo/cms/agent/agent-text";
import { LIMITS } from "@repo/cms/draft/content-draft";

// What an AI agent may send. Every object is strict: a field that isn't here
// ("status", "publishAt", "noindex") is refused by name, not ignored.

/** Plain text on one line, within the same limits a post has when it goes live. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .superRefine((value, context) => {
      const problem = plainTextProblem(value);
      if (problem) context.addIssue({ code: "custom", message: problem });
    });

/** Markdown, or a document in our own format. What is in it is checked by readAgentText. */
const body = z.union([z.string(), z.record(z.string(), z.unknown())], {
  error: "Send Markdown as text, or a document.",
});

const section = z.strictObject({ title: line(LIMITS.sectionTitle).min(1), body });

/** The text of a post, all of it optional. */
const textFields = {
  excerpt: line(LIMITS.excerpt).optional(),
  summary: line(LIMITS.summary).optional(),
  seoTitle: line(LIMITS.seoTitle).optional(),
  seoDescription: line(LIMITS.seoDescription).optional(),
};

const prerequisites = z.array(line(LIMITS.prerequisite).min(1)).max(LIMITS.prerequisites);

const slug = z.string().refine(isValidSlug, "Use lowercase letters, numbers and single dashes, like obs-setup.");

/** Challenges are left out: their data comes from the release and the README, in the editor. */
export const newDraftSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("blog"), title: line(LIMITS.title).min(1), slug: slug.optional(), ...textFields, body }),
  z.strictObject({
    type: z.literal("guide"),
    title: line(LIMITS.title).min(1),
    slug: slug.optional(),
    ...textFields,
    /** The introduction, above the first section. */
    body,
    sections: z.array(section).max(LIMITS.sections).optional(),
    difficulty: z.enum(["beginner", "intermediate", "advanced"]).optional(),
    estimatedMinutes: z.number().int().min(1).max(LIMITS.estimatedMinutes).optional(),
    prerequisites: prerequisites.optional(),
  }),
]);
export type NewDraft = z.infer<typeof newDraftSchema>;

/**
 * A change to a post. What is left out stays as it is. `sections` is the whole
 * list in its new order: a section with only its id stays, one that isn't in
 * the list goes, and one without an id is new.
 */
export const proposalSchema = z.strictObject({
  /** From reading the post: the version of the text the change was made on. */
  contentVersion: z.number().int().min(0),
  /** Why, for whoever decides. */
  note: line(300).optional(),
  title: line(LIMITS.title).min(1).optional(),
  ...textFields,
  body: body.optional(),
  sections: z
    .array(z.strictObject({ id: z.guid().optional(), title: section.shape.title.optional(), body: body.optional() }))
    .max(LIMITS.sections)
    .optional(),
  prerequisites: prerequisites.optional(),
});
export type Proposal = z.infer<typeof proposalSchema>;

export const listQuerySchema = z.strictObject({
  type: z.enum(CONTENT_TYPE_IDS).optional(),
  status: z.enum(["draft", "scheduled", "published", "archived"]).optional(),
  page: z.coerce.number().int().min(1).max(1_000).default(1),
});
export type ListQuery = z.infer<typeof listQuerySchema>;

/** Zod's findings in the shape of every other problem with what an agent sent. */
export function shapeProblems(error: z.ZodError): TextProblem[] {
  return error.issues.flatMap((issue) => {
    const where = issue.path.join(".");
    if (issue.code !== "unrecognized_keys") return [{ where, message: issue.message }];
    return issue.keys.map((key) => ({
      where: where ? `${where}.${key}` : key,
      message: "An agent can't set this. Leave it out.",
    }));
  });
}
