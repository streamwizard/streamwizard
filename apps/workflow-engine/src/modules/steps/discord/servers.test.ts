import { describe, expect, test } from "bun:test";
import { ctx } from "../twitch/test-kit";
import type { DiscordServices } from "./services";
import { ownChannel, ownRole, ownServer } from "./servers";
import { CHAT, CHAT_TOO, discordServices, fakeDiscord, HIDDEN, HIGH, MINE, MINE_TOO, MOD, OWNER, STAFF, THEIR_CHAT, THEIR_ROLE, THEIRS, VIP, VIP_TOO } from "./test-kit";

const discord = fakeDiscord();

function rows(servers: string[] = [MINE]): DiscordServices {
  const { services } = discordServices({ servers: { [ctx.userId]: servers, "another-streamer": [THEIRS] } });
  if (!services.discord) throw new Error("no Discord in the test kit");
  return services.discord;
}

describe("which server a step is for", () => {
  test("the picked one, the event's, or the only one", async () => {
    expect((await ownServer(rows([MINE, MINE_TOO]), ctx.userId, { picked: MINE_TOO, eventServerId: MINE })).id).toBe(MINE_TOO);
    expect((await ownServer(rows([MINE, MINE_TOO]), ctx.userId, { picked: "", eventServerId: MINE_TOO })).id).toBe(MINE_TOO);
    expect((await ownServer(rows(), ctx.userId, { picked: "", eventServerId: null })).id).toBe(MINE);
  });

  test("with two servers and nothing to go by, the streamer has to pick", async () => {
    await expect(ownServer(rows([MINE, MINE_TOO]), ctx.userId, { picked: "", eventServerId: null })).rejects.toMatchObject({ retryable: false, userMessage: "You have more than one Discord server. Pick one in this step." });
  });

  test("another streamer's server is refused, in the settings and in the event", async () => {
    await expect(ownServer(rows(), ctx.userId, { picked: THEIRS, eventServerId: null })).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't one of your Discord servers") });
    expect((await ownServer(rows(), ctx.userId, { picked: "", eventServerId: THEIRS })).id).toBe(MINE);
  });

  test("without an active server there is nothing to do", async () => {
    await expect(ownServer(rows([]), ctx.userId, { picked: MINE, eventServerId: MINE })).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't active in a Discord server of yours") });
  });
});

describe("a channel", () => {
  test("is taken when Discord says it's in one of the streamer's servers", async () => {
    expect((await ownChannel(rows([MINE, MINE_TOO]), ctx.userId, CHAT)).server.id).toBe(MINE);
    expect((await ownChannel(rows([MINE, MINE_TOO]), ctx.userId, CHAT_TOO)).server.id).toBe(MINE_TOO);
  });

  test("of another streamer is refused, although the bot can post there", async () => {
    await expect(ownChannel(rows(), ctx.userId, THEIR_CHAT)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't in one of your Discord servers") });
  });

  test("that moved out of reach says why", async () => {
    await expect(ownChannel(rows(), ctx.userId, "300000000000000099")).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("doesn't exist any more") });
    await expect(ownChannel(rows(), ctx.userId, HIDDEN)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("can't see that Discord channel") });
    await expect(ownChannel(rows(), ctx.userId, "general")).rejects.toMatchObject({ retryable: false });
  });

  test("in a server that was just switched off isn't theirs to use", async () => {
    await expect(ownChannel(rows([MINE_TOO]), ctx.userId, CHAT)).rejects.toMatchObject({ retryable: false });
  });
});

describe("a role", () => {
  test("is found in whichever of the streamer's servers has it", async () => {
    const { server, role } = await ownRole(rows([MINE, MINE_TOO]), ctx.userId, VIP_TOO);
    expect([server.id, role.name]).toEqual([MINE_TOO, "VIP too"]);
  });

  test("of another streamer's server is refused", async () => {
    for (const servers of [[MINE], [MINE, MINE_TOO]]) {
      await expect(ownRole(rows(servers), ctx.userId, THEIR_ROLE)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't in your Discord server") });
    }
  });

  test.each([
    [STAFF, "opens tickets"],
    [MOD, "can moderate"],
    [HIGH, "above the StreamWizard bot's own role"],
    [MINE, "@everyone"],
  ])("%s may not be handed out", async (roleId, reason) => {
    await expect(ownRole(rows(), ctx.userId, roleId)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining(reason) });
  });

  test("goes no further than the account that added the bot", async () => {
    const server = discord.state.guilds[MINE];
    if (!server) throw new Error("no server");
    server.owner_id = "200000000000000099";
    await expect(ownRole(rows(), ctx.userId, VIP)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("may not manage roles") });
    delete server.members[OWNER];
    await expect(ownRole(rows(), ctx.userId, VIP)).rejects.toMatchObject({ retryable: false, userMessage: expect.stringContaining("isn't in that server any more") });
  });

  test("is no 'no' when one of the servers can't be asked", async () => {
    delete discord.state.guilds[MINE_TOO];
    // The other one has it, so the missing answer doesn't matter.
    expect((await ownRole(rows([MINE, MINE_TOO]), ctx.userId, VIP)).server.id).toBe(MINE);
    await expect(ownRole(rows([MINE, MINE_TOO]), ctx.userId, VIP_TOO)).rejects.not.toHaveProperty("userMessage");
  });
});
