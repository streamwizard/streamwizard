import { z } from "zod";
import {
  CHALLENGE_LINK_HOSTS,
  CHALLENGE_LOADERS,
  CONTENT_TYPES,
  MAX_CHALLENGE_COMMANDS,
  MAX_CHALLENGE_SETTINGS,
  MAX_CHALLENGE_TEXT_LENGTH,
  MAX_CHALLENGE_TOKEN_LENGTH,
  MAX_GALLERY_IMAGES,
  MAX_INSTALL_NOTES_LENGTH,
  isChallengeLink,
  isValidEmbedId,
  isValidMinecraftVersion,
  isValidSlug,
  type ChallengeLinkKind,
} from "@repo/cms";
import { guidSchema, isGuid } from "@repo/schemas/ids";

// Argument schemas shared by the Content section's server actions.

/** A database id (any 8-4-4-4-12 hex id), failing with `message`: usually
 * "that thing doesn't exist anymore", since a bad id can't name a real row. */
export function cmsIdSchema(message: string) {
  return z.custom<string>(isGuid, message);
}

/** The optimistic lock a post carries (cms_content.lock_version, an int4). */
export const lockVersionSchema = z.number().int().min(0).max(2_147_483_647);

export const contentTypeSchema = z.enum(CONTENT_TYPES, "Pick blog post, guide or challenge.");

// A challenge's extra fields. The editor checks each field with these as it is
// typed and only keeps values that pass, so a save never fails halfway
// through a word. Empty strings mean "not set yet" (an empty release slug
// follows the post's slug, see lib/cms/challenge.ts).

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

export const challengeVideoSchema = z
  .object({
    provider: z.literal("youtube", "Only YouTube videos work here."),
    id: z.string().refine((id) => isValidEmbedId("youtube", id), "That isn't a YouTube video id."),
  })
  .nullable();

// Commands and settings come from the challenge's README (see
// lib/cms/challenge-readme.ts), so these limits only catch a README that grew
// far past what a page can show.

const challengeToken = (what: string) =>
  z.string().trim().max(MAX_CHALLENGE_TOKEN_LENGTH, `Keep ${what} under ${MAX_CHALLENGE_TOKEN_LENGTH} characters.`);
const challengeText = z
  .string()
  .trim()
  .max(MAX_CHALLENGE_TEXT_LENGTH, `Keep descriptions under ${MAX_CHALLENGE_TEXT_LENGTH} characters.`);

export const challengeCommandSchema = z.object({
  command: challengeToken("commands").refine((command) => command.startsWith("/"), "Commands start with a slash, like /challenge start."),
  description: challengeText,
});

export const challengeSettingSchema = z.object({
  category: challengeToken("group names").min(1, "Every setting needs a group, like round."),
  name: challengeToken("setting names").min(1, "Every setting needs a name."),
  default: challengeToken("default values"),
  description: challengeText,
  config_key: challengeToken("config keys"),
});

export const challengeFieldsSchema = z.object({
  release_slug: releaseSlugSchema,
  loader: z.enum(CHALLENGE_LOADERS, "Pick Paper plugin or Fabric mod."),
  minecraft_version: minecraftVersionSchema,
  // An empty link means "remove it": it is dropped rather than stored.
  links: z
    .object({
      modrinth: challengeLinkSchema("modrinth").optional(),
      hangar: challengeLinkSchema("hangar").optional(),
      curseforge: challengeLinkSchema("curseforge").optional(),
    })
    .transform((links) => {
      const kept: Partial<Record<ChallengeLinkKind, string>> = {};
      for (const [kind, url] of Object.entries(links) as [ChallengeLinkKind, string | undefined][]) {
        if (url) kept[kind] = url;
      }
      return kept;
    }),
  video: challengeVideoSchema,
  gallery: z
    .array(z.object({ asset_id: guidSchema }))
    .max(MAX_GALLERY_IMAGES, `The gallery holds up to ${MAX_GALLERY_IMAGES} images.`)
    .refine(
      (gallery) => new Set(gallery.map((item) => item.asset_id)).size === gallery.length,
      "An image can only be in the gallery once.",
    ),
  install_notes: z
    .string()
    .max(MAX_INSTALL_NOTES_LENGTH, `Install notes fit ${MAX_INSTALL_NOTES_LENGTH} characters.`),
  // Drafts saved before these existed have neither: read them as empty.
  commands: z
    .array(challengeCommandSchema)
    .max(MAX_CHALLENGE_COMMANDS, `A challenge lists up to ${MAX_CHALLENGE_COMMANDS} commands.`)
    .default([]),
  settings: z
    .array(challengeSettingSchema)
    .max(MAX_CHALLENGE_SETTINGS, `A challenge lists up to ${MAX_CHALLENGE_SETTINGS} settings.`)
    .default([]),
});
