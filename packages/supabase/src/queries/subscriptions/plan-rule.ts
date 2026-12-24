/**
 * The one rule for "has a plan" in TypeScript: the status counts and the
 * period isn't over. An admin's grant keeps its status after the end date, so
 * status alone is never enough. In SQL the same rule is public.plan_counts(),
 * and plan-rule.test.ts runs both on the same rows. A change, such as a grace
 * period, goes in both places and nowhere else.
 */

/** Statuses that count as a plan: get_product_access's can_access. */
export const PLAN_STATUSES = ["active", "trialing", "past_due"] as const;

/** Statuses that may start or change things: can_interact. past_due is read-only. */
export const INTERACTIVE_PLAN_STATUSES = ["active", "trialing"] as const;

/** Whether a subscription that was already read counts as a plan. */
export function planCounts(status: string, periodEnd: string | null, now: Date = new Date()): boolean {
  return (PLAN_STATUSES as readonly string[]).includes(status) && (periodEnd === null || new Date(periodEnd) > now);
}

/** The parts of a query on user_subscriptions that the rule needs. */
interface SubscriptionQuery {
  in(column: "status", values: readonly string[]): this;
  or(filters: string): this;
}

/** The rule as a filter: keeps only the subscriptions in `query` that count as a plan. */
export function whereCounts<Q extends SubscriptionQuery>(query: Q): Q {
  return wherePeriodNotOver(query.in("status", PLAN_STATUSES));
}

/** Like whereCounts, for starting or changing something: past_due is left out too. */
export function whereMayStart<Q extends SubscriptionQuery>(query: Q): Q {
  return wherePeriodNotOver(query.in("status", INTERACTIVE_PLAN_STATUSES));
}

function wherePeriodNotOver<Q extends SubscriptionQuery>(query: Q): Q {
  return query.or(`current_period_end.is.null,current_period_end.gt.${new Date().toISOString()}`);
}
