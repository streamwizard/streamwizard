"use server";

import { revalidatePath } from "next/cache";
import { channelChangeSchema, channelStepSchema, stateKeySchema } from "@/schemas/values";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { makeChannelValue } from "@/lib/values/make-value";
import { type NewValueInput, type NewValueResult, newValueError, readNewValue, SIGNED_OUT, VALUE_LIMITS } from "@/lib/values/new-value";
import { channelValues } from "@/lib/values/services";
import { BELOW_ZERO, isBelowZero, startValue, typedLike } from "@/lib/values/typed";

/** The channel's saved values: the same ones widgets and workflow steps read and write. */

type Result = { success: boolean; error: string | null };
const PATH = "/dashboard/workflows/values";

/** Makes a value that starts at 0 (or empty). One that's already there is kept as it is and just picked. */
export async function createChannelValue(input: NewValueInput): Promise<NewValueResult> {
  const read = await readNewValue(input);
  if (!read.ok) return { key: null, error: read.error };
  const { ctx, value } = read;
  try {
    const existed = await makeChannelValue(ctx, value);
    revalidatePath(PATH);
    return { key: value.key, existed, error: null };
  } catch (error) {
    return { key: null, error: toActionError(error, "values.channel-create", newValueError(error, VALUE_LIMITS.channel)) };
  }
}

type ChannelChange = { key: string; value?: string; resetPolicy?: string; allowNegative?: boolean };

/** Changes what a value is now, its settings, or both. Everything is checked before anything is saved. */
export async function changeChannelValue(input: ChannelChange): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = channelChangeSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, "Check the value.") };
  const { key, value, resetPolicy, allowNegative } = parsed.data;
  try {
    const service = channelValues(ctx.supabase);
    const [current, definitions] = await Promise.all([service.get(ctx.user.id, key), service.getDefinitions(ctx.user.id)]);
    const saved = definitions.find((definition) => definition.key === key);
    const typed = value === undefined ? null : typedLike(current, value);
    if (typed && !typed.ok) throw new ActionError(typed.message);
    if (typed && isBelowZero(typed.value) && !(allowNegative ?? saved?.allowNegative ?? true)) throw new ActionError(BELOW_ZERO);

    if (resetPolicy !== undefined || allowNegative !== undefined) {
      await service.defineState(ctx.user.id, key, {
        resetPolicy: resetPolicy ?? saved?.resetPolicy ?? "never",
        resetValue: startValue(current, saved?.resetValue),
        resetGraceSeconds: saved?.resetGraceSeconds,
        allowNegative: allowNegative ?? saved?.allowNegative,
      });
    }
    if (typed) await service.set(ctx.user.id, key, typed.value);
    // Adding nothing saves it again under the new rule, also when a workflow took it below 0 a moment ago.
    else if (allowNegative === false && typeof current === "number") await service.increment(ctx.user.id, key, 0);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-change", "Couldn't save that. Try again in a minute.") };
  }
}

/** The - and + of a counter. Adds to what it is right now, so a !death in chat at the same moment still counts. */
export async function stepChannelValue(input: { key: string; by: 1 | -1 }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = channelStepSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That value doesn't exist." };
  try {
    await channelValues(ctx.supabase).increment(ctx.user.id, parsed.data.key, parsed.data.by);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.channel-step", "Couldn't save that. Try again in a minute.") };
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
