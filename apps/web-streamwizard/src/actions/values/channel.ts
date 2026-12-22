"use server";

import { revalidatePath } from "next/cache";
import type { UserStateDefinition } from "@repo/user-state";
import { allowNegativeSchema, channelResetSchema, channelValueSchema, stateKeySchema } from "@/schemas/values";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { type AuthContext, tryAuthContext } from "@/lib/auth";
import { type NewValueInput, type NewValueResult, newValueError, readNewValue, SIGNED_OUT } from "@/lib/values/new-value";
import { channelValues } from "@/lib/values/services";
import { BELOW_ZERO, isBelowZero, START_VALUES, startValue, typedLike } from "@/lib/values/typed";

/** The channel's saved values: the same ones widgets and workflow steps read and write. */

type Result = { success: boolean; error: string | null };
const PATH = "/dashboard/workflows/values";

/** Makes a value that starts at 0 (or empty). One that's already there is kept as it is and just picked. */
export async function createChannelValue(input: NewValueInput): Promise<NewValueResult> {
  const read = await readNewValue(input);
  if (!read.ok) return { key: null, error: read.error };
  const { ctx, value } = read;
  const { key, kind, allowNegative } = value;
  try {
    const service = channelValues(ctx.supabase);
    const start = START_VALUES[kind];
    // The settings go first, so the value never exists without its rule. A value that's there keeps its own.
    const existed = (await service.get(ctx.user.id, key)) !== null;
    if (!existed) {
      await service.defineState(ctx.user.id, key, { resetPolicy: "never", resetValue: start, allowNegative: kind !== "number" || allowNegative });
    }
    await service.createIfMissing(ctx.user.id, key, start);
    revalidatePath(PATH);
    return { key, existed, error: null };
  } catch (error) {
    return { key: null, error: toActionError(error, "values.channel-create", newValueError(error, 200)) };
  }
}

export async function setChannelValue(input: { key: string; value: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = channelValueSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, "Check the value.") };
  try {
    const service = channelValues(ctx.supabase);
    const typed = typedLike(await service.get(ctx.user.id, parsed.data.key), parsed.data.value);
    if (!typed.ok) throw new ActionError(typed.message);
    if (isBelowZero(typed.value)) {
      const settings = (await service.getDefinitions(ctx.user.id)).find((d) => d.key === parsed.data.key);
      if (settings && !settings.allowNegative) throw new ActionError(BELOW_ZERO);
    }
    await service.set(ctx.user.id, parsed.data.key, typed.value);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-set", "Couldn't save that value. Try again in a minute.") };
  }
}

export async function deleteChannelValue(key: string): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = stateKeySchema.safeParse(key);
  if (!parsed.success) return { success: false, error: "That value doesn't exist." };
  try {
    // Its settings stay: a workflow that still uses it can bring it back, and then it must still stop at 0.
    await channelValues(ctx.supabase).delete(ctx.user.id, parsed.data);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-delete", "Couldn't remove that value. Try again in a minute.") };
  }
}

/** Saves some of a value's settings and keeps the others. Returns the value as it is now. */
async function changeSettings(ctx: AuthContext, key: string, change: Partial<Pick<UserStateDefinition, "resetPolicy" | "allowNegative">>): Promise<unknown> {
  const service = channelValues(ctx.supabase);
  const [current, definitions] = await Promise.all([service.get(ctx.user.id, key), service.getDefinitions(ctx.user.id)]);
  const saved = definitions.find((definition) => definition.key === key);
  await service.defineState(ctx.user.id, key, {
    resetPolicy: change.resetPolicy ?? saved?.resetPolicy ?? "never",
    resetValue: startValue(current, saved?.resetValue),
    resetGraceSeconds: saved?.resetGraceSeconds,
    allowNegative: change.allowNegative ?? saved?.allowNegative,
  });
  return current;
}

/** When a value goes back to empty: never, each new stream, or each day (UTC). */
export async function setChannelReset(input: { key: string; resetPolicy: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = channelResetSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Pick when it resets." };
  try {
    await changeSettings(ctx, parsed.data.key, { resetPolicy: parsed.data.resetPolicy });
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-reset", "Couldn't save that. Try again in a minute.") };
  }
}

/** "Can go below 0". Switched off, a value that is below 0 now goes to 0. */
export async function setChannelAllowNegative(input: { key: string; allowNegative: boolean }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = allowNegativeSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That value doesn't exist." };
  const { key, allowNegative } = parsed.data;
  try {
    const current = await changeSettings(ctx, key, { allowNegative });
    // Adding nothing saves it again under the new rule, also when a workflow took it below 0 a moment ago.
    if (!allowNegative && typeof current === "number") await channelValues(ctx.supabase).increment(ctx.user.id, key, 0);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-negative", "Couldn't save that. Try again in a minute.") };
  }
}
