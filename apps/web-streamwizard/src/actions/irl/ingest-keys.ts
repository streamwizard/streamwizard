"use server";

import { guidSchema } from "@repo/schemas/ids";
import { reportError } from "@repo/sentry";
import { toActionError } from "@/lib/action-error";

import { randomHexKey } from "@/lib/random-key";
import { env } from "@/lib/env";
import {
  createIngestKeyWithOutputKey,
  deleteIngestKey as deleteIngestKeyRow,
  ingestKeyHasOpenSession,
  type IngestStreamKey,
  type RecentIngestSession,
  rotateIngestKeySecret,
  selectIngestKeyForUser,
  selectIngestKeys,
  selectRecentIngestSessions,
  setIngestKeySrtPassphrase,
  STREAM_KEY_LIMIT_ERROR,
} from "@repo/supabase/queries/ingest/ingest";
import { tryAuthContext } from "@/lib/auth";
import { ingestKeyLabelSchema } from "@/schemas/ingest";
import { canCreateIngestKeys, INGEST_PLAN_REQUIRED } from "@/lib/obs/ingest-access";
import { track } from "@/lib/tracking/track";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getDiscordUserIdForUser } from "@repo/supabase/queries/discord/discord";
import { getPublicIngestHost } from "@repo/supabase/queries/ingest/nodes";
import { sendDiscordDirectMessage } from "@repo/discord-api";
import { ingestKeyDmEmbed } from "./ingest-key-dm";
import { generateSrtPassphrase, srtPassphraseProblem } from "@/lib/srt-passphrase";
import { revalidatePath } from "next/cache";

const INGEST_SETTINGS_PATH = "/dashboard/irl/ingest";

const INGEST_SETTINGS_URL = `${env.NEXT_PUBLIC_BASE_URL}${INGEST_SETTINGS_PATH}`;

/** Public host encoders push to: newest linked node with a public host, then
 * env. null = no server set up. Mirrors the ingest page. */
async function resolveIngestHost(adminClient: ReturnType<typeof createAdminClient>): Promise<string | null> {
  return (await getPublicIngestHost(adminClient)) ?? env.NEXT_PUBLIC_INGEST_HOST ?? null;
}

/**
 * Best-effort: DMs the key straight to the user's Discord if they've linked
 * one, so they don't have to type it out on a phone/encoder keyboard. Never
 * throws — a failed DM (e.g. the user has server DMs off) shouldn't block
 * key creation.
 */
async function notifyDiscord(userId: string, label: string, streamKey: string) {
  try {
    const adminClient = createAdminClient();
    // A failed lookup throws into the catch below, which reports it.
    const discordUserId = await getDiscordUserIdForUser(adminClient, userId);
    if (!discordUserId) return;

    const host = await resolveIngestHost(adminClient);
    await sendDiscordDirectMessage(discordUserId, ingestKeyDmEmbed(label, streamKey, host, INGEST_SETTINGS_URL));
  } catch (err) {
    reportError(err, "ingest-keys.notifyDiscord");
  }
}

/** User-triggered resend, from the "Your keys" list — unlike notifyDiscord, this reports back so a missing link or failed send shows up as a real error instead of silently doing nothing. */
export async function sendIngestKeyDiscordDM(id: string): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Key not found" };

  const adminClient = createAdminClient();
  const { data: key, error: keyError } = await selectIngestKeyForUser(adminClient, parsedId.data, user.id);
  if (keyError) return { error: toActionError(keyError, "actions/ingest-keys", "Couldn't send that DM. Try again?") };
  if (!key) return { error: "Key not found" };
  if (!key.is_active) return { error: "This key is turned off. It can't be sent." };

  const discordUserId = await getDiscordUserIdForUser(adminClient, user.id).catch((error: unknown) => {
    reportError(error, "ingest-keys.discord-lookup");
    return null;
  });
  if (!discordUserId) {
    return { error: "Connect Discord in Settings → Integrations first" };
  }

  try {
    const host = await resolveIngestHost(adminClient);
    await sendDiscordDirectMessage(
      discordUserId,
      ingestKeyDmEmbed(key.label, key.stream_key, host, INGEST_SETTINGS_URL),
    );
  } catch (err) {
    // Usually the user has DMs from server members turned off: theirs to fix,
    // not a bug, so it's logged rather than reported.
    console.warn("[ingest-keys] DM failed:", err instanceof Error ? err.message : err);
    return { error: "Couldn't send that DM. Check that Discord lets server members DM you." };
  }

  return { error: null };
}

export async function createIngestKey(label: string): Promise<{ data: IngestStreamKey | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;
  const parsedLabel = ingestKeyLabelSchema.safeParse(label);
  if (!parsedLabel.success) return { data: null, error: parsedLabel.error.issues[0]?.message ?? "Invalid name" };
  if (!(await canCreateIngestKeys(ctx.supabase))) return { data: null, error: INGEST_PLAN_REQUIRED };

  const adminClient = createAdminClient();

  // The database counts the user's keys against their plan (one by default,
  // so a double-click or a stale UI can't stack a second) and creates the
  // OBS output key in the same transaction: a key is never left unpullable.
  const { data, error } = await createIngestKeyWithOutputKey(adminClient, {
    user_id: user.id,
    label: parsedLabel.data || "My stream key",
    stream_key: randomHexKey(),
    output_key: randomHexKey(),
  });

  if (error?.message === STREAM_KEY_LIMIT_ERROR) {
    return { data: null, error: "You've used all the stream keys your plan includes. Rotate one instead." };
  }
  if (error || !data) {
    return { data: null, error: toActionError(error, "actions/ingest-keys", "Couldn't create your stream key. Try again?") };
  }

  await notifyDiscord(user.id, data.label, data.stream_key);

  revalidatePath(INGEST_SETTINGS_PATH);
  await track("ingest_key_created", { kind: "ingest" }, user);
  return { data, error: null };
}

export async function listIngestKeys(): Promise<{ data: IngestStreamKey[] | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;

  const adminClient = createAdminClient();
  const { data, error } = await selectIngestKeys(adminClient, user.id);

  return {
    data,
    error: error ? toActionError(error, "actions/ingest-keys", "Couldn't load your stream keys. Try again?") : null,
  };
}

/** The user's last few streams over any key, for the stream keys page. */
export async function listRecentIngestSessions(): Promise<{
  data: RecentIngestSession[] | null;
  error: string | null;
  /** When the list was read, to tell a live session from one that never closed. */
  checkedAt: number;
}> {
  const checkedAt = Date.now();
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized", checkedAt };
  const { data, error } = await selectRecentIngestSessions(createAdminClient(), ctx.user.id, 5);
  return {
    data,
    error: error ? toActionError(error, "actions/ingest-keys", "Couldn't load your recent streams.") : null,
    checkedAt,
  };
}

export async function rotateIngestKey(id: string): Promise<{ data: IngestStreamKey | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { data: null, error: "Key not found" };
  if (!(await canCreateIngestKeys(ctx.supabase))) return { data: null, error: INGEST_PLAN_REQUIRED };

  const adminClient = createAdminClient();
  const { data, error } = await rotateIngestKeySecret(adminClient, parsedId.data, user.id, randomHexKey());

  if (error) {
    return {
      data: null,
      error: toActionError(error, "actions/ingest-keys", "Couldn't rotate your stream key. Try again?"),
    };
  }

  revalidatePath(INGEST_SETTINGS_PATH);
  await track("ingest_key_rotated", { kind: "ingest" }, user);
  return { data, error: null };
}

export async function deleteIngestKey(id: string): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Key not found" };

  const adminClient = createAdminClient();
  // Deleting the key would cascade away the stream that is using it. Not atomic:
  // a stream that starts in the gap before the delete still loses its session.
  const live = await ingestKeyHasOpenSession(adminClient, parsedId.data, user.id);
  if (live.error) return { error: toActionError(live.error, "actions/ingest-keys", "Couldn't delete your ingest key. Try again?") };
  if (live.open) return { error: "This key is streaming right now. End the stream first, then delete it." };

  const { error } = await deleteIngestKeyRow(adminClient, parsedId.data, user.id);

  revalidatePath(INGEST_SETTINGS_PATH);
  if (error)
    return { error: toActionError(error, "actions/ingest-keys", "Couldn't delete your stream key. Try again?") };
  await track("ingest_key_deleted", { kind: "ingest" }, user);
  return { error: null };
}

/**
 * Sets the key's SRT passphrase (SWIRL-502): `"generate"` makes a strong one,
 * a string is the user's own (checked against the shared rules), null turns
 * it off. The passphrase is a secret: never logged or tracked.
 */
export async function setSrtPassphrase(
  id: string,
  // "generate" can't clash with an own passphrase: it is under 16 characters.
  passphrase: "generate" | string | null,
): Promise<{ data: IngestStreamKey | null; error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { data: null, error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { data: null, error: "Key not found" };
  if (passphrase !== null && typeof passphrase !== "string") return { data: null, error: "Invalid passphrase" };

  const adminClient = createAdminClient();
  const { data: key, error: keyError } = await selectIngestKeyForUser(adminClient, parsedId.data, user.id);
  if (keyError) {
    return {
      data: null,
      error: toActionError(keyError, "actions/ingest-keys", "Couldn't save the passphrase. Try again?"),
    };
  }
  if (!key) return { data: null, error: "Key not found" };

  let value = passphrase;
  if (value === "generate") value = generateSrtPassphrase();
  else if (value !== null) {
    const problem = srtPassphraseProblem(value, key.stream_key);
    if (problem) return { data: null, error: problem };
  }

  const { data, error } = await setIngestKeySrtPassphrase(adminClient, parsedId.data, user.id, value);
  if (error || !data) {
    // The code only: a constraint error's details hold the whole row, passphrase and stream key included.
    const reported = new Error(`srt passphrase update failed: ${error?.code ?? "no row"}`);
    return {
      data: null,
      error: toActionError(reported, "actions/ingest-keys", "Couldn't save the passphrase. Try again?"),
    };
  }
  revalidatePath(INGEST_SETTINGS_PATH);
  return { data, error: null };
}
