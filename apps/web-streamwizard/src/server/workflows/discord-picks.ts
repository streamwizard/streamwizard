import { isSnowflake } from "@repo/schemas/ids";
import { readPing } from "@repo/workflows/catalog/discord-fields";
import { getStep } from "@repo/workflows/catalog/registry";
import { type FieldDef, type FieldInput, isFieldShown } from "@repo/workflows/catalog/types";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";

/** A server, channel, forum, voice channel, tag or role somebody picked in a step. */
export interface DiscordPick {
  nodeId: string;
  field: string;
  input: FieldInput;
  /** The step's name, for in front of the sentence. */
  step: string;
  kind: "server" | "channel" | "forum" | "voice" | "tag" | "role";
  id: string;
  /** The bot gives or takes this role, so it has to be one it may. */
  assignable: boolean;
}

/** A ping of a role or of everybody, in a channel that is picked too. */
export interface DiscordPingPick {
  nodeId: string;
  field: string;
  step: string;
  /** "everyone", "here" or a role's id. */
  ping: string;
  channelId: string;
}

export const asText = (value: unknown): string => (typeof value === "string" ? value : "");

const KINDS: Partial<Record<FieldInput, DiscordPick["kind"]>> = {
  discord_server: "server",
  discord_channel: "channel",
  discord_forum: "forum",
  discord_voice: "voice",
  discord_tags: "tag",
  discord_role: "role",
};

/** The ids a setting points at. A value of the workflow ("the channel of the command") isn't one: the engine checks that when it runs. */
function idsIn(field: FieldDef, value: unknown): string[] {
  if (field.input === "discord_ping") {
    const ping = readPing(asText(value));
    return ping?.kind === "role" ? [ping.roleId] : [];
  }
  return (Array.isArray(value) ? value : [value]).map(asText).filter(isSnowflake);
}

/** The settings that count now, each with its step. */
function shownFields(definition: WorkflowDefinition) {
  return definition.nodes.flatMap((node) => {
    const step = getStep(node.type);
    if (!step) return [];
    const channel = step.fields.find(({ input }) => input === "discord_channel" || input === "discord_forum");
    const picked = channel && isFieldShown(channel, node.config, step) ? asText(node.config[channel.key]) : "";
    const channelId = isSnowflake(picked) ? picked : "";
    return step.fields.filter((field) => isFieldShown(field, node.config, step)).map((field) => ({ nodeId: node.id, step: step.label, field, value: node.config[field.key], channelId }));
  });
}

/** Every server, channel, forum, voice channel, tag and role this workflow is set to. */
export function discordPicks(definition: WorkflowDefinition): DiscordPick[] {
  return shownFields(definition).flatMap(({ nodeId, step, field, value }) => {
    const kind = field.input === "discord_ping" ? "role" : KINDS[field.input];
    if (!kind) return [];
    return idsIn(field, value).map((id) => ({ nodeId, step, field: field.key, input: field.input, kind, id, assignable: field.assignable === true }));
  });
}

/** Every ping that can be checked before the workflow runs. A ping of one member always works. */
export function discordPings(definition: WorkflowDefinition): DiscordPingPick[] {
  return shownFields(definition).flatMap(({ nodeId, step, field, value, channelId }) => {
    const ping = field.input === "discord_ping" && channelId ? readPing(asText(value)) : null;
    if (!ping || ping.kind === "nobody" || ping.kind === "member") return [];
    return [{ nodeId, step, field: field.key, ping: ping.kind === "role" ? ping.roleId : ping.kind, channelId }];
  });
}

/** One name for a ping in a channel. */
export const pingKey = ({ ping, channelId }: DiscordPingPick): string => `${ping} in ${channelId}`;

/** What a check of this workflow asks Discord about, by the names it uses in `unanswered`. */
export function checkedInDiscord(definition: WorkflowDefinition): Set<string> {
  return new Set([...discordPicks(definition).map(({ id }) => id), ...discordPings(definition).map(pingKey)]);
}
