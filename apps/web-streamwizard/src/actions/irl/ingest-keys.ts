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
import { ingestKeyLabelSchema } from "@/schemas/ingest";
import { canCreateIngestKeys, INGEST_PLAN_REQUIRED } from "@/lib/obs/ingest-access";
import { planRefusal } from "@/lib/plan-refusal";
import { track } from "@/lib/tracking/track";
import { createAdminClient } from "@repo/supabase/next/admin";
import { getDiscordUserIdForUser } from "@repo/supabase/queries/discord/discord";
import { getActiveIngestNodeHosts } from "@repo/supabase/queries/ingest/nodes";
import { sendDiscordDirectMessage, type DiscordMessagePayload } from "@repo/discord-api";
import { revalidatePath } from "next/cache";

const INGEST_SETTINGS_PATH = "/dashboard/irl/ingest";

const CREATE_FAILED = "Couldn't create your ingest key. Try again?";

const STREAMWIZARD_BLURPLE = 0x7c5cff;

/** Public host encoders push to — the linked ingest node's public domain when
 * ops has set one, else its public IP, falling back to env/placeholder only
 * when no node is linked. Mirrors CloudObsPage. */
async function resolveIngestHost(adminClient: ReturnType<typeof createAdminClient>): Promise<string> {
  const hosts = await getActiveIngestNodeHosts(adminClient);
  return (
    hosts?.public_hostname ?? hosts?.public_ip ?? env.NEXT_PUBLIC_INGEST_HOST ?? "your-stream-server"
  );
}

function ingestKeyDmEmbed(label: string, streamKey: string, host: string): DiscordMessagePayload {
  return {
    embeds: [
      {
        title: "🔑 Ingest Key",
        description: `**Don't share this. Don't show it on stream.** Anyone who gets this key can stream to your channel.\n\nConnection info for **${label}** is below. Your stream ID is blurred. Tap it to reveal, tap the code block to copy. Most encoders have separate fields for the URL and the stream ID.`,
        color: STREAMWIZARD_BLURPLE,
        fields: [
          { name: "SRT URL", value: `\`\`\`srt://${host}:8888\`\`\`` },
          { name: "SRTLA URL", value: `\`\`\`srtla://${host}:5000\`\`\`` },
          { name: "Stream ID", value: `||\`\`\`${streamKey}\`\`\`||` },
          {
            name: "Key leaked?",
            value: "Rotate it right away from Manage keys below. Streaming won't stop until you do.",
          },
        ],
      },
    ],
    components: [
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 5,
            label: "Manage keys",
            url: `${env.NEXT_PUBLIC_BASE_URL}${INGEST_SETTINGS_PATH}`,
          },
        ],
      },
    ],
  };
}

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

    const host = await resolveIngestHost(adminClient);
    await sendDiscordDirectMessage(discordUserId, ingestKeyDmEmbed(label, streamKey, host));
  } catch (err) {
    reportError(err, "ingest-keys.notifyDiscord");
  }
}

/** Creates the user's ingest key. The returned `stream_key` is the only time the key is readable. */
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
    return { data: null, error: "You've already got an ingest key. Rotate it instead." };
  }

  const streamKey = randomHexKey();
  const { data, error } = await insertIngestKey(adminClient, {
    user_id: user.id,
    streamKey,
    label: parsedLabel.data || "My Ingest Key",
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

  return { data, error: error ? toActionError(error, "actions/ingest-keys", "Couldn't load your ingest keys. Try again?") : null };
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
    return { data: null, error: toActionError(error, "actions/ingest-keys", "Couldn't rotate your ingest key. Try again?") };
  }

  await notifyDiscord(user.id, data.label, streamKey);

  revalidatePath(INGEST_SETTINGS_PATH);
  await track("ingest_key_rotated", { kind: "ingest" }, user);
  return { data: { ...data, stream_key: streamKey }, error: null };
}

export async function deleteIngestKey(id: string): Promise<{ error: string | null }> {
  const ctx = await tryAuthContext();
  if (!ctx) return { error: "Unauthorized" };
  const { user } = ctx;
  const parsedId = guidSchema.safeParse(id);
  if (!parsedId.success) return { error: "Key not found" };

  const adminClient = createAdminClient();
  const { error } = await deleteIngestKeyRow(adminClient, parsedId.data, user.id);

  revalidatePath(INGEST_SETTINGS_PATH);
  if (error) return { error: toActionError(error, "actions/ingest-keys", "Couldn't delete your ingest key. Try again?") };
  await track("ingest_key_deleted", { kind: "ingest" }, user);
  return { error: null };
}
