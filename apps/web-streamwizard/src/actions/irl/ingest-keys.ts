"use server";

import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { toActionError } from "@/lib/action-error";

import { randomHexKey } from "@/lib/random-key";
import { env } from "@/lib/env";
import {
  deleteIngestKey as deleteIngestKeyRow,
  type IngestStreamKey,
  insertIngestKey,
  insertOutputKey,
  type RevealedIngestKey,
  rotateIngestKeySecret,
  selectIngestKeyIds,
  selectIngestKeys,
} from "@repo/supabase/queries/ingest/ingest";
import { tryAuthContext } from "@/lib/auth";
import { ingestKeyLabelSchema, srtPassphraseInputSchema } from "@/schemas/ingest";
import { canCreateIngestKeys, INGEST_PLAN_REQUIRED } from "@/lib/obs/ingest-access";
import { planRefusal } from "@/lib/plan-refusal";
import { getIngestHost } from "@/lib/irl/ingest-host";
import { srtPassphraseProblem } from "@/lib/irl/srt-passphrase";
import { streamKeyDmEmbed } from "@/lib/irl/stream-key-dm";
import { track } from "@/lib/tracking/track";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getDiscordUserIdForUser } from "@repo/supabase/queries/discord/discord";
import { setIngestKeySrtPassphrase } from "@repo/supabase/queries/ingest/srt-passphrase";
import { ingestKeyHasOpenSession } from "@repo/supabase/queries/ingest/user-sessions";
import { sendDiscordDirectMessage } from "@repo/discord-api";
import { revalidatePath } from "next/cache";

const INGEST_SETTINGS_PATH = "/dashboard/irl/ingest";

const CREATE_FAILED = "Couldn't create your stream key. Try again?";
const DELETE_FAILED = "Couldn't delete your stream key. Try again?";
const PASSPHRASE_FAILED = "Couldn't save the passphrase. Try again?";

/**
 * Best-effort: DMs the key straight to the user's Discord if they've linked
 * one, so they don't have to type it out on a phone/encoder keyboard. Only
 * possible right after the key is created or rotated: afterwards just its hash
 * is stored. Never throws — a failed DM (e.g. the user has server DMs off)
 * shouldn't block the key change.
 */
async function notifyDiscord(userId: string, label: string, streamKey: string) {
  try {
    const adminClient = createAdminClient();
    // A failed lookup throws into the catch below, which reports it.
    const discordUserId = await getDiscordUserIdForUser(adminClient, userId);
    if (!discordUserId) return;

    const manageUrl = `${env.NEXT_PUBLIC_BASE_URL}${INGEST_SETTINGS_PATH}`;
    await sendDiscordDirectMessage(discordUserId, streamKeyDmEmbed(label, streamKey, await getIngestHost(), manageUrl));
  } catch (err) {
    reportError(err, "ingest-keys.notifyDiscord");
  }
}

/** Creates the user's stream key. The returned `stream_key` is the only time the key is readable. */
export async function createIngestKey(label: string): Promise<{ data: RevealedIngestKey | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;
  const parsedLabel = ingestKeyLabelSchema.safeParse(label);
  if (!parsedLabel.success) return { data: null, error: parsedLabel.error.issues[0]?.message ?? "Invalid name" };
  const refusal = await planRefusal(() => canCreateIngestKeys(ctx.supabase), INGEST_PLAN_REQUIRED);
  if (refusal) return { data: null, error: refusal };

  const adminClient = createAdminClient();

  // One key per user. If they've got one already, they rotate it, not stack a
  // second one. Guards against a double-click or a stale UI as much as intent.
  const { data: existing, error: existingError } = await selectIngestKeyIds(adminClient, user.id);
  if (existingError) return { data: null, error: toActionError(existingError, "actions/ingest-keys", CREATE_FAILED) };
  if (existing.length > 0) {
    return { data: null, error: "You've already got a stream key. Rotate it instead." };
  }

  const streamKey = randomHexKey();
  const { data, error } = await insertIngestKey(adminClient, {
    user_id: user.id,
    streamKey,
    label: parsedLabel.data || "My stream key",
  });

  if (error) return { data: null, error: toActionError(error, "actions/ingest-keys", CREATE_FAILED) };

  // Every incoming key needs an OBS output key to be pullable. The user never
  // manages this directly, so it's created here rather than surfaced as a step.
  const { error: outputError } = await insertOutputKey(adminClient, {
    user_id: user.id,
    key_id: data.id,
    outputKey: randomHexKey(),
    label: "OBS output",
  });
  if (outputError) {
    // Without its output key OBS can't show the feed, and a key left behind
    // would block the next try.
    const { error: deleteError } = await deleteIngestKeyRow(adminClient, data.id, user.id);
    if (deleteError) reportError(deleteError, "ingest-keys.undo-create", { userId: user.id, keyId: data.id });
    return { data: null, error: toActionError(outputError, "actions/ingest-keys", CREATE_FAILED) };
  }

  await notifyDiscord(user.id, data.label, streamKey);

  revalidatePath(INGEST_SETTINGS_PATH);
  await track("ingest_key_created", { kind: "ingest" }, user);
  return { data: { ...data, stream_key: streamKey }, error: null };
}

export async function listIngestKeys(): Promise<{ data: IngestStreamKey[] | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;

  const adminClient = createAdminClient();
  const { data, error } = await selectIngestKeys(adminClient, user.id);

  return { data, error: error ? toActionError(error, "actions/ingest-keys", "Couldn't load your stream keys. Try again?") : null };
}

/** Replaces the key. The returned `stream_key` is the only time the new key is readable. */
export async function rotateIngestKey(id: string): Promise<{ data: RevealedIngestKey | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { data: null, error: "Key not found" };
  const refusal = await planRefusal(() => canCreateIngestKeys(ctx.supabase), INGEST_PLAN_REQUIRED);
  if (refusal) return { data: null, error: refusal };

  const adminClient = createAdminClient();
  const streamKey = randomHexKey();
  const { data, error } = await rotateIngestKeySecret(adminClient, parsedId.data, user.id, streamKey);

  if (error) {
    return { data: null, error: toActionError(error, "actions/ingest-keys", "Couldn't rotate your stream key. Try again?") };
  }

  await notifyDiscord(user.id, data.label, streamKey);

  revalidatePath(INGEST_SETTINGS_PATH);
  await track("ingest_key_rotated", { kind: "ingest" }, user);
  return { data: { ...data, stream_key: streamKey }, error: null };
}

/** Deletes the key, unless a stream is using it: that stream would lose its key and its history. */
export async function deleteIngestKey(id: string): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Key not found" };

  const adminClient = createAdminClient();
  try {
    // Not one step with the delete below: a stream that starts in between still ends.
    if (await ingestKeyHasOpenSession(adminClient, parsedId.data, user.id)) {
      return { error: "This key is streaming right now. End the stream first, then delete it." };
    }
  } catch (error) {
    return { error: toActionError(error, "actions/ingest-keys", DELETE_FAILED) };
  }
  const { error } = await deleteIngestKeyRow(adminClient, parsedId.data, user.id);

  revalidatePath(INGEST_SETTINGS_PATH);
  if (error) return { error: toActionError(error, "actions/ingest-keys", DELETE_FAILED) };
  await track("ingest_key_deleted", { kind: "ingest" }, user);
  return { error: null };
}

/**
 * Sets the SRT passphrase of one of the user's keys; null turns it off. The
 * passphrase is a secret, so nothing here logs or tracks it.
 */
export async function setSrtPassphrase(id: string, passphrase: string | null): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Key not found" };
  const parsed = srtPassphraseInputSchema.safeParse(passphrase);
  if (!parsed.success) return { error: "That passphrase can't be used." };
  const refusal = await planRefusal(() => canCreateIngestKeys(ctx.supabase), INGEST_PLAN_REQUIRED);
  if (refusal) return { error: refusal };

  const adminClient = createAdminClient();
  const { data: keys, error: keysError } = await selectIngestKeys(adminClient, user.id);
  if (keysError) return { error: toActionError(keysError, "actions/ingest-keys", PASSPHRASE_FAILED) };
  const key = keys.find((row) => row.id === parsedId.data);
  if (!key) return { error: "Key not found" };
  const problem = parsed.data === null ? null : srtPassphraseProblem(parsed.data, key.stream_key_prefix);
  if (problem) return { error: problem };

  try {
    if (!(await setIngestKeySrtPassphrase(adminClient, key.id, user.id, parsed.data))) return { error: "Key not found" };
  } catch (error) {
    return { error: toActionError(error, "actions/ingest-keys", PASSPHRASE_FAILED) };
  }
  revalidatePath(INGEST_SETTINGS_PATH);
  return { error: null };
}
