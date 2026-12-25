"use server";

import { z } from "zod";
import { PREVIEW_LABEL_MAX } from "@repo/cms";
import { createPreviewToken, hashPreviewToken, isPreviewDuration, toPgBytea } from "@repo/cms/preview-token";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  extendCmsEditorPreviewToken,
  insertCmsPreviewToken,
  listActiveCmsPreviewTokens,
  revokeCmsPreviewToken,
  revokeSharedCmsPreviewTokens,
  type CmsPreviewTokenInput,
} from "@repo/supabase/queries/cms/preview";
import { logged } from "@/lib/admin-log/logged";
import { CmsError, parseCmsInput, requireCmsAdmin, toCmsActionError, type CmsActionResult } from "@/lib/cms/action";
import { loadCmsPeople } from "@/lib/cms/people";
import { env } from "@/lib/env";
import { cmsIdSchema } from "@/schemas/cms";
import type { CmsPreviewLink } from "@/types/cms";

// Preview links: show a draft on the real site. The editor makes its own, for
// the admin working on the draft: they work for an hour and the open pane keeps
// extending its one. Shared links go to someone else and end when the admin
// who made them said. The token is shown once; only its hash is stored.

const HOUR_MS = 60 * 60 * 1000;
const EDITOR_LINK_MS = HOUR_MS;

const idSchema = cmsIdSchema("That post doesn't exist anymore.");

const createSchema = z.object({
  contentId: idSchema,
  hours: z.custom<number>((value) => typeof value === "number" && isPreviewDuration(value), "Pick 1 hour, 24 hours or 7 days."),
  label: z
    .string()
    .trim()
    .max(PREVIEW_LABEL_MAX, `Say what it's for in up to ${PREVIEW_LABEL_MAX} characters.`)
    .transform((label) => label || null),
});
const linkSchema = z.object({ contentId: idSchema, id: idSchema });

interface CreatePreviewResult extends CmsActionResult {
  url: string | null;
  link: CmsPreviewLink | null;
}

interface EditorPreviewResult extends CmsActionResult {
  url: string | null;
  id: string | null;
}

interface ExtendPreviewResult extends CmsActionResult {
  /** False when the link stopped working: it ran out, or was turned off. */
  extended: boolean;
}

async function makeLink(input: Omit<CmsPreviewTokenInput, "tokenHash" | "expiresAt">, worksForMs: number) {
  if (!env.NEXT_PUBLIC_BASE_URL) throw new CmsError("Preview links need NEXT_PUBLIC_BASE_URL in this environment.");
  const token = createPreviewToken();
  const { data, error } = await insertCmsPreviewToken(supabaseAdmin, {
    ...input,
    tokenHash: toPgBytea(hashPreviewToken(token)),
    expiresAt: new Date(Date.now() + worksForMs).toISOString(),
  });
  if (error) throw error;
  return { url: new URL(`/preview/${token}`, env.NEXT_PUBLIC_BASE_URL).toString(), row: data };
}

/** A shared link as the Share dialog shows it. */
function toPreviewLink(
  row: Awaited<ReturnType<typeof makeLink>>["row"],
  personOf: Awaited<ReturnType<typeof loadCmsPeople>>,
): CmsPreviewLink {
  return {
    id: row.id,
    label: row.label,
    madeBy: personOf(row.created_by)?.name ?? null,
    expiresAt: row.expires_at,
    lastOpenedAt: row.last_opened_at,
  };
}

/** A link for the admin working on the draft: the pane next to the editor, or the Preview button. */
export async function createEditorPreviewLinkAction(rawContentId: string): Promise<EditorPreviewResult> {
  try {
    const actor = await requireCmsAdmin();
    const contentId = parseCmsInput(idSchema, rawContentId);
    const { url, row } = await logged(actor, "cms.preview", { target: contentId }, () =>
      makeLink({ contentId, createdBy: actor, purpose: "editor", label: null }, EDITOR_LINK_MS),
    );
    return { error: null, url, id: row.id };
  } catch (error) {
    return { ...toCmsActionError(error, "create preview", "Couldn't make a preview link. Try again?"), url: null, id: null };
  }
}

/** Another hour for the pane's own link. Shared links and other admins' links are never extended. */
export async function extendEditorPreviewLinkAction(rawContentId: string, rawId: string): Promise<ExtendPreviewResult> {
  try {
    const actor = await requireCmsAdmin();
    const { contentId, id } = parseCmsInput(linkSchema, { contentId: rawContentId, id: rawId });
    const expiresAt = new Date(Date.now() + EDITOR_LINK_MS).toISOString();
    const { data, error } = await logged(actor, "cms.preview", { target: contentId }, () =>
      extendCmsEditorPreviewToken(supabaseAdmin, { id, contentId, createdBy: actor, expiresAt }),
    );
    if (error) throw error;
    return { error: null, extended: data !== null };
  } catch (error) {
    return { ...toCmsActionError(error, "extend preview", "Couldn't extend the preview link."), extended: false };
  }
}

/** A link to send to someone. */
export async function createPreviewLinkAction(
  rawContentId: string,
  rawHours: number,
  rawLabel: string,
): Promise<CreatePreviewResult> {
  try {
    const actor = await requireCmsAdmin();
    const { contentId, hours, label } = parseCmsInput(createSchema, {
      contentId: rawContentId,
      hours: rawHours,
      label: rawLabel,
    });
    // Before the link is made: it can only be shown once, so nothing may fail after that.
    const personOf = await loadCmsPeople([actor]);
    const { url, row } = await logged(actor, "cms.create-preview-link", { target: contentId }, () =>
      makeLink({ contentId, createdBy: actor, purpose: "share", label }, hours * HOUR_MS),
    );
    return { error: null, url, link: toPreviewLink(row, personOf) };
  } catch (error) {
    return {
      ...toCmsActionError(error, "create preview", "Couldn't make a preview link. Try again?"),
      url: null,
      link: null,
    };
  }
}

/** The shared links that still work. */
export async function listPreviewLinksAction(
  contentId: string,
): Promise<{ error: string | null; links: CmsPreviewLink[] }> {
  try {
    await requireCmsAdmin();
    // A post that doesn't exist has no links: an empty list, not an error.
    const parsed = idSchema.safeParse(contentId);
    if (!parsed.success) return { error: null, links: [] };
    const { data, error } = await listActiveCmsPreviewTokens(supabaseAdmin, parsed.data);
    if (error) throw error;
    const personOf = await loadCmsPeople((data ?? []).map((row) => row.created_by));
    return { error: null, links: (data ?? []).map((row) => toPreviewLink(row, personOf)) };
  } catch (error) {
    return { ...toCmsActionError(error, "list previews", "Couldn't load the preview links."), links: [] };
  }
}

export async function revokePreviewLinkAction(rawContentId: string, rawId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    // A link that can't exist is already off.
    const parsed = linkSchema.safeParse({ contentId: rawContentId, id: rawId });
    if (!parsed.success) return { error: null };
    const { contentId, id } = parsed.data;
    const { error } = await logged(actor, "cms.revoke-preview-link", { target: contentId }, () => revokeCmsPreviewToken(supabaseAdmin, id, contentId));
    if (error) throw error;
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "revoke preview", "Couldn't turn that link off. Try again?");
  }
}

/** Turns off every shared link of a post, also one another admin made a moment ago. */
export async function revokeAllPreviewLinksAction(rawContentId: string): Promise<CmsActionResult> {
  try {
    const actor = await requireCmsAdmin();
    const contentId = parseCmsInput(idSchema, rawContentId);
    const { error } = await logged(actor, "cms.revoke-preview-links", { target: contentId }, () => revokeSharedCmsPreviewTokens(supabaseAdmin, contentId));
    if (error) throw error;
    return { error: null };
  } catch (error) {
    return toCmsActionError(error, "revoke previews", "Couldn't turn the links off. Try again?");
  }
}
