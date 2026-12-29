import type { Cooldown } from "../audience/schema";
import type { WorkflowDefinition } from "../definition/schema";

export type TemplateOptions = { overlayItemId: string | null };

export type TemplateValue = { scope: "channel" | "viewer"; name: string; kind: "number" | "text" | "boolean" };

/** The command that starts it, made on the Commands page. Without `onDiscord` it is for Twitch chat only, until the streamer switches Discord on there. */
export type TemplateCommand = { name: string; who: "everyone" | "moderator"; cooldown: Cooldown; onDiscord?: boolean };

export type WorkflowTemplate = {
  slug: string;
  name: string;
  description: string;
  /** lucide-react icon name. */
  icon: string;
  /** True when a step plays in a Workflow player. */
  needsOverlayPlayer: boolean;
  /** True when the streamer still has to pick a file of their own, so it starts with one step to finish. */
  needsMedia?: boolean;
  /** True when a step posts in Discord. No template knows somebody's channel, so each of those steps starts with a channel to pick. */
  needsDiscordChannel?: boolean;
  /** The saved values its steps use, made with it (one that's already there is kept). `name` must give the key the steps have. */
  values?: readonly TemplateValue[];
  /** Made with it when its trigger is "Someone uses my command". */
  command?: TemplateCommand;
  build(options: TemplateOptions): WorkflowDefinition;
};

/** The setting of a step that plays in the Workflow player. */
export function player(options: TemplateOptions): Record<string, string> {
  return options.overlayItemId ? { overlayItemId: options.overlayItemId } : {};
}
