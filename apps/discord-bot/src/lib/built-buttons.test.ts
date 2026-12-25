import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ButtonInteraction } from "discord.js";
import { BUTTON_ACTIONS, buttonCustomId, roleButtonCustomId, workflowButtonCustomId } from "@repo/discord-message";

const createTicket = mock(async () => {});
const reported: unknown[] = [];
let linked: { data: { discord_username: string } | null; error: Error | null } = { data: null, error: null };

mock.module("@repo/supabase", () => ({ supabase: {} }));
mock.module("@repo/sentry", () => ({ reportError: (error: unknown) => reported.push(error) }));
mock.module("@repo/supabase/queries/discord/discord", () => ({ getDiscordIntegrationByDiscordUserId: async () => linked }));
mock.module("./account", () => ({ buildLinkRow: () => "link row" }));
mock.module("@/lib/tickets/open/open", () => ({ handleCreateButton: createTicket }));
mock.module("./ephemeral", () => ({ expireReply: () => {} }));

const { handleBuiltButton, isBuiltButton } = await import("./built-buttons");

const ROLE_BUTTON = roleButtonCustomId("abc", "123456789012345678");
const WORKFLOW_BUTTON = workflowButtonCustomId("abc", "hydrate");

/** Presses a button and gives back everything the member was told. */
async function press(customId: string) {
  const replies: { content?: string }[] = [];
  const interaction = { customId, user: { id: "1" }, guildId: "2", replied: false, deferred: false, reply: async (payload: { content?: string }) => replies.push(payload) };
  await handleBuiltButton(interaction as unknown as ButtonInteraction);
  return replies;
}

beforeEach(() => {
  createTicket.mockClear();
  reported.length = 0;
  linked = { data: null, error: null };
});

describe("isBuiltButton", () => {
  test("takes every action button", () => {
    for (const { key } of BUTTON_ACTIONS) expect(isBuiltButton(buttonCustomId(key, "abc"))).toBe(true);
  });

  test("leaves role and workflow buttons, and other features', to their own handler", () => {
    for (const customId of [ROLE_BUTTON, WORKFLOW_BUTTON, "ticket:create", "built"]) expect(isBuiltButton(customId)).toBe(false);
  });
});

describe("handleBuiltButton", () => {
  test("runs the action the button names", async () => {
    await press(buttonCustomId("create_ticket", "abc"));
    expect(createTicket).toHaveBeenCalledTimes(1);

    linked = { data: { discord_username: "wumpus" }, error: null };
    const [reply] = await press(buttonCustomId("link_account", "abc"));
    expect(reply?.content).toContain("already linked as **wumpus**");
  });

  test("answers a button it doesn't know instead of failing on it", async () => {
    for (const customId of [buttonCustomId("launch_rocket", "abc"), ROLE_BUTTON, WORKFLOW_BUTTON]) {
      expect(await press(customId)).toMatchObject([{ content: "This button doesn't do anything anymore." }]);
    }
    expect(createTicket).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  test("a failure is reported, and the member hears about it", async () => {
    linked = { data: null, error: new Error("database is away") };
    expect(await press(buttonCustomId("link_account", "abc"))).toMatchObject([{ content: "Something went wrong. Try again in a moment." }]);
    expect(reported).toHaveLength(1);
  });
});
