import type { DiscordCollapsible } from "@repo/discord-api";
import { clipText, clipUrl } from "./clips";
import { countText, silentPayload, type ComponentsPayload } from "./components";
import { DISCORD_LIMITS } from "./limits";
import { DEFAULT_EMBED_COLOR } from "./presets";
import { NAME_MAX, TITLE_MAX, cutText, fillText, formatLength, oneLine } from "./text";

// What a server gets some time after a stream ended: how it went and the best
// clips. A number we don't have is left out, since a 0 would read as a fact.

export interface RecapClip {
  id: string;
  title: string;
  creator: string | null;
  views: number | null;
}

export interface RecapInput {
  streamer: string;
  url: string;
  title: string | null;
  game: string | null;
  /** The streamer's own text above the recap, with {streamer} {title} {game} {url}. */
  text: string;
  /** All parts of the stream together. Null, here and below, is unknown. */
  lengthSeconds: number | null;
  peakViewers: number | null;
  newFollowers: number | null;
  newSubs: number | null;
  /** Best first. */
  clips: readonly RecapClip[];
}

export const RECAP_CLIPS_MAX = 5;

const amount = (value: number): string => value.toLocaleString("en-US");

const fact = (label: string, value: string | null): string[] => (value === null ? [] : [`**${label}:** ${value}`]);

function topClips(clips: readonly RecapClip[]): DiscordCollapsible | null {
  const lines = clips.slice(0, RECAP_CLIPS_MAX).map((clip, i) => {
    const creator = clipText(clip.creator ?? "", NAME_MAX);
    const details = [creator && `by ${creator}`, clip.views !== null && `${amount(clip.views)} ${clip.views === 1 ? "view" : "views"}`];
    const name = clipText(clip.title, NAME_MAX) || "Clip";
    return `${i + 1}. [${name}](${clipUrl(clip.id)})${details.filter(Boolean).map((detail) => `, ${detail}`).join("")}`;
  });
  if (lines.length === 0) return null;
  return { type: 24, items: [{ label: "Top clips", components: [{ type: 10, content: lines.join("\n") }] }] };
}

/** Null when nothing is known about the stream: there is nothing to tell then. */
export function buildRecap(input: RecapInput): ComponentsPayload | null {
  const facts = [
    ...fact("Length", input.lengthSeconds === null ? null : formatLength(input.lengthSeconds)),
    ...fact("Peak viewers", input.peakViewers === null ? null : amount(input.peakViewers)),
    ...fact("New followers", input.newFollowers === null ? null : amount(input.newFollowers)),
    ...fact("New subs", input.newSubs === null ? null : amount(input.newSubs)),
  ];
  const clips = topClips(input.clips);
  if (facts.length === 0 && !clips) return null;

  const streamer = oneLine(input.streamer, NAME_MAX);
  const title = oneLine(input.title ?? "", TITLE_MAX);
  const game = oneLine(input.game ?? "", NAME_MAX);
  const heading = [`### Recap of ${streamer}'s stream`, title, game].filter(Boolean).join("\n");
  const card = {
    type: 17 as const,
    accent_color: DEFAULT_EMBED_COLOR,
    components: [
      { type: 10 as const, content: heading },
      ...(facts.length > 0 ? [{ type: 10 as const, content: facts.join("\n") }] : []),
      ...(clips ? [clips] : []),
      { type: 1 as const, components: [{ type: 2 as const, style: 5 as const, label: "Go to channel", url: input.url }] },
    ],
  };
  const text = cutText(
    fillText(input.text, { streamer, title, game, url: input.url }),
    DISCORD_LIMITS.componentsTotalCharacters - countText([card]),
  );
  return silentPayload([...(text ? [{ type: 10 as const, content: text }] : []), card]);
}
