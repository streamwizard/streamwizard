/** A channel the bot can count in, in the order of Discord's sidebar. */
export interface CountableChannel {
  id: string;
  name: string;
  /** The category it is in. */
  group: string;
  /** Not every member can see it, so it only counts when the streamer wants that. */
  isPrivate: boolean;
}

export type CountableChannels =
  | { status: "ready"; channels: CountableChannel[] }
  /** Nobody knows what is there now, so nothing may be called deleted. `text` says why. */
  | { status: "unread"; text: string };

/** What a channel is called. One that is gone keeps its numbers. */
export function channelName(answer: CountableChannels, id: string): string {
  if (answer.status === "unread") return "A channel";
  return answer.channels.find((channel) => channel.id === id)?.name ?? "A hidden or deleted channel";
}

/** Whether the bot counts in a channel: what the streamer chose, else what every member can see. The bot decides the same way. */
export const isCounted = ({ id, isPrivate }: CountableChannel, choices: Readonly<Record<string, boolean>>): boolean => choices[id] ?? !isPrivate;
