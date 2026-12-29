import type { ContentLabelId, UpdateChannelParams } from "@repo/twitch-api";
import { CONTENT_LABELS, TAG_LIMITS, twitchChannelInfo } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler, StepError } from "../types";
import { helixStatus, isNotAllowed, twitchFailure } from "./errors";
import { cutText } from "@repo/workflows/lib/text";
import { stepText } from "./text";

/** Twitch's longest stream title. */
const TITLE_MAX = 140;

/** Comma-separated text as Twitch tags: letters and numbers only, 25 characters, at most 10, no repeats. */
export function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of text.split(",")) {
    const tag = cutText(raw.replace(/[^\p{L}\p{N}]/gu, ""), TAG_LIMITS.length);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
    if (tags.length === TAG_LIMITS.count) break;
  }
  return tags;
}

/** The content labels and branded flag the step turns on or off; "keep" ones are left out. */
export function labelChanges(config: Record<string, unknown>): Pick<UpdateChannelParams, "content_classification_labels" | "is_branded_content"> {
  const labels = CONTENT_LABELS.flatMap((l) => {
    const state = config[`label${l.id}`];
    return state === "on" || state === "off" ? [{ id: l.id as ContentLabelId, is_enabled: state === "on" }] : [];
  });
  return {
    ...(labels.length > 0 ? { content_classification_labels: labels } : {}),
    ...(config.branded === "on" || config.branded === "off" ? { is_branded_content: config.branded === "on" } : {}),
  };
}

/** What a 400 can be about, from what the step sent. */
function refusedReason(update: UpdateChannelParams): string {
  const reasons = [
    update.tags?.length ? "a tag may not be allowed" : "",
    update.game_id ? "your account may not be allowed to use that category" : "",
    update.delay !== undefined ? "only Partners can set a stream delay" : "",
  ].filter(Boolean);
  return reasons.length > 0 ? `Twitch refused the change: ${reasons.join(", or ")}.` : "Twitch refused the change.";
}

export const channelInfoHandler = defineHandler(twitchChannelInfo, async ({ config, scope, ctx, services }) => {
  const twitch = services.twitch(ctx.broadcasterId);
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  const categoryName = config.category ? stepText(config.category, scope, false, 200) : "";
  const tags = config.clearTags ? [] : config.tags ? parseTags(stepText(config.tags, scope, false, 400)) : [];

  let category: { id: string; name: string } | undefined;
  if (categoryName) {
    try {
      const found = await twitch.search.searchCategories(categoryName, 10);
      // The exact name wins ("Minecraft" over "Minecraft Dungeons"); else Twitch's best match.
      category = found.find((c) => c.name.toLowerCase() === categoryName.toLowerCase()) ?? found[0];
    } catch (error) {
      return twitchFailure(error, "Category search");
    }
  }

  const update: UpdateChannelParams = {
    ...(title ? { title } : {}),
    ...(category ? { game_id: category.id } : {}),
    ...(config.clearTags || tags.length > 0 ? { tags } : {}),
    ...(config.language && config.language !== "keep" ? { broadcaster_language: config.language } : {}),
    ...(config.delay !== undefined ? { delay: config.delay } : {}),
    ...labelChanges(config),
  };
  if (Object.keys(update).length === 0) {
    return { skip: categoryName ? `There's no Twitch category called ${categoryName}.` : "There was nothing to change." };
  }

  try {
    await twitch.channels.updateChannelInfo(ctx.broadcasterId, update);
  } catch (error) {
    const status = helixStatus(error);
    // 409: branded content can't change right now. 403: a content label this account can't use.
    if (status === 409) return { skip: "Twitch won't change branded content right now." };
    if (isNotAllowed(error) && update.content_classification_labels) {
      throw new StepError("Twitch doesn't let your channel use those content labels.", false, { cause: error });
    }
    if (isNotAllowed(error) && config.delay !== undefined) return { skip: "Only Partners can set a stream delay." };
    if (status === 400) return { skip: refusedReason(update) };
    return twitchFailure(error, "Stream info change");
  }
  const parts = [title && `title to "${title}"`, category && `category to ${category.name}`, (config.clearTags || tags.length > 0) && "tags"].filter(Boolean);
  const missed = categoryName && !category ? ` No Twitch category called ${categoryName}, so the category stayed.` : "";
  return {
    ok: true,
    message: `Changed the ${parts.length > 0 ? parts.join(" and the ") : "stream info"}.${missed}`,
    outputs: { title, category: category?.name ?? "" },
  };
});
