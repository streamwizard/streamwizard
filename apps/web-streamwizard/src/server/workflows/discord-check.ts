import "server-only";

import { type DiscordChannel, DiscordChannelType, forumNeedsTag } from "@repo/discord-api";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordServer, listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { channelKind } from "@repo/ui/components/discord/channel-kind";
import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { ValidationIssue } from "@repo/workflows/definition/validate";
import { ActionError } from "@/lib/action-error";
import { POST_CHANNELS } from "@/lib/discord/picker-options";
import { ROLE_REFUSALS } from "@/lib/workflows/discord-choices";
import { checkPing, DiscordSilentError } from "@/server/discord/servers/checked-ids";
import { lookAtServer, type ServerLook } from "./discord-lists";
import { asText, type DiscordPick, type DiscordPingPick, discordPicks, discordPings, pingKey } from "./discord-picks";

/** Steps that need one server and aren't set to one. A workflow that something in Discord starts already has it. */
function withoutServer(definition: WorkflowDefinition): ValidationIssue[] {
  const steps = definition.nodes.flatMap((node) => {
    const step = getStep(node.type);
    return step ? [{ node, step }] : [];
  });
  if (steps.some(({ step }) => step.kind === "trigger" && step.provider === "discord")) return [];
  return steps.flatMap(({ node, step }) => {
    const field = step.kind === "action" ? step.fields.find((candidate) => candidate.input === "discord_server") : undefined;
    if (!field || asText(node.config[field.key]) !== "") return [];
    return [{ code: "invalid_config" as const, nodeId: node.id, field: field.key, message: `"${step.label}": You have more than one Discord server. Pick which one.` }];
  });
}

export interface DiscordCheck {
  issues: ValidationIssue[];
  /** What we couldn't check because Discord didn't answer (`checkedInDiscord`). That says nothing about it. */
  unanswered: string[];
}

type LookedAt = { server: DiscordServer; look: ServerLook };

/** Discord said nothing, so neither do we. */
const UNANSWERED = "unanswered";
const CHANNEL_GONE = "The bot can't find this channel in your servers: it's deleted, or hidden from the bot. Pick another one.";
const FORUM_GONE = "The bot can't find this forum in your servers: it's deleted, or hidden from the bot. Pick another one.";
const VOICE_GONE = "The bot can't find this voice channel in your servers: it's deleted, or hidden from the bot. Pick another one.";
const ROLE_GONE = "The bot can't find this role in your servers. Pick another one.";
const GONE = { channel: CHANNEL_GONE, forum: FORUM_GONE, voice: VOICE_GONE, role: ROLE_GONE };
/** The setting that holds the tags of a forum post. */
const TAGS_FIELD = "tagIds";
const TAG_GONE = "A tag you picked was deleted in Discord. Take it away or pick another one.";
const NO_TAG = "Every post in this forum needs a tag. Pick one.";
const ROLE_ELSEWHERE = "This role isn't in the server of the channel. Pick a role of that server.";
const NOT_YOUR_SERVER = "The bot isn't in this server any more, or it isn't on your account. Pick another one.";

/** What is wrong with a server somebody picked, or null. */
function judgeServer(server: LookedAt | undefined): string | null {
  if (!server) return NOT_YOUR_SERVER;
  if (server.look.status === "stopped") return server.look.text;
  return server.look.status === "ready" ? null : UNANSWERED;
}

/** What is wrong with a channel for messages, or null. */
function judgeChannel({ type }: DiscordChannel): string | null {
  const kind = channelKind(type);
  if (kind && POST_CHANNELS.includes(kind)) return null;
  if (type === DiscordChannelType.GuildForum) return 'This is a forum. Use the step "Make a Discord forum post" for it, or pick a text channel.';
  return "This isn't a text channel. Pick another one.";
}

/** What is wrong with a forum to post in, or null. */
function judgeForum({ type }: DiscordChannel): string | null {
  if (type === DiscordChannelType.GuildForum) return null;
  if (type === DiscordChannelType.GuildMedia) return "This is a media channel, where every post needs a picture or video file. Pick a forum.";
  return 'This isn\'t a forum. Pick one, or use the step "Send a Discord message" for this channel.';
}

/** What is wrong with a voice channel to listen to, or null. */
const judgeVoice = ({ type }: DiscordChannel): string | null => (channelKind(type) === "voice" ? null : "This isn't a voice channel. Pick another one.");

const JUDGES = { channel: judgeChannel, forum: judgeForum, voice: judgeVoice };

/** The same for what is in a server: it has to be in one of these. */
function judgeInside({ kind, id, assignable }: DiscordPick & { kind: keyof typeof GONE }, servers: readonly LookedAt[]): string | null {
  for (const { look } of servers) {
    if (look.status !== "ready") continue;
    const { channels, roles, whyNotGive } = look.lists;
    if (kind === "role") {
      if (!roles.some((role) => role.id === id)) continue;
      const refusal = assignable ? whyNotGive(id) : null;
      return refusal && `The bot can't give or take this role. ${ROLE_REFUSALS[refusal]}`;
    }
    const channel = channels.find((candidate) => candidate.id === id);
    if (channel) return JUDGES[kind](channel);
  }
  const looks = servers.map(({ look }) => look);
  if (looks.some((look) => look.status === "not_answering")) return UNANSWERED;
  const stopped = looks.find((look) => look.status === "stopped");
  return stopped?.text ?? GONE[kind];
}

/** What is wrong with the tags of a post in this forum, or null. */
function judgeTags(forumId: string, tagIds: readonly string[], servers: readonly LookedAt[]): string | null {
  const forum = servers.flatMap(({ look }) => (look.status === "ready" ? look.lists.channels : [])).find(({ id }) => id === forumId);
  if (!forum) return null;
  if (tagIds.length === 0) return forumNeedsTag(forum) ? NO_TAG : null;
  return tagIds.every((id) => forum.available_tags?.some((tag) => tag.id === id)) ? null : TAG_GONE;
}

const issue = ({ nodeId, step }: { nodeId: string; step: string }, field: string, text: string): ValidationIssue => ({
  code: "invalid_config",
  nodeId,
  field,
  message: `"${step}": ${text}`,
});

function judgeAll(picks: readonly DiscordPick[], servers: readonly LookedAt[]): DiscordCheck {
  const check: DiscordCheck = { issues: [], unanswered: [] };
  for (const pick of picks) {
    const { kind } = pick;
    // Tags are looked up in their forum.
    if (kind === "tag") continue;
    const answer = kind === "server" ? judgeServer(servers.find(({ server }) => server.guild_id === pick.id)) : judgeInside({ ...pick, kind }, servers);
    const tagIds = kind === "forum" ? picks.filter((other) => other.kind === "tag" && other.nodeId === pick.nodeId).map(({ id }) => id) : [];
    if (answer === UNANSWERED) check.unanswered.push(pick.id, ...tagIds);
    else if (answer) check.issues.push(issue(pick, pick.field, answer));
    else if (kind === "forum") {
      const wrong = judgeTags(pick.id, tagIds, servers);
      if (wrong) check.issues.push(issue(pick, TAGS_FIELD, wrong));
    }
  }
  return check;
}

/** Why a ping wouldn't work where the message goes, or null. A channel that isn't there is told about at the channel. */
async function judgePing({ ping, channelId }: DiscordPingPick, servers: readonly LookedAt[]): Promise<string | null> {
  for (const { server, look } of servers) {
    if (look.status !== "ready" || !look.lists.channels.some(({ id }) => id === channelId)) continue;
    if (ping !== "everyone" && ping !== "here" && !look.lists.roles.some(({ id }) => id === ping)) return ROLE_ELSEWHERE;
    try {
      await checkPing(server, channelId, ping);
      return null;
    } catch (error) {
      if (error instanceof DiscordSilentError) return UNANSWERED;
      if (error instanceof ActionError) return error.message;
      throw error;
    }
  }
  return servers.some(({ look }) => look.status === "not_answering") ? UNANSWERED : null;
}

/** The pings of a workflow. `known`: what is wrong already, so a role that is gone isn't told about twice. */
async function checkPings(definition: WorkflowDefinition, servers: readonly LookedAt[], known: readonly ValidationIssue[]): Promise<DiscordCheck> {
  const pings = discordPings(definition).filter(({ nodeId, field }) => !known.some((other) => other.nodeId === nodeId && other.field === field));
  // The same ping in the same channel is asked once.
  const different = new Map(pings.map((pick) => [pingKey(pick), pick]));
  const answers = new Map(await Promise.all([...different].map(async ([key, pick]) => [key, await judgePing(pick, servers)] as const)));
  const check: DiscordCheck = { issues: [], unanswered: [] };
  for (const pick of pings) {
    const answer = answers.get(pingKey(pick));
    if (answer === UNANSWERED) check.unanswered.push(pingKey(pick));
    else if (answer) check.issues.push(issue(pick, pick.field, answer));
  }
  return check;
}

/**
 * Whether every server, channel, forum, voice channel, tag and role in a workflow is the
 * streamer's own and still there, whether the bot may give the roles it has to
 * give, and whether the pings work. An id of somebody else's server gets the
 * same answer as one that doesn't exist. A workflow without any costs nothing.
 */
export async function checkDiscordPicks(userId: string, definition: WorkflowDefinition): Promise<DiscordCheck> {
  const picks = discordPicks(definition);
  const serverless = withoutServer(definition);
  if (picks.length === 0 && serverless.length === 0) return { issues: [], unanswered: [] };

  const servers = (await listActiveServers(supabaseAdmin, { userId })).map(({ server }) => server);
  const unset = servers.length > 1 ? serverless : [];
  if (picks.length === 0) return { issues: unset, unanswered: [] };

  const lookAtAll = (again: boolean) =>
    Promise.all(servers.map(async (server): Promise<LookedAt> => ({ server, look: await lookAtServer(userId, server.guild_id, { again }) })));
  let looks = await lookAtAll(false);
  let check = judgeAll(picks, looks);
  // The streamer may have put it right in Discord a moment ago.
  if (check.issues.length > 0) {
    looks = await lookAtAll(true);
    check = judgeAll(picks, looks);
  }
  const pings = await checkPings(definition, looks, check.issues);
  return { issues: [...check.issues, ...pings.issues, ...unset], unanswered: [...check.unanswered, ...pings.unanswered] };
}
