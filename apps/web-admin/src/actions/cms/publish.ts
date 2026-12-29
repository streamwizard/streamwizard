"use server";

import { z } from "zod";
import { parseFootprint, pathsForChange, tagsForChange, transition, type ContentStatus } from "@repo/cms";
import { contentType } from "@repo/cms/draft/draft-row";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { publishCmsContent, unarchiveCmsContent, unpublishCmsContent } from "@repo/supabase/queries/cms/publishing";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import { logged } from "@/lib/admin-log/logged";
import { CmsError, parseCmsInput, readDone, requireCmsAdmin, toCmsActionError } from "@/lib/cms/action";
import {
  assertPublishable,
  eventBase,
  loadForMove,
  MOVED,
  moveSchema,
  refreshAdmin,
  throwDbError,
  type PublishResult,
} from "@/lib/cms/publish/move-post";
import { publicContentUrl } from "@/lib/cms/publish/publish";
import { revalidateCms } from "@/lib/cms/publish/revalidate";
import { env } from "@/lib/env";

// Moving a post on and off the public site. Every action re-checks on the
// server what the editor already showed (status, lock, publish checks), then
// lets the database function do the move in one transaction, refreshes the
// cached pages it touched and writes a log line. Planning that for later is in
// schedule.ts.

const publishSchema = moveSchema.extend({ minorEdit: z.boolean() });
/** What cms_unpublish returns. `before` is a footprint, for parseFootprint. */
const offSiteSchema = z.object({ before: z.unknown(), lock_version: z.number(), refresh_id: z.number().nullish() });
/** What cms_publish returns. */
const publishedSchema = offSiteSchema.extend({ after: z.unknown(), first_publish: z.boolean() });
const unpublishSchema = moveSchema.extend({ to: z.enum(["draft", "archived"], "Pick draft or archive.") });

/**
 * Publish a draft or archived post, or push a live post's changes ("Update").
 * `minorEdit` keeps the public "Updated" date: for typo fixes.
 */
export async function publishContentAction(
  rawId: string,
  rawLockVersion: number,
  rawMinorEdit = false,
): Promise<PublishResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion, minorEdit } = parseCmsInput(publishSchema, {
      id: rawId,
      lockVersion: rawLockVersion,
      minorEdit: rawMinorEdit,
    });
    const row = await loadForMove(id, lockVersion);
    const type = contentType(row);
    const status = row.status as ContentStatus;
    const update = status === "published";
    const move = transition(status, update ? "update" : "publish", { now: new Date() });
    if (!move.ok) throw new CmsError(move.error);

    await assertPublishable(row);

    const { data, error } = await logged(actor, "cms.publish", { target: id }, () =>
      publishCmsContent(supabaseAdmin, id, actor, lockVersion, update && minorEdit),
    );
    if (error) throwDbError(error);
    const result = readDone(publishedSchema, data);

    // Immediate, not stale-while-revalidate: the next visit is usually the
    // admin's own "View on site", and it has to show what they just pushed.
    const [before, after] = [parseFootprint(result.before), parseFootprint(result.after)];
    await revalidateCms(tagsForChange(before, after), "immediate", {
      indexNow: pathsForChange(before, after),
      queuedId: result.refresh_id,
    });
    const url = publicContentUrl(env.NEXT_PUBLIC_BASE_URL, type, row.slug);
    const base = { ...(await eventBase(id, row, actor)), url };
    await logPlatformEvent(
      supabaseAdmin,
      update
        ? { type: "content.updated", actorUserId: actor, payload: { ...base, minor_edit: minorEdit } }
        : { type: "content.published", actorUserId: actor, payload: { ...base, first_publish: result.first_publish } },
      "cms.publish",
    );
    refreshAdmin(id);
    return { error: null, lockVersion: result.lock_version, url };
  } catch (error) {
    return {
      ...toCmsActionError(error, "publish content", "Couldn't publish. Nothing changed on the site, try again?"),
      lockVersion: null,
      url: null,
    };
  }
}

/** Off the site: back to a draft, or into the archive. Cached pages drop it right away. */
export async function unpublishContentAction(
  rawId: string,
  rawLockVersion: number,
  rawTo: "draft" | "archived",
): Promise<PublishResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion, to } = parseCmsInput(unpublishSchema, { id: rawId, lockVersion: rawLockVersion, to: rawTo });
    const row = await loadForMove(id, lockVersion);
    const move = transition(row.status as ContentStatus, to === "draft" ? "unpublish" : "archive", { now: new Date() });
    if (!move.ok) throw new CmsError(move.error);

    const { data, error } = await logged(actor, to === "draft" ? "cms.unpublish" : "cms.archive", { target: id }, () =>
      unpublishCmsContent(supabaseAdmin, id, actor, lockVersion, to),
    );
    if (error) throwDbError(error);
    const result = readDone(offSiteSchema, data);

    const before = parseFootprint(result.before);
    await revalidateCms(tagsForChange(before, null), "immediate", {
      indexNow: pathsForChange(before, null),
      queuedId: result.refresh_id,
    });
    await logPlatformEvent(
      supabaseAdmin,
      {
        type: to === "draft" ? "content.unpublished" : "content.archived",
        actorUserId: actor,
        payload: await eventBase(id, row, actor),
      },
      "cms.unpublish",
    );
    refreshAdmin(id);
    return { error: null, lockVersion: result.lock_version, url: null };
  } catch (error) {
    return {
      ...toCmsActionError(error, "unpublish content", "Couldn't take it off the site. Try again?"),
      lockVersion: null,
      url: null,
    };
  }
}

/** Archived back to a draft. It wasn't on the site, so nothing there changes. */
export async function unarchiveContentAction(rawId: string, rawLockVersion: number): Promise<PublishResult> {
  try {
    const actor = await requireCmsAdmin();
    const { id, lockVersion } = parseCmsInput(moveSchema, { id: rawId, lockVersion: rawLockVersion });
    const row = await loadForMove(id, lockVersion);
    const move = transition(row.status as ContentStatus, "unarchive", { now: new Date() });
    if (!move.ok) throw new CmsError(move.error);

    const data = await logged(actor, "cms.unarchive", { target: id }, async () => {
      const unarchived = await unarchiveCmsContent(supabaseAdmin, id, actor, lockVersion);
      if (unarchived.error) throwDbError(unarchived.error);
      if (!unarchived.data) throw new CmsError(MOVED);
      return unarchived.data;
    });
    refreshAdmin(id);
    return { error: null, lockVersion: data.lock_version, url: null };
  } catch (error) {
    return {
      ...toCmsActionError(error, "unarchive content", "Couldn't move it back to drafts. Try again?"),
      lockVersion: null,
      url: null,
    };
  }
}
