import type { DiscordAllowedMentions } from "@repo/discord-api";
import { isTwitchClipId } from "@repo/schemas/ids";
import { NAME_MAX, TITLE_MAX, cutText, fillText, oneLine } from "./text";

// A clip posted in a server. This one is a plain message on purpose: Discord
// only puts a player under a link in a message's content. A bot can't add a
// video to an embed, a new-style message has no content, and its picture block
// wants the video file itself, which Twitch doesn't give out.

export interface ClipPostInput {
  /** Twitch's id of the clip, the last part of its link. */
  clipId: string;
  title: string;
  creator: string | null;
  streamer: string;
  /** The streamer's own text above the clip, with {streamer} {title} {creator}. */
  text: string;
}

export interface ClipPostPayload {
  content: string;
  allowed_mentions: DiscordAllowedMentions;
}

const CONTENT_MAX = 2000;
const ZERO_WIDTH_SPACE = "\u200b";

export function clipUrl(clipId: string): string {
  if (!isTwitchClipId(clipId)) throw new Error("Not a Twitch clip id");
  return `https://clips.twitch.tv/${clipId}`;
}

/** Addresses in a title or name stay text: they would get a preview of their own, or break the link around them. */
export const clipText = (text: string, max: number): string => oneLine(text.replaceAll("://", `:${ZERO_WIDTH_SPACE}//`), max);

export function buildClipPost(input: ClipPostInput): ClipPostPayload {
  const title = clipText(input.title, TITLE_MAX);
  const creator = clipText(input.creator ?? "", NAME_MAX);
  // The link stands bare on its own line: in <> or behind a word it plays nothing.
  const clip = [title && `**${title}**`, creator && `Clipped by ${creator}`, clipUrl(input.clipId)].filter(Boolean).join("\n");
  const text = cutText(
    fillText(input.text, { streamer: clipText(input.streamer, NAME_MAX), title, creator }),
    CONTENT_MAX - clip.length - 1,
  );
  return { content: text ? `${text}\n${clip}` : clip, allowed_mentions: { parse: [] } };
}
