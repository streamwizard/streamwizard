import { beforeEach, setSystemTime } from "bun:test";
import {
  BOT_ID,
  gateway,
  idsIn,
  inServer,
  memberPayload,
  messagePayload,
  resetBot,
  sent,
  settle,
} from "@/test/fake-bot";
import { rowsOf } from "@/test/fake-database";
import { resetMessages } from "@/test/fake-messages";
import type { BuiltMessage } from "@repo/discord-message";
import { ChannelType, ComponentType, InteractionType } from "discord.js";
import { forgetServerButtons } from "./designs";
import { resetPresses } from "./press-limits";
import { forgetTakenRoles } from "@/modules/roles/open-role";
import { forgetKnownProblems } from "@/modules/welcome/problems";

// Only for tests: people who pick roles in a server, on top of fake-bot.ts.

export const saveDesign = (guildId: string, published: BuiltMessage | null, draft: BuiltMessage | null = published) =>
  rowsOf("discord_built_messages").push({
    id: `design-${rowsOf("discord_built_messages").length}`,
    guild_id: guildId,
    draft,
    published,
    channel_id: idsIn(guildId).general,
    message_ids: [],
  });

/** The last answer to somebody, and every one of them. */
export const answers = () =>
  sent
    .filter(
      ({ method, path }) => (method === "PATCH" && path.startsWith("/webhooks/")) || path.startsWith("/interactions/"),
    )
    .flatMap(({ body }) => {
      const { content, data } = body as { content?: string; data?: { content?: string } };
      return content ?? data?.content ?? [];
    });
export const roleChanges = () => sent.filter(({ path }) => path.includes("/roles/")).map(({ method }) => method);
export const problems = () =>
  rowsOf("discord_server_problems").map((row) => `${row.feature}:${row.code}:${row.subject_id}`);

let nextPress = 0;

/** Somebody presses a button or picks from a dropdown, with the roles they have in Discord at that moment. */
export function press(
  userId: string,
  guildId: string,
  data: { custom_id: string; component_type?: ComponentType; values?: string[] },
  components: object[] = [],
): void {
  const { author, ...message } = messagePayload(guildId);
  delete message.member;
  gateway("INTERACTION_CREATE", {
    id: `6400000000000${10000 + nextPress}`,
    application_id: BOT_ID,
    type: InteractionType.MessageComponent,
    data: { component_type: ComponentType.Button, ...data },
    token: `token-${nextPress++}`,
    version: 1,
    locale: "en-US",
    guild_locale: "en-US",
    app_permissions: "0",
    entitlements: [],
    authorizing_integration_owners: {},
    attachment_size_limit: 1,
    guild_id: guildId,
    channel_id: message.channel_id,
    channel: { id: message.channel_id, type: ChannelType.GuildText },
    member: { ...memberPayload(guildId, userId), permissions: "0" },
    message: { ...message, components, author: { ...(author as object), id: BOT_ID, bot: true } },
  });
}

/** Every test starts in servers where nothing happened yet. */
export const resetServers = (...guildIds: string[]): void =>
  beforeEach(async () => {
    await settle();
    setSystemTime();
    resetBot();
    resetMessages();
    resetPresses();
    for (const id of guildIds) {
      forgetServerButtons(id);
      forgetTakenRoles(id);
      forgetKnownProblems(id);
      inServer(id);
    }
    await settle();
    sent.length = 0;
  });
