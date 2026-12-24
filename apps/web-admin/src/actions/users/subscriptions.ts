"use server";

import { z } from "zod";
import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";

import { BAD_INPUT, toActionError } from "@/lib/actions/action-error";
import { logged } from "@/lib/admin-log/logged";
import { requireAdminContext, type AdminContext } from "@/lib/auth/admin-context";
import { actorIdentity, eventIdentity } from "@/lib/platform-events";
import { applyCloudObsPlan, CLOUD_OBS_PRODUCT_ID } from "@/lib/users/cloud-obs-access";
import { applyDiscordBotAccess, readActiveServers } from "@/lib/users/discord-bot-access";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { logPlatformEvent } from "@repo/supabase/queries/platform/events";
import {
  cancelSubscription,
  cancelSubscriptions,
  DISCORD_BOT_PRODUCT,
  getUncanceledSubscriptionsForUser,
  getPlanLimits,
  getPlanProductId,
  getPlanWithProduct,
  getSubscriptionWithPlan,
  updateSubscriptionGrant,
  upsertSubscriptionGrant,
} from "@repo/supabase/queries/subscriptions/subscriptions";
import { updateObsInstancesByUser } from "@repo/supabase/queries/obs-nodes/instances";
import { revalidatePath } from "next/cache";
import type { ResultWithWarnings } from "@/types/users";

const SUBSCRIPTIONS_PATH = "/subscriptions";

/** The grants screen, every /users page and the Discord bot's invites, which show the same plans. */
function revalidateGrants() {
  revalidatePath(SUBSCRIPTIONS_PATH);
  revalidatePath("/users", "layout");
  revalidatePath("/discord/servers");
}

const GRANT_FAILED = "Couldn't grant the plan. Try again?";
const REVOKE_FAILED = "Couldn't revoke the plan. Try again?";
const UPDATE_FAILED = "Couldn't update the plan. Try again?";
const NO_PLAN = "That plan doesn't exist anymore. Reload the page.";

const failure = (error: string | null): ResultWithWarnings => ({ error, warnings: [] });

// The moment the plan ends (lib/users/plan-expiry.ts turns the picked day into
// one); "" or null means no expiry.
const expirySchema = z
  .union([z.iso.datetime({ offset: true }), z.literal("")])
  .nullable()
  .transform((value) => value || null);
const noteSchema = z
  .string()
  .max(1000)
  .nullable()
  .transform((value) => value || null);
const grantSchema = z.object({
  userId: guidSchema,
  // plans.id is a text key ("cloud_obs_basic"), not a uuid.
  planId: z.string().min(1).max(100),
  status: z.enum(["active", "trialing"]),
  expiresAt: expirySchema,
  note: noteSchema,
});
const updateSchema = z.object({
  subscriptionId: guidSchema,
  status: z.enum(["active", "trialing", "past_due"]),
  /** Left out: the end stays as it is. */
  expiresAt: expirySchema.optional(),
  note: noteSchema,
});

/** Runs a grant change with the admin gate, input parse and catch-all every action here shares. */
async function runGrantChange<T>(
  schema: z.ZodType<T>,
  input: unknown,
  tag: string,
  fallback: string,
  run: (ctx: AdminContext, input: T) => Promise<ResultWithWarnings>,
): Promise<ResultWithWarnings> {
  try {
    const ctx = await requireAdminContext();
    const parsed = schema.safeParse(input);
    if (!parsed.success) return failure(BAD_INPUT);
    return await run(ctx, parsed.data);
  } catch (error) {
    return failure(toActionError(error, tag, fallback).error);
  }
}

export async function grantSubscriptionAction(
  userId: string,
  planId: string,
  status: "active" | "trialing",
  expiresAt: string | null,
  note: string | null,
): Promise<ResultWithWarnings> {
  return runGrantChange(grantSchema, { userId, planId, status, expiresAt, note }, "subscriptions.grant", GRANT_FAILED, grant);
}

async function grant(
  { adminClient, userId: adminUserId }: AdminContext,
  { userId, planId, status, expiresAt, note }: z.infer<typeof grantSchema>,
): Promise<ResultWithWarnings> {
  const productId = await getPlanProductId(adminClient, planId);
  if (!productId) return failure("Plan not found");
  if (expiresAt && new Date(expiresAt) <= new Date()) return failure("That end date has already passed. Pick a later one.");

  const { data: uncanceled, error: readError } = await getUncanceledSubscriptionsForUser(adminClient, userId);
  if (readError) {
    reportError(readError, "subscriptions.grant");
    return failure(GRANT_FAILED);
  }
  const activeServers = productId === DISCORD_BOT_PRODUCT ? await readActiveServers(adminClient, userId) : undefined;

  // The new plan first, then the ones it replaces: a step that fails in
  // between leaves two plans, never none. The upsert covers a grant they
  // already had for this same plan.
  const { error } = await logged(adminUserId, "subscriptions.grant", { userId, target: planId }, () =>
    upsertSubscriptionGrant(adminClient, {
      user_id: userId,
      plan_id: planId,
      status,
      granted_by: adminUserId,
      grant_note: note,
      current_period_end: expiresAt,
    }),
  );
  if (error) {
    reportError(error, "subscriptions.grant");
    return failure(GRANT_FAILED);
  }

  const warnings: string[] = [];
  let replaced = uncanceled.filter((s) => s.plans.product_id === productId && s.plan_id !== planId);
  if (replaced.length > 0) {
    const { error: cancelError } = await cancelSubscriptions(
      adminClient,
      replaced.map((s) => s.id),
    );
    if (cancelError) {
      reportError(cancelError, "subscriptions.grant-replace", { userId });
      warnings.push("Their old plan is still active next to the new one. Revoke it on the Plans tab.");
      replaced = [];
    }
  }

  await logGrant(adminClient, { userId, planId, productId, status, expiresAt, adminUserId, replaced });

  // Re-apply the new plan to the user's existing cloud-OBS instances so an
  // upgrade/downgrade takes effect on their next start: the profile folder
  // (config_template) and the resource snapshot the resume path reads from the
  // row. A running instance keeps its current container until it next restarts.
  // The subscription is already granted, so a failure here is a warning.
  if (productId === CLOUD_OBS_PRODUCT_ID) {
    try {
      const limits = await getPlanLimits(adminClient, planId);
      if (!limits) throw new Error(`No limits for plan ${planId}`);
      await updateObsInstancesByUser(adminClient, userId, {
        config_template: limits.config_template ?? null,
        resolution: limits.resolution,
        memory_mb: limits.memory_mb,
        cpu_quota: limits.cpu_quota,
        shm_size: limits.shm_size,
        // limits jsonb calls it vram_mb; the column is vram_allocated_mb.
        vram_allocated_mb: limits.vram_mb,
      });
    } catch (e) {
      reportError(e, "subscriptions.reapply-instances");
      warnings.push("Their Cloud OBS instances still have the old limits. Grant the plan again to retry.");
    }
    warnings.push(...(await applyCloudObsPlan(adminClient, userId)));
  }
  if (activeServers) warnings.push(...(await applyDiscordBotAccess(adminClient, userId, activeServers)));

  revalidateGrants();
  return { error: null, warnings };
}

/** What a plan that ended or changed means for what the user has running, by product. */
async function applyPlanChange(
  client: AdminClient,
  userId: string,
  productId: string | undefined,
  activeServers?: Set<string>,
): Promise<string[]> {
  if (productId === CLOUD_OBS_PRODUCT_ID) return applyCloudObsPlan(client, userId);
  if (productId === DISCORD_BOT_PRODUCT) return applyDiscordBotAccess(client, userId, activeServers);
  return [];
}

export async function revokeSubscriptionAction(subscriptionId: string): Promise<ResultWithWarnings> {
  return runGrantChange(guidSchema, subscriptionId, "subscriptions.revoke", REVOKE_FAILED, revoke);
}

async function revoke({ adminClient, userId: adminUserId }: AdminContext, subscriptionId: string): Promise<ResultWithWarnings> {
  // Read first: the log and the clean-up below need to know whose plan it was,
  // so a failed read stops the revoke (runGrantChange reports it).
  const before = await getSubscriptionWithPlan(adminClient, subscriptionId);
  if (!before) return failure(NO_PLAN);
  const { error } = await logged(adminUserId, "subscriptions.revoke", { userId: before.user_id, target: before.plan_id }, () =>
    cancelSubscription(adminClient, subscriptionId),
  );

  if (error) {
    reportError(error, "subscriptions.revoke");
    return failure(REVOKE_FAILED);
  }

  if (before.status !== "canceled") {
    const plan = firstPlan(before.plans);
    const [identity, actor] = await Promise.all([eventIdentity(before.user_id), actorIdentity(adminUserId)]);
    await logPlatformEvent(
      supabaseAdmin,
      {
        type: "subscription.revoked",
        subjectUserId: before.user_id,
        actorUserId: adminUserId,
        payload: {
          ...identity,
          ...actor,
          subscription_id: subscriptionId,
          product_id: plan?.product_id ?? "",
          plan_id: before.plan_id,
          plan_name: plan?.name ?? null,
          status: "canceled",
          expires_at: before.current_period_end,
        },
      },
      "subscriptions.platform-event",
    );
  }

  const warnings = await applyPlanChange(adminClient, before.user_id, firstPlan(before.plans)?.product_id);

  revalidateGrants();
  return { error: null, warnings };
}

export async function updateSubscriptionAction(
  subscriptionId: string,
  updates: {
    status: "active" | "trialing" | "past_due";
    /** Leave it out to keep the end as it is. */
    expiresAt?: string | null;
    note: string | null;
  },
): Promise<ResultWithWarnings> {
  return runGrantChange(updateSchema, { subscriptionId, ...updates }, "subscriptions.update", UPDATE_FAILED, update);
}

async function update(
  { adminClient, userId: adminUserId }: AdminContext,
  { subscriptionId, ...updates }: z.infer<typeof updateSchema>,
): Promise<ResultWithWarnings> {
  const before = await getSubscriptionWithPlan(adminClient, subscriptionId);
  if (!before) return failure(NO_PLAN);
  const expiresAt = updates.expiresAt === undefined ? before.current_period_end : updates.expiresAt;
  const productId = firstPlan(before.plans)?.product_id;
  const activeServers = productId === DISCORD_BOT_PRODUCT ? await readActiveServers(adminClient, before.user_id) : undefined;
  const { error } = await logged(adminUserId, "subscriptions.update", { userId: before.user_id, target: before.plan_id }, () =>
    updateSubscriptionGrant(adminClient, subscriptionId, {
      status: updates.status,
      current_period_end: expiresAt,
      grant_note: updates.note,
    }),
  );

  if (error) {
    reportError(error, "subscriptions.update");
    return failure(UPDATE_FAILED);
  }

  // The grant note is internal and can hold anything, so only status and
  // expiry changes are logged.
  const changes: Record<string, { from: string | null; to: string | null }> = {};
  if (before.status !== updates.status) changes.status = { from: before.status, to: updates.status };
  if (!sameInstant(before.current_period_end, expiresAt)) {
    changes.expires_at = { from: before.current_period_end, to: expiresAt };
  }
  if (Object.keys(changes).length > 0) {
    const plan = firstPlan(before.plans);
    const [identity, actor] = await Promise.all([eventIdentity(before.user_id), actorIdentity(adminUserId)]);
    await logPlatformEvent(
      supabaseAdmin,
      {
        type: "subscription.changed",
        subjectUserId: before.user_id,
        actorUserId: adminUserId,
        payload: {
          ...identity,
          ...actor,
          subscription_id: subscriptionId,
          product_id: plan?.product_id ?? "",
          plan_id: before.plan_id,
          plan_name: plan?.name ?? null,
          status: updates.status,
          expires_at: expiresAt,
          changes,
        },
      },
      "subscriptions.platform-event",
    );
  }
  // past_due is read-only and an expiry in the past ends the plan, so either
  // can leave a running container or usable ingest keys without a plan behind
  // them. A change back to active turns the ingest keys on again.
  const warnings = await applyPlanChange(adminClient, before.user_id, productId, activeServers);

  revalidateGrants();
  return { error: null, warnings };
}

// ── Platform log (SW-334) ────────────────────────────────────────────────────

type AdminClient = AdminContext["adminClient"];

function firstPlan<T>(plans: T | T[] | null): T | null {
  return Array.isArray(plans) ? (plans[0] ?? null) : plans;
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  return new Date(a).getTime() === new Date(b).getTime();
}

async function logGrant(
  client: AdminClient,
  grant: {
    userId: string;
    planId: string;
    productId: string;
    status: "active" | "trialing";
    expiresAt: string | null;
    adminUserId: string;
    replaced: { plan_id: string }[];
  },
) {
  let planName: string | null = null;
  try {
    planName = (await getPlanWithProduct(client, grant.planId))?.name ?? null;
  } catch (e) {
    reportError(e, "subscriptions.load-for-log");
  }
  const [identity, actor] = await Promise.all([eventIdentity(grant.userId), actorIdentity(grant.adminUserId)]);
  await logPlatformEvent(
    supabaseAdmin,
    {
      type: "subscription.granted",
      subjectUserId: grant.userId,
      actorUserId: grant.adminUserId,
      payload: {
        ...identity,
        ...actor,
        product_id: grant.productId,
        plan_id: grant.planId,
        plan_name: planName,
        status: grant.status,
        expires_at: grant.expiresAt || null,
        replaced_plan_ids: grant.replaced.map((s) => s.plan_id),
      },
    },
    "subscriptions.platform-event",
  );
}
