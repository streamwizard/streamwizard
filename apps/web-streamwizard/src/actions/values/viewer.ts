"use server";

import { revalidatePath } from "next/cache";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import {
  createViewerStateDefinition,
  deleteViewerStateDefinition,
  raiseNegativeViewerStates,
  selectViewerStates,
  updateViewerStateDefinition,
} from "@repo/supabase/queries/users/viewer-states";
import { allowNegativeSchema, stateKeySchema, viewerListSchema, viewerRefSchema, viewerResetSchema, viewerValueSchema } from "@/schemas/values";
import { ActionError, toActionError, zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";
import { type NewValueInput, type NewValueResult, newValueError, readNewValue, SIGNED_OUT } from "@/lib/values/new-value";
import { viewerValues } from "@/lib/values/services";
import { BELOW_ZERO, isBelowZero, START_VALUES, typedLike } from "@/lib/values/typed";

/** Saved values every viewer has their own of: making one, and each viewer's value. */

type Result = { success: boolean; error: string | null };
const PATH = "/dashboard/workflows/values";

export type ViewerValueItem = { viewerId: string; viewerName: string | null; value: string; updatedAt: string };

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Makes a value every viewer has their own of. One that's already there is kept as it is and just picked. */
export async function createViewerValue(input: NewValueInput): Promise<NewValueResult> {
  const read = await readNewValue(input);
  if (!read.ok) return { key: null, error: read.error };
  const { ctx, value } = read;
  const { key, name, kind, allowNegative } = value;
  try {
    const made = await createViewerStateDefinition(ctx.supabase, ctx.user.id, {
      key,
      label: name,
      value_type: kind,
      default_value: START_VALUES[kind],
      reset_policy: "never",
      allow_negative: allowNegative,
    });
    revalidatePath(PATH);
    return { key, existed: !made, error: null };
  } catch (error) {
    return { key: null, error: toActionError(error, "values.viewer-create", newValueError(error, 20)) };
  }
}

/** When every viewer starts over: never, or each new stream. */
export async function setViewerReset(input: { key: string; resetPolicy: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = viewerResetSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Pick when it starts over." };
  try {
    const found = await updateViewerStateDefinition(ctx.supabase, ctx.user.id, parsed.data.key, { reset_policy: parsed.data.resetPolicy });
    if (!found) throw new ActionError("That value doesn't exist anymore.");
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.viewer-reset", "Couldn't save that. Try again in a minute.") };
  }
}

/** "Can go below 0". Switched off, every viewer who is below 0 now goes to 0. */
export async function setViewerAllowNegative(input: { key: string; allowNegative: boolean }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = allowNegativeSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That value doesn't exist anymore." };
  const { key, allowNegative } = parsed.data;
  try {
    const found = await updateViewerStateDefinition(ctx.supabase, ctx.user.id, key, { allow_negative: allowNegative });
    if (!found) throw new ActionError("That value doesn't exist anymore.");
    if (!allowNegative) await raiseNegativeViewerStates(supabaseAdmin, ctx.user.id, key);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.viewer-negative", "Couldn't save that. Try again in a minute.") };
  }
}

export async function deleteViewerKey(key: string): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = stateKeySchema.safeParse(key);
  if (!parsed.success) return { success: false, error: "That value doesn't exist anymore." };
  try {
    await deleteViewerStateDefinition(ctx.supabase, ctx.user.id, parsed.data);
    revalidatePath(PATH);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.viewer-key-delete", "Couldn't delete that. Try again in a minute.") };
  }
}

/** The 50 viewers changed most recently, or those whose name starts with `search`. */
export async function listViewerValues(input: { key: string; search?: string }): Promise<{ viewers: ViewerValueItem[]; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { viewers: [], error: SIGNED_OUT };
  const parsed = viewerListSchema.safeParse(input);
  if (!parsed.success) return { viewers: [], error: "That value doesn't exist anymore." };
  try {
    const rows = await selectViewerStates(ctx.supabase, ctx.user.id, parsed.data.key, { search: parsed.data.search, limit: 50 });
    return {
      viewers: rows.map((row) => ({ viewerId: row.viewer_id, viewerName: row.viewer_name, value: asText(row.value), updatedAt: row.updated_at })),
      error: null,
    };
  } catch (error) {
    return { viewers: [], error: toActionError(error, "values.viewer-list", "Couldn't load the viewers. Try again in a minute.") };
  }
}

export async function setViewerValue(input: { key: string; viewerId: string; value: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = viewerValueSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: zodErrorMessage(parsed.error, "Check the value.") };
  const { key, viewerId, value } = parsed.data;
  try {
    const definition = await viewerValues.definition(ctx.user.id, key);
    if (!definition) throw new ActionError("That value doesn't exist anymore.");
    // The starting value is always of the value's own kind.
    const typed = typedLike(definition.default_value, value);
    if (!typed.ok) throw new ActionError(typed.message);
    if (isBelowZero(typed.value) && !definition.allow_negative) throw new ActionError(BELOW_ZERO);
    await viewerValues.set(ctx.user.id, key, { id: viewerId, name: null }, typed.value);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.viewer-set", "Couldn't save that value. Try again in a minute.") };
  }
}

export async function clearViewerValue(input: { key: string; viewerId: string }): Promise<Result> {
  const ctx = await tryAuthContext();
  if (!ctx) return { success: false, error: SIGNED_OUT };
  const parsed = viewerRefSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "That viewer doesn't exist." };
  try {
    await viewerValues.delete(ctx.user.id, parsed.data.key, parsed.data.viewerId);
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: toActionError(error, "values.viewer-clear", "Couldn't remove that value. Try again in a minute.") };
  }
}
