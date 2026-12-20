import { TWITCH_SCOPE_SETS, type TwitchScope, type TwitchScopeFeature } from "@repo/schemas/twitch-scopes";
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

/** Node ids of steps whose scopes the token lacks. */
export function nodesMissingScopes(def: WorkflowDefinition, granted: readonly string[] | null | undefined): string[] {
  return def.nodes.filter((node) => missingScopesForStep(node.type, granted).length > 0).map((node) => node.id);
}

/**
 * Which scope set to ask Twitch for so the token gains these scopes: "base"
 * when they all belong to the sign-in set, else the first feature set that
 * holds one of them. Feeds the dashboard's "Reconnect Twitch" button.
 */
export function scopeSetFor(scopes: readonly TwitchScope[]): TwitchScopeFeature | "base" {
  for (const scope of scopes) {
    if ((TWITCH_SCOPE_SETS.base as readonly string[]).includes(scope)) continue;
    const feature = (Object.keys(TWITCH_SCOPE_SETS) as (keyof typeof TWITCH_SCOPE_SETS)[]).find(
      (set) => set !== "base" && (TWITCH_SCOPE_SETS[set] as readonly string[]).includes(scope),
    );
    if (feature && feature !== "base") return feature;
  }
  return "base";
}

