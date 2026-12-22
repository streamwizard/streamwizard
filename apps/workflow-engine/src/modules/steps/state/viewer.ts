import { stateViewerGet, stateViewerRemove, stateViewerTop, stateViewerUpdate, valueName } from "@repo/workflows/catalog/state";
import { amountOf, changedTo, nextValue, outputValue, viewerIdOf } from "@repo/workflows/definition/value-update";
import type { TemplateScope } from "@repo/workflows/variables/resolve";
import { defineHandler, type StepContext, StepError, type StepResult, type StepServices } from "../types";
import { shown, stateCall, valueOutputs, work } from "./values";

/**
 * Viewer values (viewer_states): one value per viewer for a key the streamer
 * made in the step or on the Saved values page. As with channel values, a
 * "Try it" run reads but doesn't write.
 */

const NOBODY: StepResult = { skip: "There was no viewer to use." };

/** The viewer from the "Whose" field; left empty it's the event's viewer. The name is only known for that one. */
function viewerFrom(template: string, scope: TemplateScope, ctx: StepContext): { id: string; name: string | null } | null {
  const id = work(() => viewerIdOf(template, scope, ctx.person?.id ?? null));
  if (!id) return null;
  return { id, name: ctx.person?.id === id ? ctx.person.name : null };
}

async function definition(services: StepServices, userId: string, key: string) {
  const found = await stateCall(() => services.state.viewer.definition(userId, key));
  if (!found) throw new StepError("That value doesn't exist anymore.", false, { note: "viewer_value_missing" });
  return found;
}

export const viewerUpdateHandler = defineHandler(stateViewerUpdate, async ({ config, scope, ctx, services }) => {
  const viewer = viewerFrom(config.viewerId, scope, ctx);
  if (!viewer) return NOBODY;
  const name = valueName(config.key);
  const { viewer: values } = services.state;
  if (ctx.test) {
    // Without a value of their own, this reads the starting value the streamer picked.
    const [current, rules] = await Promise.all([
      stateCall(() => values.get(ctx.userId, config.key, viewer.id)),
      definition(services, ctx.userId, config.key),
    ]);
    const value = work(() => nextValue(config, scope, current.value, { type: rules.valueType, allowNegative: rules.allowNegative }));
    return { ok: true, message: `Would change their ${name} to ${shown(value)}`, outputs: { value } };
  }
  const write = async () => {
    if (config.action === "flip") return stateCall(() => values.toggle(ctx.userId, config.key, viewer, ctx.idempotencyKey));
    if (config.action === "add" || config.action === "take") {
      const amount = work(() => amountOf(config, scope));
      return stateCall(() => values.increment(ctx.userId, config.key, viewer, amount, ctx.idempotencyKey));
    }
    const { valueType } = await definition(services, ctx.userId, config.key);
    const value = work(() => changedTo(config, scope, valueType));
    return stateCall(() => values.set(ctx.userId, config.key, viewer, value, ctx.idempotencyKey));
  };
  const saved = await write();
  return { ok: true, message: `Their ${name} is now ${shown(saved.value)}`, outputs: { value: outputValue(saved.value) } };
});

export const viewerRemoveHandler = defineHandler(stateViewerRemove, async ({ config, scope, ctx, services }) => {
  const viewer = viewerFrom(config.viewerId, scope, ctx);
  if (!viewer) return NOBODY;
  const name = valueName(config.key);
  if (ctx.test) return { ok: true, message: `Would remove their ${name}` };
  await stateCall(() => services.state.viewer.clear(ctx.userId, config.key, viewer.id, ctx.idempotencyKey));
  return { ok: true, message: `Removed their ${name}` };
});

export const viewerGetHandler = defineHandler(stateViewerGet, async ({ config, scope, ctx, services }) => {
  const viewer = viewerFrom(config.viewerId, scope, ctx);
  if (!viewer) return NOBODY;
  const found = await stateCall(() => services.state.viewer.get(ctx.userId, config.key, viewer.id));
  return { ok: true, message: `Their ${valueName(config.key)} is ${shown(found.value)}`, outputs: valueOutputs(found.value, found.exists) };
});

/** "1. Bob 40, 2. Alice 15": one line that fits in chat. */
export function leaderboardText(rows: { viewerName: string | null; value: number }[]): string {
  return rows.map((row, i) => `${i + 1}. ${row.viewerName ?? "someone"} ${row.value}`).join(", ");
}

export const viewerTopHandler = defineHandler(stateViewerTop, async ({ config, ctx, services }) => {
  const rows = await stateCall(() => services.state.viewer.top(ctx.userId, config.key, config.count));
  const first = rows[0];
  return {
    ok: true,
    message: rows.length > 0 ? `Top ${rows.length} by ${valueName(config.key)}` : `Nobody has ${valueName(config.key)} yet`,
    outputs: { text: leaderboardText(rows), firstName: first?.viewerName ?? "", firstValue: first?.value ?? 0, count: rows.length },
  };
});
