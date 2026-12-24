import type { VoiceNamePlaceholder } from "@repo/supabase/queries/discord/voice";

const EXAMPLE: Record<VoiceNamePlaceholder, string> = { username: "wumpus", displayname: "Wumpus" };

/** What the channel of a member named Wumpus is called. The bot fills in the same names (its lib/voice/template.ts). */
export const exampleChannelName = (template: string): string =>
  template.replace(/\{([^{}]*)\}/g, (typed, name: string) => {
    const key = name.trim().toLowerCase();
    return key === "username" || key === "displayname" ? EXAMPLE[key] : typed;
  });
