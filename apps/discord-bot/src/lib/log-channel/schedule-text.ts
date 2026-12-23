import type { PlatformEventPayloads } from "@repo/types/platform-events";
import { discordDateTime } from "./embed-kit";

// What happened to a schedule, in a sentence. `post` is what it is about: "guide **Set up alerts**".
// An update is planned for a post that is live, so when it is cancelled or fails, the post stays that way.

type Payload<T extends keyof PlatformEventPayloads> = Partial<PlatformEventPayloads[T]>;

export function scheduledText(post: string, { update, publish_at }: Payload<"content.scheduled">): string {
  return `${update ? "An update to the" : "The"} ${post} goes live ${discordDateTime(publish_at, "later")}.`;
}

export function unscheduledText(post: string, { update }: Payload<"content.unscheduled">): string {
  return update
    ? `The planned update to the ${post} is cancelled. The post stays live as it is.`
    : `The ${post} is no longer scheduled. It's a draft again.`;
}

export function scheduleFailedText(post: string, { update, publish_at }: Payload<"content.schedule_failed">): string {
  const missed = `${post} didn't go live at ${discordDateTime(publish_at, "its time")}`;
  return update
    ? `The planned update to the ${missed}. The post stays live as it was.`
    : `The ${missed}. It's a draft again.`;
}
