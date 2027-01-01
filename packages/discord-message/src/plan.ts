import { toDiscordEmoji } from "@repo/schemas/discord-emoji";
import type { DiscordActionRow, DiscordButton, DiscordCollapsible, DiscordMessageComponent } from "@repo/discord-api";
import { DISCORD_LIMITS, embedCharacterCount } from "./limits";
import { API_BUTTON_STYLE, birthdayButtonCustomId, buttonCustomId, roleButtonCustomId, roleMenuCustomId, workflowButtonCustomId } from "./buttons";
import { countComponents } from "./components";
import { apiFields } from "./fields";
import type { BannerElement, BuiltMessage, ButtonsElement, EmbedElement, FoldoutElement, MessageButton, MessagePicture, PictureKey, RoleMenuElement } from "./schema";
import { bannerAltText, bannerWords, resolveBannerSource, type BannerSource, type BannerWords } from "./themes";

// How a built message becomes Discord messages. A banner is a message of its
// own (an image attachment shows full width, an embed image doesn't); embeds
// that follow each other share one message until Discord's per-message limits
// say otherwise. A fold-out is a message of its own too: it needs Discord's
// new message style, which takes no embeds. A row of buttons, or a dropdown,
// which takes the room of one, goes under the
// embeds or the fold-out right before it, in the same message; with neither
// before it, it is a message of its own. Messages from one bot posted back to
// back group under a single header, so the channel shows one stack, in order.

/** Plain Discord API embed. discord.js and the REST API both take it as is. */
export interface ApiEmbed {
  author?: { name: string; icon_url?: string };
  title?: string;
  description?: string;
  color: number;
  fields?: { name: string; value: string; inline: boolean }[];
  footer?: { text: string; icon_url?: string };
  /** A large image under the text. Discord fetches it by URL. */
  image?: { url: string };
  /** A small one in the top right corner. */
  thumbnail?: { url: string };
}

/** The addresses of the pictures a banner or an embed can show. One that is missing, like the icon of a server without one, is left out. */
export type PictureUrls = Partial<Record<PictureKey, string>>;

/** An upload has its own address. */
const addressOf = (picture: MessagePicture | undefined, pictures: PictureUrls): string | undefined =>
  typeof picture === "string" ? pictures[picture] : picture?.url;

export type PlannedMessage =
  | { kind: "banner"; elementId: string; source: BannerSource; altText: string; words: BannerWords | null; portraitUrl?: string }
  /** `embeds` is empty for buttons and dropdowns that stand alone. */
  | { kind: "embeds"; elementIds: string[]; embeds: ApiEmbed[]; components: DiscordActionRow[] }
  /** Has to be sent with COMPONENTS_V2_FLAG, and without embeds. */
  | { kind: "components"; elementIds: string[]; components: DiscordMessageComponent[] };

function customIdOf(button: Exclude<MessageButton, { kind: "link" }>): string {
  if (button.kind === "role") return roleButtonCustomId(button.id, button.roleId);
  if (button.kind === "workflow") return workflowButtonCustomId(button.id, button.name);
  if (button.kind === "birthday") return birthdayButtonCustomId(button.id);
  return buttonCustomId(button.action, button.id);
}

const toApiButton = (button: MessageButton): DiscordButton =>
  button.kind === "link"
    ? { type: 2, style: API_BUTTON_STYLE.link, label: button.label, url: button.url }
    : { type: 2, style: API_BUTTON_STYLE[button.style], label: button.label, custom_id: customIdOf(button) };

export const toApiActionRow = (row: ButtonsElement): DiscordActionRow => ({ type: 1, components: row.buttons.map(toApiButton) });

/** The same for everybody: Discord can't show who has which role. So nothing is picked in it, and picking nothing is allowed. */
const toApiRoleMenu = (menu: RoleMenuElement): DiscordActionRow => ({
  type: 1,
  components: [
    {
      type: 3,
      custom_id: roleMenuCustomId(menu.id),
      ...(menu.placeholder.trim() && { placeholder: menu.placeholder }),
      min_values: 0,
      max_values: menu.onlyOne ? 1 : menu.roles.length,
      options: menu.roles.map(({ roleId, label, description, emoji }) => ({
        value: roleId,
        label,
        ...(description.trim() && { description }),
        ...(emoji.trim() && { emoji: toDiscordEmoji(emoji.trim()) }),
      })),
    },
  ],
});

export const toApiFoldout = (foldout: FoldoutElement): DiscordCollapsible => ({
  type: 24,
  items: foldout.items.map((item) => ({
    label: item.label,
    ...(item.description.trim() && { description: item.description }),
    ...(item.expanded && { expanded: true }),
    components: [{ type: 10, content: item.text }],
  })),
});

export function toApiEmbed(embed: EmbedElement, pictures: PictureUrls = {}): ApiEmbed {
  const icon = (picture: MessagePicture | undefined) => {
    const address = addressOf(picture, pictures);
    return address && { icon_url: address };
  };
  const thumbnail = addressOf(embed.picture, pictures);
  const image = addressOf(embed.image, pictures);
  const fields = apiFields(embed.fields);
  return {
    ...(embed.author?.name.trim() && { author: { name: embed.author.name, ...icon(embed.author.picture) } }),
    ...(embed.title.trim() && { title: embed.title }),
    ...(embed.description.trim() && { description: embed.description }),
    color: embed.color,
    ...(fields.length > 0 && { fields }),
    ...(embed.footer.trim() && { footer: { text: embed.footer, ...icon(embed.footerPicture) } }),
    ...(thumbnail && { thumbnail: { url: thumbnail } }),
    ...(image && { image: { url: image } }),
  };
}

/** Whether a row still fits in a message, going by its style's limit. */
function hasRoomForRow(planned: Exclude<PlannedMessage, { kind: "banner" }>, row: DiscordActionRow): boolean {
  if (planned.kind === "embeds") return planned.components.length < DISCORD_LIMITS.buttonRowsPerMessage;
  return countComponents([...planned.components, row]) <= DISCORD_LIMITS.componentsPerMessage;
}

function planBanner(banner: BannerElement, message: BuiltMessage, pictures: PictureUrls = {}): PlannedMessage {
  const words = bannerWords(banner, message);
  const portraitUrl = addressOf(words?.portrait, pictures);
  return {
    kind: "banner",
    elementId: banner.id,
    source: resolveBannerSource(banner, message),
    altText: bannerAltText(banner),
    words,
    ...(portraitUrl && { portraitUrl }),
  };
}

export function planDiscordMessages(message: BuiltMessage, pictures?: PictureUrls): PlannedMessage[] {
  const planned: PlannedMessage[] = [];
  let group: { elementIds: string[]; embeds: ApiEmbed[]; characters: number } | null = null;

  const flush = () => {
    if (group) planned.push({ kind: "embeds", elementIds: group.elementIds, embeds: group.embeds, components: [] });
    group = null;
  };

  for (const element of message.elements) {
    if (element.type === "banner") {
      flush();
      planned.push(planBanner(element, message, pictures));
      continue;
    }
    if (element.type === "foldout") {
      flush();
      planned.push({ kind: "components", elementIds: [element.id], components: [toApiFoldout(element)] });
      continue;
    }
    if (element.type === "buttons" || element.type === "roles") {
      flush();
      // After the flush the last message is the one the element before this belongs to.
      const above = planned.at(-1);
      const row = element.type === "buttons" ? toApiActionRow(element) : toApiRoleMenu(element);
      if (above && above.kind !== "banner" && hasRoomForRow(above, row)) {
        above.elementIds.push(element.id);
        above.components.push(row);
      } else {
        planned.push({ kind: "embeds", elementIds: [element.id], embeds: [], components: [row] });
      }
      continue;
    }
    const characters = embedCharacterCount(element);
    if (
      group &&
      (group.embeds.length >= DISCORD_LIMITS.embedsPerMessage ||
        group.characters + characters > DISCORD_LIMITS.embedTotalCharacters)
    ) {
      flush();
    }
    group ??= { elementIds: [], embeds: [], characters: 0 };
    group.elementIds.push(element.id);
    group.embeds.push(toApiEmbed(element, pictures));
    group.characters += characters;
  }
  flush();
  return planned;
}
