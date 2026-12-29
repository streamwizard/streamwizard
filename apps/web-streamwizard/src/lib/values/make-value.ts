import "server-only";

import { createViewerStateDefinition } from "@repo/supabase/queries/users/viewer-states";
import { valueKey } from "@repo/workflows/catalog/state";
import type { TemplateValue } from "@repo/workflows/templates/templates";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { isFull } from "@/lib/database-limit";
import { newValueError, VALUE_LIMITS } from "@/lib/values/new-value";
import { channelValues } from "@/lib/values/services";
import { START_VALUES } from "@/lib/values/typed";

type NewValue = { key: string; name: string; kind: TemplateValue["kind"]; allowNegative: boolean };

/** Makes a channel value that starts at 0 (or empty). Returns true when there already was one, which stays as it is. */
export async function makeChannelValue(ctx: AuthContext, { key, kind, allowNegative }: NewValue): Promise<boolean> {
  const service = channelValues(ctx.supabase);
  const start = START_VALUES[kind];
  // The settings go first, so the value never exists without its rule. A value that's there keeps its own.
  const existed = (await service.get(ctx.user.id, key)) !== null;
  if (!existed) {
    await service.defineState(ctx.user.id, key, { resetPolicy: "never", resetValue: start, allowNegative: kind !== "number" || allowNegative });
  }
  await service.createIfMissing(ctx.user.id, key, start);
  return existed;
}

/** Makes a value every viewer has their own of. Returns true when there already was one, which stays as it is. */
export async function makeViewerValue(ctx: AuthContext, { key, name, kind, allowNegative }: NewValue): Promise<boolean> {
  const made = await createViewerStateDefinition(ctx.supabase, ctx.user.id, {
    key,
    label: name,
    value_type: kind,
    default_value: START_VALUES[kind],
    reset_policy: "never",
    allow_negative: allowNegative,
  });
  return !made;
}

/** The saved values a ready-made workflow needs, so it works right after it's switched on. */
export async function makeTemplateValues(ctx: AuthContext, values: readonly TemplateValue[] = []): Promise<void> {
  for (const { scope, name, kind } of values) {
    const value = { key: valueKey(name), name, kind, allowNegative: false };
    try {
      await (scope === "channel" ? makeChannelValue : makeViewerValue)(ctx, value);
    } catch (error) {
      if (!isFull(error)) throw error;
      throw new ActionError(newValueError(error, VALUE_LIMITS[scope]));
    }
  }
}
