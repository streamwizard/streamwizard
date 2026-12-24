import type { DiscordAllowedMentions, DiscordContainer, DiscordMessageComponent, DiscordTextDisplay } from "@repo/discord-api";
import { isSnowflake } from "@repo/schemas/ids";
import { countText, silentPayload, type ComponentsPayload } from "./components";
import { DISCORD_LIMITS } from "./limits";
import { DEFAULT_EMBED_COLOR } from "./presets";
import { NAME_MAX, TITLE_MAX, cutText, fillText, formatLength, oneLine, pictureUrl } from "./text";

// The post in a server when a streamer goes live, and what it turns into while
// the stream runs and after it ends. One look for the real post, the preview in
// the dashboard and the test button. A new-style message: a card can hold the
// picture, the preview and the button together.

/** Who the first post pings: everyone, whoever is online, one role by its id, or nobody. */
export type AlertPing = "everyone" | "here" | (string & {}) | null;

export interface AlertStream {
  streamer: string;
  /** The channel on Twitch. */
  url: string;
  title: string | null;
  game: string | null;
  /** The streamer's profile picture. */
  avatarUrl: string | null;
}

export interface LiveAlertInput extends AlertStream {
  /** The streamer's own text above the card, with {streamer} {title} {game} {url}. */
  text: string;
  /** The picture of the stream at the size to show, without {width} or {height} left in it. */
  previewUrl: string | null;
  /** Goes behind the preview's address. Discord keeps a picture by its address, so a new value shows a new picture. */
  previewVersion: string | number;
  /** Cover of the game, also at its size. Shown while there is no preview. */
  boxArtUrl: string | null;
}

export interface EndedAlertInput extends AlertStream {
  /** Null when it isn't known. */
  lengthSeconds: number | null;
}

/** A channel and what is on, as Twitch and the followed channel's row give them. */
export interface AlertFacts {
  login: string;
  name: string;
  /** The profile picture. */
  avatarUrl: string | null;
  title: string | null;
  /** The category's name. */
  game: string | null;
  /** Twitch's address of the category's cover, as it comes: with {width} and {height} in it. */
  boxArtUrl: string | null;
  startedAt: Date;
}

/** From how long after the start the post shows the stream itself. Before that Twitch has no picture of it, or still the last stream's. */
export const PREVIEW_AFTER_MS = 5 * 60_000;

const sized = (template: string, width: number, height: number): string =>
  template.replace("{width}", String(width)).replace("{height}", String(height));

/** What every form of the post says about a channel. */
export const alertStream = ({ login, name, avatarUrl, title, game }: Omit<AlertFacts, "startedAt" | "boxArtUrl">): AlertStream => ({
  streamer: name,
  url: `https://twitch.tv/${login}`,
  title,
  game,
  avatarUrl,
});

/** What buildLiveAlert() and buildUpdatedAlert() need for a stream that is on at `now`: the game's cover at first, then the stream's own picture. */
export function liveAlertInput(facts: AlertFacts, text: string, now = new Date()): LiveAlertInput {
  const hasPreview = now.getTime() - facts.startedAt.getTime() >= PREVIEW_AFTER_MS;
  return {
    ...alertStream(facts),
    text,
    previewUrl: hasPreview ? `https://static-cdn.jtvnw.net/previews-ttv/live_user_${facts.login}-1280x720.jpg` : null,
    previewVersion: Math.floor(now.getTime() / 1000),
    boxArtUrl: facts.boxArtUrl && sized(facts.boxArtUrl, 285, 380),
  };
}

/** A stream to show in the dashboard's preview and in a test post while the channel is offline. */
export const sampleAlertFacts = (channel: Pick<AlertFacts, "login" | "name" | "avatarUrl">, now = new Date()): AlertFacts => ({
  ...channel,
  title: "Your stream title",
  game: "Just Chatting",
  boxArtUrl: "https://static-cdn.jtvnw.net/ttv-boxart/509658-{width}x{height}.jpg",
  startedAt: now,
});

const textDisplay = (content: string): DiscordTextDisplay => ({ type: 10, content });

function pingOf(ping: AlertPing): { line: string; allowed: DiscordAllowedMentions } | null {
  if (ping === null) return null;
  if (ping === "everyone" || ping === "here") return { line: `@${ping}`, allowed: { parse: ["everyone"] } };
  if (!isSnowflake(ping)) throw new Error("An alert can only ping everyone, here or a role id");
  return { line: `<@&${ping}>`, allowed: { parse: [], roles: [ping] } };
}

function withVersion(url: string, version: string | number): string {
  const versioned = new URL(url);
  versioned.searchParams.set("t", String(version));
  return versioned.toString();
}

/** The card itself: what is on, the streamer's picture beside it, a large picture and the button. */
function card(stream: AlertStream, status: string, buttonLabel: string, image: { url: string; description: string } | null): DiscordContainer {
  const streamer = oneLine(stream.streamer, NAME_MAX);
  const game = oneLine(stream.game ?? "", NAME_MAX);
  const title = oneLine(stream.title ?? "", TITLE_MAX) || streamer;
  const texts = [textDisplay(`### ${title}`), textDisplay([`**${streamer}** ${status}`, game].filter(Boolean).join("\n"))];
  const avatar = pictureUrl(stream.avatarUrl);
  return {
    type: 17,
    accent_color: DEFAULT_EMBED_COLOR,
    components: [
      ...(avatar ? [{ type: 9 as const, components: texts, accessory: { type: 11 as const, media: { url: avatar } } }] : texts),
      ...(image ? [{ type: 12 as const, items: [{ media: { url: image.url }, description: image.description }] }] : []),
      { type: 1, components: [{ type: 2, style: 5, label: buttonLabel, url: stream.url }] },
    ],
  };
}

function liveComponents(input: LiveAlertInput, pingLine: string | null): DiscordMessageComponent[] {
  const preview = pictureUrl(input.previewUrl);
  const boxArt = pictureUrl(input.boxArtUrl);
  const image = preview
    ? { url: withVersion(preview, input.previewVersion), description: cutText(`Preview of ${input.streamer}'s stream`, DISCORD_LIMITS.bannerText) }
    : boxArt && { url: boxArt, description: cutText(`Cover of ${input.game || "the game"}`, DISCORD_LIMITS.bannerText) };

  const around: DiscordMessageComponent[] = [
    ...(pingLine ? [textDisplay(pingLine)] : []),
    card(input, "is live on Twitch", "Watch", image || null),
  ];
  // The card is always whole; the streamer's own text gives way when its variables make it too long.
  const text = cutText(
    fillText(input.text, {
      streamer: oneLine(input.streamer, NAME_MAX),
      title: oneLine(input.title ?? "", TITLE_MAX),
      game: oneLine(input.game ?? "", NAME_MAX),
      url: input.url,
    }),
    DISCORD_LIMITS.componentsTotalCharacters - countText(around),
  );
  return text ? [...around.slice(0, -1), textDisplay(text), ...around.slice(-1)] : around;
}

/** The first post, and the only one that pings. */
export function buildLiveAlert(input: LiveAlertInput, ping: AlertPing): ComponentsPayload {
  const pinged = pingOf(ping);
  const payload = silentPayload(liveComponents(input, pinged?.line ?? null));
  return pinged ? { ...payload, allowed_mentions: pinged.allowed } : payload;
}

/** An edit of the live post, for a new title, game or preview. Without the ping line: that was for the moment it went up. */
export const buildUpdatedAlert = (input: LiveAlertInput): ComponentsPayload => silentPayload(liveComponents(input, null));

/**
 * An edit of the post once the stream is over. The preview goes, since it
 * would show a stream that isn't on, and so does the streamer's text, which
 * asks people to come and watch.
 */
export function buildEndedAlert(input: EndedAlertInput): ComponentsPayload {
  const status = input.lengthSeconds === null ? "was live on Twitch" : `was live for ${formatLength(input.lengthSeconds)}`;
  return silentPayload([card(input, status, "Go to channel", null)]);
}
