"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { cmsTags, isValidSlug, MAX_BIO_LENGTH, parseSocialLinks, slugify } from "@repo/cms";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listUsers } from "@repo/supabase/queries/users/admin-users";
import { saveCmsAuthor, setCmsAuthorDeleted } from "@repo/supabase/queries/cms/authors";
import { logged } from "@/lib/admin-log/logged";
import {
  CmsError,
  isUniqueViolation,
  parseCmsInput,
  requireCmsAdmin,
  throwContentError,
  toCmsActionError,
  type CmsActionResult,
} from "@/lib/cms/action";
import { refreshChange, savedSchema } from "@/lib/cms/publish/refresh-change";
import { userAvatarUrl, userDisplayName } from "@/lib/users/users";
import { cmsIdSchema } from "@/schemas/cms";
import type { CmsAccountOption } from "@/types/cms";

// Content section: who wrote what. An author is a public profile, optionally
// linked to a StreamWizard account (the link stays private).

const AUTHORS_PATH = "/content/authors";
const GONE = "That author doesn't exist anymore. Go back to the list.";

const idSchema = cmsIdSchema(GONE);
const nameSchema = z
  .string()
  .trim()
  .min(1, "Give the author a name, up to 80 characters.")
  .max(80, "Give the author a name, up to 80 characters.");
const MAX_SOCIAL_LINKS = 20;

const authorSchema = z.object({
  name: z.string().trim().min(1, "Give the author a name.").max(80, "Keep the name under 80 characters."),
  slug: z.string().trim().max(80, "Keep the slug under 80 characters."),
  roleTitle: z.string().trim().max(80, "Keep the role under 80 characters."),
  bio: z.string().trim().max(MAX_BIO_LENGTH, `Keep the bio under ${MAX_BIO_LENGTH} characters.`),
  avatarAssetId: cmsIdSchema("That image doesn't exist anymore. Pick another one.").nullable(),
  userId: cmsIdSchema("That account doesn't exist anymore. Search again.").nullable(),
  socialLinks: z
    .record(z.string().max(40), z.string().max(2048, "That link is too long."))
    .refine((links) => Object.keys(links).length <= MAX_SOCIAL_LINKS, "That's too many links."),
});

type AuthorInput = z.input<typeof authorSchema>;

const setDeletedSchema = z.object({ id: idSchema, deleted: z.boolean() });
const searchSchema = z.string().trim().max(200, "Keep the search under 200 characters.");

interface CreateAuthorResult extends CmsActionResult {
  id: string | null;
}

const BLANK = { role_title: null, bio: null, avatar_asset_id: null, social_links: {}, user_id: null };

/** Creates the author with a free slug from the name; details come on its page. */
export async function createAuthorAction(name: string): Promise<CreateAuthorResult> {
  try {
    const actor = await requireCmsAdmin();
    const trimmed = parseCmsInput(nameSchema, name);
    const base = slugify(trimmed) || "author";
    const cacheTags = [cmsTags.taxonomy];

    const { id, refresh_id, mode } = await logged(actor, "cms.create-author", (saved) => ({ target: saved.id }), async () => {
      for (let n = 1; n <= 20; n++) {
        const slug = n === 1 ? base : `${base}-${n}`;
        const { data, error } = await saveCmsAuthor(supabaseAdmin, null, { ...BLANK, name: trimmed, slug }, cacheTags);
        if (isUniqueViolation(error)) continue;
        if (error) throw error;
        return savedSchema.parse(data);
      }
      throw new CmsError("Couldn't find a free slug for that name. Try a longer name.");
    });
    // The site skips an author it doesn't know yet on the posts they're on.
    await refreshChange(refresh_id, cacheTags, mode);
    revalidatePath(AUTHORS_PATH);
    return { error: null, id };
  } catch (error) {
    return { ...toCmsActionError(error, "create author", "Couldn't create the author. Try again?"), id: null };
  }
}

export async function saveAuthorAction(rawId: string, input: AuthorInput): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const id = parseCmsInput(idSchema, rawId);
    const data = parseCmsInput(authorSchema, input, "Check the fields.");
    if (!isValidSlug(data.slug))
      throw new CmsError("Slugs use lowercase letters, numbers and single dashes, like jochem.");
    const social = parseSocialLinks(data.socialLinks);
    if (social.error) throw new CmsError(social.error);

    const cacheTags = [cmsTags.taxonomy, cmsTags.author(id)];
    const row = {
      name: data.name,
      slug: data.slug,
      role_title: data.roleTitle || null,
      bio: data.bio || null,
      avatar_asset_id: data.avatarAssetId,
      user_id: data.userId,
      social_links: social.links,
    };
    const { data: saved, error } = await logged(actor, "cms.save-author", { target: id }, () =>
      saveCmsAuthor(supabaseAdmin, id, row, cacheTags),
    );
    if (isUniqueViolation(error)) {
      const detail = typeof error?.message === "string" ? error.message : "";
      throw new CmsError(
        detail.includes("user_id")
          ? "That account is already linked to another author."
          : `Another author already uses the slug "${data.slug}".`,
      );
    }
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });

    const { refresh_id, mode } = savedSchema.parse(saved);
    await refreshChange(refresh_id, cacheTags, mode);
    revalidatePath(AUTHORS_PATH, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "save author", "Couldn't save the author. Try again?");
  }
}

/** Soft delete: posts keep the credit, the public author page goes away. */
export async function setAuthorDeletedAction(rawId: string, rawDeleted: boolean): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, deleted } = parseCmsInput(setDeletedSchema, { id: rawId, deleted: rawDeleted });
    const cacheTags = [cmsTags.taxonomy, cmsTags.author(id)];
    const { data: refreshId, error } = await logged(actor, deleted ? "cms.delete-author" : "cms.restore-author", { target: id }, () =>
      setCmsAuthorDeleted(supabaseAdmin, id, deleted, cacheTags),
    );
    if (isUniqueViolation(error))
      throw new CmsError("Another author took this slug in the meantime. Change theirs or this one first.");
    if (error) throwContentError(error, { conflict: GONE, notFound: GONE });
    await refreshChange(refreshId, cacheTags, "immediate");
    revalidatePath(AUTHORS_PATH, "layout");
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "delete author", "Couldn't update the author. Try again?");
  }
}

/** Accounts to link an author to: name, email, Twitch login or id. */
export async function searchAuthorAccountsAction(
  query: string,
): Promise<{ error: string | null; accounts: CmsAccountOption[] }> {
  try {
    await requireCmsAdmin();
    const search = parseCmsInput(searchSchema, query);
    if (search.length < 2) return { error: null, accounts: [] };
    const { users } = await listUsers(supabaseAdmin, { search }, 1, 8);
    return {
      error: null,
      accounts: users.map((user) => ({
        id: user.id,
        name: userDisplayName(user),
        email: user.email,
        avatarUrl: userAvatarUrl(user),
      })),
    };
  } catch (error) {
    return { ...toCmsActionError(error, "search accounts", "Couldn't search accounts. Try again?"), accounts: [] };
  }
}
