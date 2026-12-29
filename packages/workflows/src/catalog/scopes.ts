import { TWITCH_SCOPE_SETS, type TwitchScope, type TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
import { AudienceSchema } from "../audience/schema";
import { ROLE_SCOPES, unseenRoles } from "../audience/scopes";
import type { WorkflowDefinition } from "../definition/schema";
import { getStep } from "./registry";

/**
 * Twitch scopes a workflow's actions (and the few triggers whose event needs
 * one) need. A step whose scope the stored
 * token lacks shows "Reconnect Twitch" on its node; the workflow can be
 * saved but not switched on, and the engine skips that step at run time.
 */

export function requiredScopesForStep(type: string): readonly TwitchScope[] {
  const step = getStep(type);
  return step && step.kind !== "condition" ? (step.requires?.scopes ?? []) : [];
}

/**
 * Scopes the token lacks for one step. `granted` null is a token from before
 * scopes were recorded: it was issued under the old sign-in that asked for
 * every base scope, so base scopes count as there (same rule as
 * `missingTwitchScopes`), while an on-demand set's scopes count as missing
 * (same rule as `hasTwitchFeature`): no token from back then holds them.
 */
export function missingScopesForStep(type: string, granted: readonly string[] | null | undefined): TwitchScope[] {
  const base = new Set<string>(TWITCH_SCOPE_SETS.base);
  const have = new Set(granted ?? []);
  return requiredScopesForStep(type).filter((scope) => !have.has(scope) && !(granted == null && base.has(scope)));
}

type ScopeNode = Pick<WorkflowDefinition["nodes"][number], "type" | "config">;

/** The same, with what its settings ask: "Editors" in who can use it needs a permission of its own. */
export function missingScopesForNode({ type, config }: ScopeNode, granted: readonly string[] | null | undefined): TwitchScope[] {
  const roles = (getStep(type)?.fields ?? []).flatMap(({ key, input }) => {
    const audience = input === "audience" ? AudienceSchema.safeParse(config[key] ?? {}) : null;
    return audience?.data?.roles ?? [];
  });
  return [...missingScopesForStep(type, granted), ...unseenRoles(roles, "chat", granted).map((role) => ROLE_SCOPES[role][0])];
}

/** Node ids of steps whose scopes the token lacks. */
export function nodesMissingScopes(def: WorkflowDefinition, granted: readonly string[] | null | undefined): string[] {
  return def.nodes.filter((node) => missingScopesForNode(node, granted).length > 0).map((node) => node.id);
}

/**
 * Every scope set to ask Twitch for so one reconnect gives the token all these
 * scopes; empty when none is missing. Base comes with every request, so it is
 * only listed when nothing else is. Feeds the dashboard's "Reconnect Twitch" button.
 */
export function scopeSetsFor(scopes: readonly TwitchScope[]): (TwitchScopeFeature | "base")[] {
  if (scopes.length === 0) return [];
  const base = new Set<string>(TWITCH_SCOPE_SETS.base);
  const features = Object.keys(TWITCH_SCOPE_SETS).filter((set): set is TwitchScopeFeature => set !== "base");
  const sets = scopes.flatMap((scope) => (base.has(scope) ? [] : (features.find((set) => (TWITCH_SCOPE_SETS[set] as readonly string[]).includes(scope)) ?? [])));
  return sets.length > 0 ? [...new Set(sets)] : ["base"];
}

