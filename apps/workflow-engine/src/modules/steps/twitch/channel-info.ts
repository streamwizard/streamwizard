import { twitchChannelInfo } from "@repo/workflows/catalog/twitch-channel";
import { defineHandler } from "../types";
import { twitchFailure } from "./errors";
import { stepText } from "./text";

/** Twitch's longest stream title. */
const TITLE_MAX = 140;

export const channelInfoHandler = defineHandler(twitchChannelInfo, async ({ config, scope, ctx, services }) => {
  const twitch = services.twitch(ctx.broadcasterId);
  const title = config.title ? stepText(config.title, scope, false, TITLE_MAX) : "";
  const categoryName = config.category ? stepText(config.category, scope, false, 200) : "";

  let category: { id: string; name: string } | undefined;
  if (categoryName) {
    try {
      const found = await twitch.search.searchCategories(categoryName, 10);
      // The exact name wins ("Minecraft" over "Minecraft Dungeons"); else Twitch's best match.
      category = found.find((c) => c.name.toLowerCase() === categoryName.toLowerCase()) ?? found[0];
    } catch (error) {
      return twitchFailure(error, "Category search");
    }
    if (!category && !title) return { skip: `There's no Twitch category called ${categoryName}.` };
  }
  if (!title && !category) return { skip: "There was no title or category to set." };

  try {
    await twitch.channels.updateChannelInfo(ctx.broadcasterId, {
      ...(title ? { title } : {}),
      ...(category ? { game_id: category.id } : {}),
    });
  } catch (error) {
    return twitchFailure(error, "Title and category change");
  }
  const parts = [title && `title to "${title}"`, category && `category to ${category.name}`].filter(Boolean);
  const missed = categoryName && !category ? ` No Twitch category called ${categoryName}, so the category stayed.` : "";
  return { ok: true, message: `Changed the ${parts.join(" and the ")}.${missed}` };
});
