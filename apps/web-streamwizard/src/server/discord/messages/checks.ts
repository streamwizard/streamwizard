import "server-only";

import { type BuiltMessage, type MessageElement, parseBuiltMessage, type PickableRole, pickableRoles } from "@repo/discord-message";
import type { DiscordBuiltMessage } from "@repo/supabase/queries/discord/built-messages";
import type { DiscordServer } from "@repo/supabase/queries/discord/servers/servers";
import { sameButton } from "@repo/workflows/catalog/discord-fields";
import { ActionError } from "@/lib/action-error";
import type { AuthContext } from "@/lib/auth";
import { messageIssues, pickableRoleProblem, ROLE_FROM_TWITCH, workflowButtonNames } from "@/lib/discord/messages/design";
import type { MessageField, Refusal } from "@/lib/discord/messages/refusal";
import { streamerMessageSchema } from "@/schemas/discord/messages";
import { checkPostChannel, checkRoleToGive } from "@/server/discord/servers/checked-ids";
import type { ActiveServer } from "@/server/discord/servers/page";
import { hasOnlyOwnPictures, NOT_THEIR_PICTURE } from "./pictures";
import { listTwitchRoleIds } from "./twitch-roles";
import { listWorkflowButtonNames } from "./workflow-buttons";

/** What a check says no to, for the field it is about. Anything else that goes wrong stays an error. */
async function refusedIn(field: MessageField, check: () => Promise<unknown>): Promise<Refusal | null> {
  try {
    await check();
    return null;
  } catch (error) {
    if (error instanceof ActionError) return { field, text: error.message };
    throw error;
  }
}

/** Throws the sentence to show when the bot can't post this message in this channel. */
export function checkPlaceFor(server: DiscordServer, channelId: string, message: BuiltMessage) {
  const has = (kind: MessageElement["type"]) => message.elements.some(({ type }) => type === kind);
  return checkPostChannel(server, channelId, [...(has("embed") ? ["EmbedLinks" as const] : []), ...(has("banner") ? ["AttachFiles" as const] : [])]);
}

/** Whether the bot can post this message in this channel. */
export const refuseChannel = (server: DiscordServer, channelId: string, message: BuiltMessage): Promise<Refusal | null> =>
  refusedIn("channel", () => checkPlaceFor(server, channelId, message));

const NOT_OUR_PICTURE: Refusal = { field: "message", text: NOT_THEIR_PICTURE };

/** The role rule, for each role once, and never a role that says something about somebody on Twitch. */
async function refuseRoles({ server, settings }: ActiveServer, roles: PickableRole[]): Promise<Refusal | null> {
  if (roles.length === 0) return null;
  const fromTwitch = await listTwitchRoleIds(settings);
  for (const [roleId, role] of new Map(roles.map((role) => [role.roleId, role]))) {
    const refused = await refusedIn("message", async () => {
      if (fromTwitch.includes(roleId)) throw new ActionError(ROLE_FROM_TWITCH);
      await checkRoleToGive(server, roleId);
    });
    if (refused) return { ...refused, text: pickableRoleProblem(role, refused.text) };
  }
  return null;
}

interface SaveCheck {
  active: ActiveServer;
  auth: AuthContext;
  message: BuiltMessage;
  saved: Pick<DiscordBuiltMessage, "draft">;
}

/**
 * Whether a message may be kept. It may be half finished, but it only holds
 * variables the bot fills in, and buttons and roles it may act on. A role that was
 * already there isn't asked about again: a role that was deleted since doesn't
 * keep the text from being saved.
 */
export async function refuseDraft({ active, auth, message, saved }: SaveCheck): Promise<Refusal | null> {
  const unknown = messageIssues(message).find((issue) => issue.code === "unknown_variable");
  if (unknown) return { field: "message", text: unknown.message };
  if (!hasOnlyOwnPictures(message, active.server)) return NOT_OUR_PICTURE;

  const before = parseBuiltMessage(saved.draft);
  const knownRoles = new Set(pickableRoles(before).map(({ roleId }) => roleId));
  const refused = await refuseRoles(active, pickableRoles(message).filter(({ roleId }) => !knownRoles.has(roleId)));
  if (refused) return refused;

  const knownNames = workflowButtonNames(before);
  const newNames = workflowButtonNames(message).filter((name) => !knownNames.includes(name));
  if (newNames.length === 0) return null;
  const listening = await listWorkflowButtonNames(auth, active.server.guild_id);
  const silent = newNames.find((name) => !listening.some((other) => sameButton(other, name)));
  return silent ? { field: "message", text: `None of your workflows starts with the button "${silent}". Pick another one.` } : null;
}

/** Whether the message as it is saved can go out: complete, only what works in a streamer's server, and roles the bot may give. */
export async function refusePosting(active: ActiveServer, { draft }: DiscordBuiltMessage): Promise<Refusal | null> {
  const parsed = streamerMessageSchema.safeParse(draft);
  if (!parsed.success) return { field: "message", text: "This message can't be posted as it is. Change it and save it again." };
  const [issue] = messageIssues(parsed.data);
  if (issue) return { field: "message", text: issue.message };
  if (!hasOnlyOwnPictures(parsed.data, active.server)) return NOT_OUR_PICTURE;
  return refuseRoles(active, pickableRoles(parsed.data));
}
