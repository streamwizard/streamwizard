import { getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import type { ContentDraft } from "@/lib/cms/draft";
import { CONTENT_TYPES, sanitizeDoc, type ContentType, type Doc } from "@repo/cms";
import { cmsExtensions } from "@/components/content/editor/blocks/extensions";

// Tiptap shows an empty document when it can't read the one it is given, and
// the next autosave would store that. This asks first.
//
// Not Tiptap's enableContentCheck: that also refuses what it reads fine, such
// as the empty body of every new post.

const schemas = new Map<boolean, Schema>();

/** Only a challenge's body takes the challenge blocks, so it has a schema of its own. */
function schemaFor(challenge: boolean): Schema {
  const known = schemas.get(challenge);
  if (known) return known;
  const schema = getSchema(cmsExtensions("", { challenge }));
  schemas.set(challenge, schema);
  return schema;
}

/** What a guide section's editor can hold. */
export const sectionSchema = () => schemaFor(false);

function isReadable(doc: Doc, schema: Schema): boolean {
  try {
    schema.nodeFromJSON(doc);
    return true;
  } catch {
    return false;
  }
}

/** Whether the editors can show every block in this draft. False means: don't let it be edited here. */
export function isReadableDraft(type: ContentType, draft: Pick<ContentDraft, "body" | "sections">): boolean {
  return (
    isReadable(draft.body, schemaFor(CONTENT_TYPES[type].hasChallengeBlocks)) &&
    draft.sections.every((section) => isReadable(section.body, sectionSchema()))
  );
}

/** What the editors show of a draft they can't show all of. */
export function readablePart(draft: ContentDraft): ContentDraft {
  const part = (doc: Doc) => sanitizeDoc(doc).doc;
  return {
    ...draft,
    body: part(draft.body),
    sections: draft.sections.map((section) => ({ ...section, body: part(section.body) })),
  };
}
