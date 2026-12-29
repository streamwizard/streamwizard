import "server-only";

import { newValueSchema } from "@/schemas/values";
import { zodErrorMessage } from "@/lib/action-error";
import { tryAuthContext } from "@/lib/auth";

export const SIGNED_OUT = "Your session ran out. Refresh the page and sign in again.";

export type NewValueInput = { name: string; kind: string; allowNegative?: boolean };

/** `existed`: there was one with this name, which is kept as it is. */
export type NewValueResult = { key: string | null; existed?: boolean; error: string | null };

/** How many a streamer can have; the database holds them to it. */
export const VALUE_LIMITS = { channel: 200, viewer: 20 } as const;

/** The database refused a new value because the list is full (enforce_*_state_key_cap). */
export function isFull(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return code === "23514" && message?.includes("limit") === true;
}

/** Why a value couldn't be made. */
export function newValueError(error: unknown, limit: number): string {
  return isFull(error)
    ? `You have ${limit} saved values, the most you can have. Delete one to make another.`
    : "Couldn't make that value. Try again in a minute.";
}

/** Who is making a saved value and what they typed, checked; or the message to show. */
export async function readNewValue(input: NewValueInput) {
  const ctx = await tryAuthContext();
  if (!ctx) return { ok: false as const, error: SIGNED_OUT };
  const parsed = newValueSchema.safeParse(input);
  if (!parsed.success) return { ok: false as const, error: zodErrorMessage(parsed.error, "Check the name.") };
  return { ok: true as const, ctx, value: parsed.data };
}
