import { ActionRowBuilder, ButtonBuilder, ButtonStyle } from "discord.js";
import { env } from "@/lib/env";

/** Where a viewer connects their Twitch account to their Discord account, and undoes it. A page of web-streamwizard. */
export const VIEWER_LINK_PATH = "/discord/link";

/** The same address for every server: the page reads from Discord who somebody is, and what we show about it is the same everywhere. */
export const viewerLinkUrl = (): string => new URL(VIEWER_LINK_PATH, env.NEXT_PUBLIC_BASE_URL).href;

export const viewerLinkRow = (): ActionRowBuilder<ButtonBuilder> =>
  new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setLabel("Connect Twitch").setStyle(ButtonStyle.Link).setURL(viewerLinkUrl()),
  );
