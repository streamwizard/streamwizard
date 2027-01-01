import { discordEmojiSchema } from "@repo/schemas/discord-emoji";
import { isSnowflake } from "@repo/schemas/ids";
import {
  isButtonActionKey,
  parseRoleButtonId,
  parseRoleMenuId,
  parseWorkflowButtonId,
  roleButtonCustomId,
  roleMenuCustomId,
  workflowButtonCustomId,
} from "./buttons";
import { apiFields } from "./fields";
import type { BuiltMessage, ButtonsElement, EmbedElement, FoldoutElement, MessageButton, RoleMenuElement } from "./schema";
import { bannerAltText, isKnownTheme } from "./themes";
import { elementTexts, findUnknownVariables, placeholderFor } from "./variables";

// Discord's own limits, plus the few of ours. web-admin runs these on the
// draft before Publish; the bot runs them again on the message with its
// placeholders filled in, since a long server name can push a title over.

export const DISCORD_LIMITS = {
  embedAuthor: 256,
  embedTitle: 256,
  embedDescription: 4096,
  embedFieldName: 256,
  embedFieldValue: 1024,
  embedFields: 25,
  embedFooter: 2048,
  /** Author, title, description, field names and values, and footer of one message's embeds combined. */
  embedTotalCharacters: 6000,
  embedsPerMessage: 10,
  buttonsPerRow: 5,
  buttonRowsPerMessage: 5,
  buttonLabel: 80,
  buttonUrl: 512,
  menuRoles: 25,
  menuPlaceholder: 150,
  menuLabel: 100,
  menuDescription: 100,
  foldoutItems: 10,
  foldoutLabel: 100,
  foldoutDescription: 100,
  /** A new-style message: every component in it, nested ones too, and all its text together. */
  componentsPerMessage: 40,
  componentsTotalCharacters: 4000,
  /** Alt text of an attachment, which is where a banner's label goes. */
  bannerText: 1024,
  /** Discord's upload cap for bots in servers without boosts. */
  imageBytes: 10 * 1024 * 1024,
} as const;

/** Ours: keeps a publish to a sane number of Discord messages. */
export const DEFAULT_MAX_ELEMENTS = 20;

export const BANNER_RECOMMENDED_SIZE = { width: 545, height: 127 } as const;
/** A tall one, with room for somebody's picture above the words. */
export const TALL_BANNER_SIZE = { width: 545, height: 245 } as const;

export const bannerSize = (tall: boolean | undefined) => (tall ? TALL_BANNER_SIZE : BANNER_RECOMMENDED_SIZE);

/** More pixels than any photo camera makes. Past this, unpacking a banner costs the bot too much memory. */
export const MAX_BANNER_PIXELS = 24_000_000;

export const BANNER_IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
} as const;

export type BannerImageType = keyof typeof BANNER_IMAGE_TYPES;

export type IssueCode =
  | "too_many_elements"
  | "no_elements"
  | "single_embed_only"
  | "embed_empty"
  | "picture_alone"
  | "too_long"
  | "too_many_fields"
  | "embed_total_too_long"
  | "buttons_empty"
  | "too_many_buttons"
  | "button_incomplete"
  | "roles_empty"
  | "too_many_roles"
  | "role_incomplete"
  | "foldout_empty"
  | "too_many_items"
  | "item_incomplete"
  | "foldout_total_too_long"
  | "unknown_variable"
  | "unknown_theme"
  | "image_type"
  | "image_size";

export interface MessageIssue {
  code: IssueCode;
  /** The element to highlight; `null` for the message as a whole. */
  elementId: string | null;
  /** Sentence an admin can act on. */
  message: string;
}

export interface ValidateOptions {
  maxElements?: number;
  /** For uses that are one embed and nothing else, like a level-up message. */
  singleEmbed?: boolean;
  /** Placeholder keys the feature can fill. Omit to skip the check (the bot does, after filling them). */
  allowedVariables?: readonly string[];
}

// Discord counts UTF-16 code units, the same as String.length.
const tooLong = (elementId: string, what: string, value: string, max: number): MessageIssue[] =>
  value.length > max
    ? [{ code: "too_long", elementId, message: `${what} is ${value.length} characters. Discord allows ${max}.` }]
    : [];

export function embedCharacterCount(embed: EmbedElement): number {
  return (
    (embed.author?.name.length ?? 0) +
    embed.title.length +
    embed.description.length +
    embed.footer.length +
    apiFields(embed.fields).reduce((sum, field) => sum + field.name.length + field.value.length, 0)
  );
}

function validateEmbed(embed: EmbedElement): MessageIssue[] {
  const issues: MessageIssue[] = [];
  const hasText = [embed.author?.name ?? "", embed.title, embed.description, ...embed.fields.map((f) => f.name + f.value)].some((t) => t.trim());
  // Of a picture the bot looks up nobody knows yet whether there is one.
  if (!hasText && typeof embed.image !== "object") {
    issues.push({ code: "embed_empty", elementId: embed.id, message: "This embed is empty. Give it a title, some text or a large picture." });
  }
  if (embed.author?.picture && !embed.author.name.trim()) {
    issues.push({ code: "picture_alone", elementId: embed.id, message: "Discord only shows the author's picture next to a name. Write one, or take the picture off." });
  }
  if (embed.footerPicture && !embed.footer.trim()) {
    issues.push({ code: "picture_alone", elementId: embed.id, message: "Discord only shows the footer's picture next to a text. Write one, or take the picture off." });
  }
  issues.push(
    ...tooLong(embed.id, "Embed author", embed.author?.name ?? "", DISCORD_LIMITS.embedAuthor),
    ...tooLong(embed.id, "Embed title", embed.title, DISCORD_LIMITS.embedTitle),
    ...tooLong(embed.id, "Embed text", embed.description, DISCORD_LIMITS.embedDescription),
    ...tooLong(embed.id, "Embed footer", embed.footer, DISCORD_LIMITS.embedFooter),
  );
  if (apiFields(embed.fields).length > DISCORD_LIMITS.embedFields) {
    issues.push({
      code: "too_many_fields",
      elementId: embed.id,
      message: "There are too many rows of text. Remove one.",
    });
  }
  for (const field of embed.fields) {
    issues.push(
      ...tooLong(embed.id, "A heading in a row", field.name, DISCORD_LIMITS.embedFieldName),
      ...tooLong(embed.id, "A text in a row", field.value, DISCORD_LIMITS.embedFieldValue),
    );
  }
  const total = embedCharacterCount(embed);
  if (total > DISCORD_LIMITS.embedTotalCharacters) {
    issues.push({
      code: "embed_total_too_long",
      elementId: embed.id,
      message: `This embed is ${total} characters in total. Discord allows ${DISCORD_LIMITS.embedTotalCharacters}.`,
    });
  }
  return issues;
}

function validateFoldout(foldout: FoldoutElement): MessageIssue[] {
  const issues: MessageIssue[] = [];
  const elementId = foldout.id;
  if (foldout.items.length === 0) {
    issues.push({ code: "foldout_empty", elementId, message: "This fold-out has no parts. Add one or remove the fold-out." });
  }
  if (foldout.items.length > DISCORD_LIMITS.foldoutItems) {
    issues.push({
      code: "too_many_items",
      elementId,
      message: `This fold-out has ${foldout.items.length} parts. Discord allows ${DISCORD_LIMITS.foldoutItems}. Add a second fold-out for the rest.`,
    });
  }
  if (foldout.items.some((item) => !item.label.trim() || !item.text.trim())) {
    issues.push({ code: "item_incomplete", elementId, message: "Every part of a fold-out needs a title and some text." });
  }
  for (const item of foldout.items) {
    issues.push(
      ...tooLong(elementId, "Fold-out title", item.label, DISCORD_LIMITS.foldoutLabel),
      ...tooLong(elementId, "Fold-out description", item.description, DISCORD_LIMITS.foldoutDescription),
    );
  }
  const total = foldout.items.reduce((sum, item) => sum + item.text.length, 0);
  if (total > DISCORD_LIMITS.componentsTotalCharacters) {
    issues.push({
      code: "foldout_total_too_long",
      elementId,
      message: `The texts in this fold-out are ${total} characters together. Discord allows ${DISCORD_LIMITS.componentsTotalCharacters}. Add a second fold-out for the rest.`,
    });
  }
  return issues;
}

const WEB_ADDRESS = /^https?:\/\/[^\s]+$/i;

/** What a button still misses before a press can do something. Null when it is complete. */
function missingFromButton(button: MessageButton): string | null {
  switch (button.kind) {
    case "link":
      return WEB_ADDRESS.test(button.url) ? null : "needs a web address that starts with https://.";
    case "action":
      return isButtonActionKey(button.action) ? null : "has an action that doesn't exist anymore. Pick another one.";
    // A press only brings back the custom id, so what counts is that it reads back whole.
    case "role":
      return parseRoleButtonId(roleButtonCustomId(button.id, button.roleId)) ? null : "needs a role. Pick one.";
    case "workflow":
      return parseWorkflowButtonId(workflowButtonCustomId(button.id, button.name)) ? null : "needs a workflow. Pick one.";
    case "birthday":
      return null;
  }
}

function validateButtons(row: ButtonsElement): MessageIssue[] {
  const issues: MessageIssue[] = [];
  if (row.buttons.length === 0) {
    issues.push({ code: "buttons_empty", elementId: row.id, message: "This row has no buttons. Add one or remove the row." });
  }
  if (row.buttons.length > DISCORD_LIMITS.buttonsPerRow) {
    issues.push({
      code: "too_many_buttons",
      elementId: row.id,
      message: `This row has ${row.buttons.length} buttons. Discord allows ${DISCORD_LIMITS.buttonsPerRow}. Add a second row for the rest.`,
    });
  }
  for (const button of row.buttons) {
    const name = button.label.trim() ? `"${button.label.trim()}"` : "A button";
    if (!button.label.trim()) {
      issues.push({ code: "button_incomplete", elementId: row.id, message: "Every button needs a label." });
    }
    issues.push(...tooLong(row.id, "Button label", button.label, DISCORD_LIMITS.buttonLabel));
    const missing = missingFromButton(button);
    if (missing) issues.push({ code: "button_incomplete", elementId: row.id, message: `${name} ${missing}` });
    if (button.kind === "link") issues.push(...tooLong(row.id, "Button link", button.url, DISCORD_LIMITS.buttonUrl));
  }
  return issues;
}

/** What a line in a role dropdown still misses, or has wrong. */
function problemsOfMenuRole({ roleId, label, emoji }: RoleMenuElement["roles"][number]): string[] {
  const name = label.trim() ? `"${label.trim()}"` : "A role in the dropdown";
  return [
    ...(label.trim() ? [] : ["Every role in a dropdown needs a name."]),
    ...(isSnowflake(roleId) ? [] : [`${name} needs a role. Pick one.`]),
    ...(discordEmojiSchema.safeParse(emoji).success ? [] : [`${name} has an emoji Discord doesn't know. Use one emoji, or leave it empty.`]),
  ];
}

function validateRoleMenu(menu: RoleMenuElement): MessageIssue[] {
  const { id: elementId, roles } = menu;
  const issues: MessageIssue[] = [];
  if (roles.length === 0) {
    issues.push({ code: "roles_empty", elementId, message: "This dropdown has no roles. Add one or remove the dropdown." });
  }
  if (roles.length > DISCORD_LIMITS.menuRoles) {
    issues.push({
      code: "too_many_roles",
      elementId,
      message: `This dropdown has ${roles.length} roles. Discord allows ${DISCORD_LIMITS.menuRoles}. Add a second dropdown for the rest.`,
    });
  }
  // A choice only brings back the custom id and the roles, so what counts is that both read back.
  if (!parseRoleMenuId(roleMenuCustomId(elementId))) {
    issues.push({ code: "role_incomplete", elementId, message: "This dropdown can't be used. Delete it and add a new one." });
  }
  const picked = roles.map(({ roleId }) => roleId).filter(Boolean);
  if (new Set(picked).size < picked.length) {
    issues.push({ code: "role_incomplete", elementId, message: "A role is in this dropdown twice. Discord only takes it once, so remove one." });
  }
  issues.push(...tooLong(elementId, "The text in the dropdown", menu.placeholder, DISCORD_LIMITS.menuPlaceholder));
  for (const role of roles) {
    issues.push(
      ...problemsOfMenuRole(role).map((message) => ({ code: "role_incomplete" as const, elementId, message })),
      ...tooLong(elementId, "A name in the dropdown", role.label, DISCORD_LIMITS.menuLabel),
      ...tooLong(elementId, "A short text in the dropdown", role.description, DISCORD_LIMITS.menuDescription),
    );
  }
  return issues;
}

/** Everything wrong with the message. Empty means it can be sent. */
export function validateMessage(message: BuiltMessage, options: ValidateOptions = {}): MessageIssue[] {
  const maxElements = options.maxElements ?? DEFAULT_MAX_ELEMENTS;
  const issues: MessageIssue[] = [];

  if (message.elements.length === 0) {
    issues.push({ code: "no_elements", elementId: null, message: "The message is empty. Add a banner, an embed or buttons." });
  }
  if (message.elements.length > maxElements) {
    issues.push({
      code: "too_many_elements",
      elementId: null,
      message: `The message has ${message.elements.length} elements. The limit is ${maxElements}.`,
    });
  }
  if (options.singleEmbed && (message.elements.length > 1 || message.elements.some((el) => el.type !== "embed"))) {
    issues.push({ code: "single_embed_only", elementId: null, message: "This message is one embed and nothing else." });
  }
  if (!isKnownTheme(message.themeId)) {
    issues.push({ code: "unknown_theme", elementId: null, message: "That theme doesn't exist anymore. Pick another one." });
  }

  for (const element of message.elements) {
    if (element.type === "banner") {
      issues.push(...tooLong(element.id, "Banner text", bannerAltText(element), DISCORD_LIMITS.bannerText));
    } else if (element.type === "buttons") {
      issues.push(...validateButtons(element));
    } else if (element.type === "roles") {
      issues.push(...validateRoleMenu(element));
    } else if (element.type === "foldout") {
      issues.push(...validateFoldout(element));
    } else {
      issues.push(...validateEmbed(element));
    }
    if (options.allowedVariables) {
      const unknown = new Set(elementTexts(element).flatMap((t) => findUnknownVariables(t, options.allowedVariables ?? [])));
      for (const key of unknown) {
        issues.push({
          code: "unknown_variable",
          elementId: element.id,
          message: `${placeholderFor(key)} isn't a variable here, so Discord would show it as typed.`,
        });
      }
    }
  }
  return issues;
}

/** Checks an upload before it goes anywhere. Type comes from the browser, so servers sniff the bytes too. */
export function validateBannerImage(file: { type: string; size: number }): MessageIssue[] {
  if (!(file.type in BANNER_IMAGE_TYPES)) {
    return [{ code: "image_type", elementId: null, message: "That isn't a png, jpg or gif." }];
  }
  if (file.size > DISCORD_LIMITS.imageBytes) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    return [{ code: "image_size", elementId: null, message: `That image is ${mb} MB. Discord allows 10 MB.` }];
  }
  return [];
}

/** The image type the bytes really are, or `null`. Magic numbers for png, jpg and gif. */
export function sniffBannerImageType(bytes: Uint8Array): BannerImageType | null {
  const starts = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
  return null;
}

/**
 * Whether a banner's picture is an upload in this folder ("https://cdn/x/").
 * Only an address in its plainest form counts: what is checked here is then
 * letter for letter what gets fetched, with no ".." or odd spelling between.
 */
export function isUploadIn(folder: string, address: string): boolean {
  const parsed = URL.parse(address);
  return parsed?.protocol === "https:" && parsed.href === address && address.startsWith(folder);
}
