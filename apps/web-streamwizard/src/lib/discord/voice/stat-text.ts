import type { StatChannelKind } from "@repo/supabase/queries/discord/servers/stat-channels";

// The name of a statistics channel: a number with the streamer's own text
// around it. The database keeps one text with {value} where the number goes.

const VALUE = "{value}";
/** What the database keeps, without the number's own place in it. */
export const STAT_TEXT_MAX = 90 - VALUE.length;

export interface StatText {
  before: string;
  after: string;
}

interface StatKind {
  kind: StatChannelKind;
  label: string;
  /** For the preview. */
  sample: string;
  start: StatText;
}

export const STAT_KINDS: readonly StatKind[] = [
  { kind: "members", label: "Members of your server", sample: "1,204", start: { before: "Members: ", after: "" } },
  { kind: "followers", label: "Twitch followers", sample: "8,350", start: { before: "Followers: ", after: "" } },
  { kind: "live", label: "Live or offline", sample: "Live", start: { before: "Stream: ", after: "" } },
];

export const statKind = (kind: string): StatKind | undefined => STAT_KINDS.find((known) => known.kind === kind);

export const toTemplate = ({ before, after }: StatText): string => `${before}${VALUE}${after}`;

export function fromTemplate(template: string): StatText {
  const [before = "", ...after] = template.split(VALUE);
  return { before, after: after.join(VALUE) };
}

/** What the channel is called with this text, the way Discord shows it. */
export const statName = ({ before, after }: StatText, value: string): string => `${before}${value}${after}`.trim();
