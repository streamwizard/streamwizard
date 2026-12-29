import type { Cooldown } from "../audience/schema";
import { getStep } from "../catalog/registry";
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

/** What a list of templates shows. `build` is a function, which a server component can't pass to a client one: the page breaks. */
export type TemplateCard = Pick<WorkflowTemplate, "slug" | "name" | "description" | "icon" | "needsDiscordChannel"> & { build?: never };

export const templateCards = (templates: readonly WorkflowTemplate[]): TemplateCard[] =>
  templates.map(({ slug, name, description, icon, needsDiscordChannel }) => ({ slug, name, description, icon, needsDiscordChannel }));

/** The setting of a step that plays in the Workflow player. */
export function player(options: TemplateOptions): Record<string, string> {
  return options.overlayItemId ? { overlayItemId: options.overlayItemId } : {};
}

/** What the streamer picked for a template in Discord. What they didn't pick stays open. */
export type TemplateDiscord = { serverId?: string; channelId?: string };

/** The template with the streamer's own server and channel in it: the server where it starts, the channel wherever a step still has none. */
export function withDiscord(definition: WorkflowDefinition, { serverId, channelId }: TemplateDiscord): WorkflowDefinition {
  const nodes = definition.nodes.map((node) => {
    const step = getStep(node.type);
    const config = { ...node.config };
    for (const { key, input } of step?.fields ?? []) {
      if (serverId && step?.kind === "trigger" && input === "discord_server") config[key] = serverId;
      if (channelId && input === "discord_channel" && !config[key]) config[key] = channelId;
    }
    return { ...node, config };
  });
  return { ...definition, nodes };
}
