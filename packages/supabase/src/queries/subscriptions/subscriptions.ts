import type { SupabaseClient } from "@supabase/supabase-js";
import { cloudObsPlanLimitsSchema, type CloudObsPlanLimits } from "@repo/schemas/plan-limits";
import type { Database, Json } from "../../types/supabase";

type DBClient = SupabaseClient<Database>;

export type { CloudObsPlanLimits };

/** Throws when a plan's limits don't have the cloud_obs shape: a broken plan row must not launch anything. */
function parseCloudObsLimits(limits: Json): CloudObsPlanLimits {
  const parsed = cloudObsPlanLimitsSchema.safeParse(limits);
  if (!parsed.success) {
    throw new Error(`plans.limits has an invalid cloud_obs shape: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  }
  return parsed.data;
}

/**
 * Highest asset-storage quota (media library, R2) granted by any of the user's
 * active subscriptions, from plans.limits->storage->asset_quota_mb. Null when
 * no active plan grants one; callers fall back to the free default.
 */
export async function getUserAssetQuotaMb(
  supabase: SupabaseClient<Database>,
  userId: string,
): Promise<number | null> {
  const { data } = await supabase
    .from("user_subscriptions")
    .select("plans(limits)")
    .eq("user_id", userId)
    .in("status", ["active", "trialing", "past_due"]);
  let max: number | null = null;
  for (const row of data ?? []) {
    const plan = Array.isArray(row.plans) ? row.plans[0] : row.plans;
    const limits = plan?.limits as { storage?: { asset_quota_mb?: number } } | null;
    const quota = limits?.storage?.asset_quota_mb;
    if (typeof quota === "number" && (max === null || quota > max)) max = quota;
  }
  return max;
}

/**
 * Statuses that may start or change things: get_product_access's can_interact.
 * past_due keeps read access (can_access) but is read-only.
 */
export const INTERACTIVE_SUBSCRIPTION_STATUSES = ["active", "trialing"] as const;

/**
 * PostgREST `.or()` filter for "the paid period hasn't ended", the other half
 * of get_product_access. A grant with an expiry stays `active` in the table
 * after it lapses, so status alone is not enough.
 */
export function periodNotOverFilter(now: Date = new Date()): string {
  return `current_period_end.is.null,current_period_end.gt.${now.toISOString()}`;
}

export type ProductAccess = {
  canAccess: boolean;
  canInteract: boolean;
  status: string;
  plan: {
    id: string;
    name: string;
    limits: Record<string, unknown>;
  } | null;
};

export async function getPlanLimits(
  supabase: SupabaseClient<Database>,
  planId: string,
): Promise<CloudObsPlanLimits | null> {
  const { data } = await supabase.from("plans").select("limits").eq("id", planId).maybeSingle();
  if (!data) return null;
  return parseCloudObsLimits(data.limits);
}

/** Limits of a subscription that may launch things, only when its plan belongs to `productId`. */
export async function getSubscriptionLimits(
  supabase: SupabaseClient<Database>,
  subscriptionId: string,
  productId: string,
): Promise<CloudObsPlanLimits | null> {
  const { data } = await supabase
    .from("user_subscriptions")
    .select("plans!inner(limits, product_id)")
    .eq("id", subscriptionId)
    .eq("plans.product_id", productId)
    .in("status", INTERACTIVE_SUBSCRIPTION_STATUSES)
    .or(periodNotOverFilter())
    .maybeSingle();
  if (!data) return null;
  const plan = Array.isArray(data.plans) ? data.plans[0] : data.plans;
  if (!plan) return null;
  return parseCloudObsLimits(plan.limits);
}

/** True when the subscription is the user's own, belongs to `productId` and may launch things. */
export async function isActiveSubscriptionOfUser(
  supabase: SupabaseClient<Database>,
  subscriptionId: string,
  userId: string,
  productId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("user_subscriptions")
    .select("id, plans!inner(product_id)")
    .eq("id", subscriptionId)
    .eq("user_id", userId)
    .eq("plans.product_id", productId)
    .in("status", INTERACTIVE_SUBSCRIPTION_STATUSES)
    .or(periodNotOverFilter())
    .maybeSingle();
  return data !== null;
}

/**
 * Returns the ID of the user's subscription for the given product that may
 * launch things (active or trialing, period not over), or null.
 */
function selectActiveSubscription(supabase: SupabaseClient<Database>, userId: string, productId: string) {
  return supabase
    .from("user_subscriptions")
    .select("id, plans!inner(product_id)")
    .eq("user_id", userId)
    .eq("plans.product_id", productId)
    .in("status", INTERACTIVE_SUBSCRIPTION_STATUSES)
    .or(periodNotOverFilter())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
}

export async function getUserActiveSubscriptionId(
  supabase: SupabaseClient<Database>,
  userId: string,
  productId: string,
): Promise<string | null> {
  const { data } = await selectActiveSubscription(supabase, userId, productId);
  return data?.id ?? null;
}

/**
 * Whether the user holds a plan for the product that may start things: the
 * rule of getUserActiveSubscriptionId, but a failed read throws instead of
 * reading as "no plan". For callers where "no plan" ends something that is
 * running (a live session's lookup or renewal), so a database hiccup must
 * not look like a lost plan.
 */
export async function userHasActiveSubscription(
  supabase: SupabaseClient<Database>,
  userId: string,
  productId: string,
): Promise<boolean> {
  const { data, error } = await selectActiveSubscription(supabase, userId, productId);
  if (error) throw error;
  return data !== null;
}

/**
 * Which of these users hold a plan for the product that may start things
 * (same rule as getUserActiveSubscriptionId). One query for a whole node's
 * running instances, so the plan sweep doesn't do a lookup per user.
 */
export async function usersWithActiveSubscription(
  supabase: SupabaseClient<Database>,
  userIds: string[],
  productId: string,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const { data, error } = await supabase
    .from("user_subscriptions")
    .select("user_id, plans!inner(product_id)")
    .in("user_id", userIds)
    .eq("plans.product_id", productId)
    .in("status", INTERACTIVE_SUBSCRIPTION_STATUSES)
    .or(periodNotOverFilter());
  if (error) throw error;
  return new Set((data ?? []).map((row) => row.user_id));
}

export async function getProductAccess(
  supabase: SupabaseClient<Database>,
  productId: string
): Promise<ProductAccess> {
  const { data } = await supabase.rpc("get_product_access", { p_product_id: productId });

  const row = data?.[0];
  if (!row) {
    return { canAccess: false, canInteract: false, status: "none", plan: null };
  }

  return {
    canAccess: row.can_access ?? false,
    canInteract: row.can_interact ?? false,
    status: row.status ?? "none",
    plan: row.plan_id
      ? {
          id: row.plan_id,
          name: row.plan_name ?? "",
          limits: (row.limits as Record<string, unknown>) ?? {},
        }
      : null,
  };
}

/** Boolean form of the access check, for gates that only need yes/no. */
export async function checkProductAccess(client: DBClient, productId: string): Promise<boolean> {
  const { data } = await client.rpc("check_product_access", { p_product_id: productId });
  return data ?? false;
}

export async function getProductName(client: DBClient, productId: string): Promise<string | null> {
  const { data } = await client.from("products").select("name").eq("id", productId).maybeSingle();
  return data?.name ?? null;
}

// ── Admin grants ─────────────────────────────────────────────────────────────
// Service-role only: web-admin grants and revokes access independently of
// Stripe, so these bypass RLS by design.

const LIVE_SUBSCRIPTION_FILTER = "(canceled,inactive)";

export async function getPlanProductId(client: DBClient, planId: string): Promise<string | null> {
  const { data } = await client.from("plans").select("product_id").eq("id", planId).single();
  return data?.product_id ?? null;
}

/** A user's subscriptions that still count as live, with the product they belong to. */
export async function getLiveSubscriptionsForUser(client: DBClient, userId: string) {
  return client
    .from("user_subscriptions")
    .select("id, plan_id, plans!inner(product_id)")
    .eq("user_id", userId)
    .not("status", "in", LIVE_SUBSCRIPTION_FILTER);
}

export async function cancelSubscriptions(client: DBClient, subscriptionIds: string[]) {
  return client
    .from("user_subscriptions")
    .update({ status: "canceled", updated_at: new Date().toISOString() })
    .in("id", subscriptionIds);
}

export async function cancelSubscription(client: DBClient, subscriptionId: string) {
  return client
    .from("user_subscriptions")
    .update({ status: "canceled", updated_at: new Date().toISOString() })
    .eq("id", subscriptionId);
}

export async function upsertSubscriptionGrant(
  client: DBClient,
  grant: {
    user_id: string;
    plan_id: string;
    status: "active" | "trialing";
    granted_by: string;
    grant_note: string | null;
    current_period_end: string | null;
  },
) {
  return client
    .from("user_subscriptions")
    .upsert({ ...grant, updated_at: new Date().toISOString() }, { onConflict: "user_id,plan_id" });
}

export async function updateSubscriptionGrant(
  client: DBClient,
  subscriptionId: string,
  updates: {
    status: "active" | "trialing" | "past_due";
    current_period_end: string | null;
    grant_note: string | null;
  },
) {
  return client
    .from("user_subscriptions")
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq("id", subscriptionId);
}

/** Every user, every live subscription and the product/plan catalog — the admin grants screen. */
export async function getSubscriptionsOverview(client: DBClient) {
  const [users, subscriptions, products] = await Promise.all([
    client.from("users").select("id, name, email, avatar_url").order("name"),
    client
      .from("user_subscriptions")
      .select("id, user_id, status, current_period_end, grant_note, plans(id, name, products(id, name))")
      .not("status", "in", LIVE_SUBSCRIPTION_FILTER),
    client.from("products").select("id, name, plans(id, name, sort_order)").order("id"),
  ]);

  return {
    users: users.data ?? [],
    subscriptions: subscriptions.data ?? [],
    products: products.data ?? [],
  };
}

/** One subscription with its plan, for describing a grant change (platform log). */
export async function getSubscriptionWithPlan(client: DBClient, subscriptionId: string) {
  const { data, error } = await client
    .from("user_subscriptions")
    .select("id, user_id, plan_id, status, current_period_end, grant_note, plans(name, product_id)")
    .eq("id", subscriptionId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

export async function getPlanWithProduct(client: DBClient, planId: string) {
  const { data, error } = await client.from("plans").select("id, name, product_id").eq("id", planId).maybeSingle();
  if (error) throw error;
  return data;
}

/** The product/plan catalog for grant pickers, plans in their sort order. */
export async function listProductsWithPlans(client: DBClient) {
  const { data, error } = await client.from("products").select("id, name, plans(id, name, sort_order)").order("id");
  if (error) throw error;
  return (data ?? []).map((product) => ({
    id: product.id,
    name: product.name,
    plans: [...(product.plans ?? [])].sort((a, b) => a.sort_order - b.sort_order).map(({ id, name }) => ({ id, name })),
  }));
}
