// Turns what the CMS database functions raise into something an admin can
// act on. Pure.

import { SLUG_FORMAT, slugInUse } from "@repo/cms/publish/slug-use";

export type ContentFailure =
  | { kind: "conflict" }
  | { kind: "not_found" }
  | { kind: "message"; message: string }
  | { kind: "unknown" };

interface DbError {
  code?: string;
  message?: string;
  details?: string;
}

const INVALID_MESSAGES: [RegExp, string][] = [
  [/^at least one author/, "Add at least one author."],
  [/^a title is required/, "Give it a title first."],
  [/^only guides have sections/, "Only guides have sections."],
  [/belongs to another post/, "A section got mixed up with another post. Reload the page."],
  [/^the post isn't on the site/, "This post isn't on the site, so there's nothing to go back to."],
  [/^there are no changes to schedule/, "There's nothing to schedule: your draft is what's on the site."],
  [/^this post has no planned update/, "That planned update is gone. Reload the page to see what's live."],
  [/^the publish time has to be in the future/, "Pick a time in the future."],
  [/^the slug needs/, SLUG_FORMAT],
  [/^the canonical URL has to/, "The canonical URL has to start with https://."],
];

export function classifyContentError(error: unknown): ContentFailure {
  if (!error || typeof error !== "object") return { kind: "unknown" };
  const { code, message = "", details = "" } = error as DbError;
  if (message === "cms_conflict") return { kind: "conflict" };
  if (message === "cms_not_found") return { kind: "not_found" };
  if (message.startsWith("cms_invalid: ")) {
    const reason = message.slice("cms_invalid: ".length);
    const holder = /^the slug is already used by "(.*)"$/s.exec(reason)?.[1];
    if (holder !== undefined) return { kind: "message", message: slugInUse(holder) };
    const known = INVALID_MESSAGES.find(([pattern]) => pattern.test(reason));
    return { kind: "message", message: known?.[1] ?? `Can't do that: ${reason}.` };
  }
  if (code === "23505" && `${message} ${details}`.includes("slug")) {
    return { kind: "message", message: "Another post of this type already uses that slug. Pick a different one." };
  }
  return { kind: "unknown" };
}
