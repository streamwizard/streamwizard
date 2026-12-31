import {
  escapeMarkdown,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
  type Guild,
  type GuildMember,
} from "discord.js";
import {
  isUploadIn,
  COMPONENTS_V2_FLAG,
  DISCORD_LIMITS,
  countComponents,
  planDiscordMessages,
  resolveMessage,
  uploadedPictures,
  validateMessage,
  type ApiEmbed,
  type BannerImageSource,
  type BuiltMessage,
  type MessageIssue,
  type PictureUrls,
  type PlannedMessage,
  type ValidateOptions,
  type VariableValues,
} from "@repo/discord-message";
import { bannerAddress, loadBanner, type BannerFile } from "./banner-file";

// Sends a message designed in web-admin's message builder, or updates the one
// already in the channel. Any feature can call it: welcome channel, rules,
// DMs, level-ups. Pure apart from the channel it is handed (no env, no DB), so
// callers store the returned ids and tests run against a fake channel.

/** A row the calling feature adds itself, as Discord API JSON (a builder's toJSON()). */
export type ExtraActionRow = APIActionRowComponent<APIComponentInMessageActionRow>;

type Planned<Kind extends PlannedMessage["kind"]> = Extract<PlannedMessage, { kind: Kind }>;

interface PlainPayload {
  embeds: ApiEmbed[];
  /** Always sent, empty included: on an edit that is what takes removed buttons away. */
  components: (Planned<"embeds">["components"][number] | ExtraActionRow)[];
  files: { attachment: string | Buffer; name: string; description?: string }[];
  allowedMentions: AllowedMentions;
}

/** Discord's new message style, which a fold-out needs. It takes no embeds, not even an empty list. */
interface ComponentsPayload {
  flags: typeof COMPONENTS_V2_FLAG;
  components: (Planned<"components">["components"][number] | ExtraActionRow)[];
  files: [];
  allowedMentions: AllowedMentions;
}

export type BuiltMessagePayload = PlainPayload | ComponentsPayload;

const isNewStyle = (payload: BuiltMessagePayload): payload is ComponentsPayload => "flags" in payload;

type AllowedMentions = { parse: ("users" | "roles" | "everyone")[]; users?: string[] };

/** The slice of a discord.js channel this needs. Text channels, threads and DMs all fit. */
export interface BuiltMessageChannel {
  id: string;
  send(payload: BuiltMessagePayload): Promise<{ id: string }>;
  messages: {
    // `attachments: []` drops the old banner image; without it Discord keeps it next to the new one.
    edit(messageId: string, payload: BuiltMessagePayload & { attachments: [] }): Promise<{ id: string }>;
    delete(messageId: string): Promise<unknown>;
    fetch(messageId: string): Promise<{ flags: { readonly bitfield: number } }>;
  };
}

export interface PublishBuiltMessageInput {
  channel: BuiltMessageChannel;
  message: BuiltMessage;
  /** Filled into [placeholders]. See guildVariableValues and memberVariableValues. */
  values: VariableValues;
  /** For banners and embeds with somebody's picture on them. One without an address goes without it. */
  pictures?: PictureUrls;
  /** What an earlier publish left behind, so it gets updated instead of posted twice. */
  previous?: { channel: BuiltMessageChannel | null; messageIds: string[] } | null;
  /**
   * Only edit `previous`, and never delete a message of it: the caller does
   * that with the ones that aren't in the answer. Throws CantEditError when
   * editing can't do it.
   */
  onlyEdit?: boolean;
  /** Nothing pings by default. A join message passes `{ parse: [], users: [member.id] }`. */
  allowedMentions?: AllowedMentions;
  validate?: ValidateOptions;
  /**
   * Rows the feature owns, outside the designed message: a ticket panel's
   * Create Ticket button. They go under the last embeds when there is room,
   * else in a message of their own at the end.
   */
  extraRows?: ExtraActionRow[];
  /** Uploaded banners must live under this URL (the CDN). Unset refuses every upload. */
  allowedUploadBase?: string;
  /** Local path or URL for a banner image. Tests swap it out. */
  resolveBannerFile?: (source: BannerImageSource) => string;
}

/** The message can't be sent as designed. `issues` are written for the admin. */
export class BuiltMessageError extends Error {
  constructor(readonly issues: MessageIssue[]) {
    super(issues[0]?.message ?? "The message can't be sent");
    this.name = "BuiltMessageError";
  }
}

/**
 * Discord failed partway. `messageIds` is everything of ours that may still be
 * in the channel; store it, so the next publish cleans up instead of doubling.
 */
export class BuiltMessageSendError extends Error {
  constructor(
    readonly messageIds: string[],
    override readonly cause: unknown,
    /** How many of them are the way they should be. */
    readonly done = 0,
  ) {
    super("Discord rejected part of the message");
    this.name = "BuiltMessageSendError";
  }
}

/** With `onlyEdit`: an old message is gone, in another channel, or in a style that an edit can't change. */
export class CantEditError extends Error {}

const UNKNOWN_MESSAGE = 10008;
const INVALID_BODY = 50035;
const hasCode = (error: unknown, code: number) => (error as { code?: unknown } | null)?.code === code;

/** A picture somebody uploaded that isn't there anymore, or that nothing can read. */
const unusableUpload = (elementId: string): BuiltMessageError =>
  new BuiltMessageError([{ code: "image_type", elementId, message: "We couldn't use that banner image. Upload it again." }]);

async function bannerFile(planned: Planned<"banner">, resolveBannerFile: (source: BannerImageSource) => string): Promise<BannerFile> {
  try {
    const { source } = planned;
    return await loadBanner(source.kind === "colors" ? null : resolveBannerFile(source), planned.words, planned.portraitUrl);
  } catch (error) {
    // A theme that can't be read is ours to fix, not something to ask the streamer.
    if (planned.source.kind === "upload") throw unusableUpload(planned.elementId);
    throw error;
  }
}

async function toPayload(
  planned: PlannedMessage,
  index: number,
  allowedMentions: AllowedMentions,
  resolveBannerFile: (source: BannerImageSource) => string,
): Promise<BuiltMessagePayload> {
  if (planned.kind === "embeds") return { embeds: planned.embeds, components: planned.components, files: [], allowedMentions };
  if (planned.kind === "components") return { flags: COMPONENTS_V2_FLAG, components: planned.components, files: [], allowedMentions };
  const { attachment, extension } = await bannerFile(planned, resolveBannerFile);
  return {
    embeds: [],
    components: [],
    files: [{ attachment, name: `banner-${index + 1}.${extension}`, ...(planned.altText && { description: planned.altText }) }],
    allowedMentions,
  };
}

const MAX_ROWS_PER_MESSAGE = 5;

/** A banner message takes no components, and the others hold so many; past that, the rows get their own message. */
function hasRoomForRows(payload: BuiltMessagePayload, rows: ExtraActionRow[]): boolean {
  if (isNewStyle(payload)) return countComponents([...payload.components, ...rows]) <= DISCORD_LIMITS.componentsPerMessage;
  return payload.files.length === 0 && payload.components.length + rows.length <= MAX_ROWS_PER_MESSAGE;
}

function addExtraRows(payloads: BuiltMessagePayload[], rows: ExtraActionRow[], allowedMentions: AllowedMentions): void {
  if (rows.length === 0) return;
  const last = payloads.at(-1);
  if (last && hasRoomForRows(last, rows)) {
    last.components.push(...rows);
    return;
  }
  payloads.push({ embeds: [], components: rows, files: [], allowedMentions });
}

function checkUploads(message: BuiltMessage, allowedUploadBase: string | undefined): MessageIssue[] {
  const base = allowedUploadBase ? `${allowedUploadBase.replace(/\/$/, "")}/` : null;
  // Colours hide the background a banner had, so nobody gets to see that one. The picture on it still shows.
  const elements = message.elements.map((element) => (element.type === "banner" && element.backdrop?.colors ? { ...element, image: null } : element));
  return uploadedPictures({ ...message, elements }).flatMap(({ elementId, url }) => {
    if (base && isUploadIn(base, url)) return [];
    return [
      {
        code: "image_type" as const,
        elementId,
        message: base ? "The bot can't use one of the pictures. Pick it again, or upload it again." : "The bot isn't set up for uploaded pictures.",
      },
    ];
  });
}

/**
 * Whether a message in the channel is in the new style. Null when Discord
 * won't say: it was deleted, or the bot may not read the channel's history.
 */
async function readStyle(channel: BuiltMessageChannel, messageId: string): Promise<boolean | null> {
  const message = await channel.messages.fetch(messageId).catch(() => null);
  return message && (message.flags.bitfield & COMPONENTS_V2_FLAG) !== 0;
}

/**
 * Posts the message in order, or brings an earlier publish in line with it:
 * messages that still exist are edited where they stand, extra ones are
 * deleted, new ones go at the end. If an old message is gone, the channel
 * changed, or an old message is in another style than what takes its place
 * (an edit can't change that), everything is posted fresh so the order holds.
 * Returns the ids now in the channel, top to bottom.
 */
export async function publishBuiltMessage(input: PublishBuiltMessageInput): Promise<{ messageIds: string[] }> {
  const { channel, previous, allowedMentions = { parse: [] }, resolveBannerFile = bannerAddress } = input;

  // Limits are checked with the placeholders filled in: a long server name
  // can push a title over that fit in the builder.
  const resolved = resolveMessage(input.message, input.values);
  const planned = planDiscordMessages(resolved, input.pictures);
  const issues = [...validateMessage(resolved, input.validate), ...checkUploads(resolved, input.allowedUploadBase)];
  if (issues.length > 0) throw new BuiltMessageError(issues);

  // Before anything is sent: a banner that can't be made leaves the channel as it is.
  const payloads = await Promise.all(planned.map((item, i) => toPayload(item, i, allowedMentions, resolveBannerFile)));
  addExtraRows(payloads, input.extraRows ?? [], allowedMentions);
  const oldIds = previous?.messageIds ?? [];
  const sameChannel = previous?.channel?.id === channel.id;
  const deleteOld = async (ids: string[]) => {
    // Already deleted by a mod, or the channel is gone: either way it's not there anymore.
    for (const id of ids) await previous?.channel?.messages.delete(id).catch(() => {});
  };

  const oldStyles = sameChannel ? await Promise.all(oldIds.slice(0, payloads.length).map((id) => readStyle(channel, id))) : [];
  const sent: string[] = [];
  const styleChanged = payloads.some((payload, i) => i < oldStyles.length && (oldStyles[i] ?? false) !== isNewStyle(payload));
  let postFresh = !sameChannel || styleChanged;
  if (postFresh && input.onlyEdit) throw new CantEditError();
  try {
    if (!postFresh) {
      for (const [i, payload] of payloads.entries()) {
        const oldId = oldIds[i];
        if (!oldId) {
          sent.push((await channel.send(payload)).id);
          continue;
        }
        try {
          sent.push((await channel.messages.edit(oldId, { ...payload, attachments: [] })).id);
        } catch (error) {
          // The limits were checked, so a refusal of a message nobody could look at is about its style.
          const otherStyle = oldStyles[i] === null && hasCode(error, INVALID_BODY);
          if (!hasCode(error, UNKNOWN_MESSAGE) && !otherStyle) throw error;
          postFresh = true;
          break;
        }
      }
      if (postFresh && input.onlyEdit) throw new CantEditError();
      if (!postFresh && !input.onlyEdit) await deleteOld(oldIds.slice(payloads.length));
    }

    if (postFresh) {
      await deleteOld([...new Set([...oldIds, ...sent])]);
      sent.length = 0;
      for (const payload of payloads) sent.push((await channel.send(payload)).id);
    }
  } catch (error) {
    if (error instanceof CantEditError) throw error;
    const leftovers = postFresh ? [] : oldIds.slice(sent.length);
    throw new BuiltMessageSendError([...sent, ...leftovers], error, sent.length);
  }

  return { messageIds: sent };
}

/** Values every feature can fill. Names are escaped so a server called **Bold** doesn't restyle the text. */
export function guildVariableValues(guild: Pick<Guild, "name" | "memberCount">): VariableValues {
  return {
    "server.name": escapeMarkdown(guild.name),
    "server.member_count": guild.memberCount.toLocaleString("en-US"),
  };
}

/** For messages about one member: welcome, goodbye, level-up. */
export function memberVariableValues(member: Pick<GuildMember, "id" | "displayName" | "guild">): VariableValues {
  return {
    ...guildVariableValues(member.guild),
    "member.mention": `<@${member.id}>`,
    "member.name": escapeMarkdown(member.displayName),
  };
}
