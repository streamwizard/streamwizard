import { z } from "zod";
import {
  CHALLENGE_LINK_HOSTS,
  CONTENT_TYPE_IDS,
  CONTENT_TYPES,
  isChallengeLink,
  isValidMinecraftVersion,
  isValidSlug,
  type ChallengeLinkKind,
} from "@repo/cms";
import { isGuid } from "@repo/schemas/ids";

// Argument schemas shared by the Content section's server actions.

/** A database id (any 8-4-4-4-12 hex id), failing with `message`: usually
 * "that thing doesn't exist anymore", since a bad id can't name a real row. */
export function cmsIdSchema(message: string) {
  return z.custom<string>(isGuid, message);
}

/** The optimistic lock a post carries (cms_content.lock_version, an int4). */
export const lockVersionSchema = z.number().int().min(0).max(2_147_483_647);

const TYPE_NAMES = CONTENT_TYPE_IDS.map((type) => CONTENT_TYPES[type].label.toLowerCase());

export const contentTypeSchema = z.enum(
  CONTENT_TYPE_IDS,
  `Pick ${new Intl.ListFormat("en-GB", { type: "disjunction" }).format(TYPE_NAMES)}.`,
);

// The fields of a challenge's download block. The block checks each one with
// these as it is typed and only keeps values that pass, so a save never fails
// halfway through a word. Empty strings mean "not set yet".

export const CHALLENGE_LINK_NAMES: Record<ChallengeLinkKind, string> = {
  modrinth: "Modrinth",
  hangar: "Hangar",
  curseforge: "CurseForge",
};

const blankOr = (check: (value: string) => boolean) => (value: string) => value === "" || check(value);

export const releaseSlugSchema = z
  .string()
  .trim()
  .max(80, "Keep the release slug under 80 characters.")
  .refine(blankOr(isValidSlug), "Use lowercase letters, numbers and single dashes, like the folder name.");

export const minecraftVersionSchema = z
  .string()
  .trim()
  .max(40, "That's too long for a Minecraft version.")
  .refine(blankOr(isValidMinecraftVersion), "Use a Minecraft version like 26.4.1.");

export function challengeLinkSchema(kind: ChallengeLinkKind) {
  return z
    .string()
    .trim()
    .max(500, "That link is too long.")
    .refine(
      blankOr((url) => isChallengeLink(kind, url)),
      `Paste an https link to ${CHALLENGE_LINK_NAMES[kind]} (${CHALLENGE_LINK_HOSTS[kind]}).`,
    );
}

