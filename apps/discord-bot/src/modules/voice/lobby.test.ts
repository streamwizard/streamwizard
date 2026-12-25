import { beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { OverwriteType, PermissionFlagsBits as Bit, RESTJSONErrorCodes } from "discord.js";
import * as bot from "@/test/fake-bot";
import { functions, outage, rowsOf } from "@/test/fake-database";
import * as store from "@/lib/voice/store";
import {
  BOT_MAY,
  botMay,
  categoryRules,
  channels,
  goTo,
  hubRow,
  placeOf,
  problemsOf,
  refusal,
  refuse,
  requests,
  resetVoice,
  setUpServer,
  slowDown,
} from "./fake-voice";
import { REST_MS } from "./refusal";

// Somebody joins a lobby, in a streamer's server and in ours: what Discord is
// asked, where they end up, what is saved and what the dashboard hears.

await bot.startBot();
const { dropServerCaches } = await import("@/modules/servers/sync-server");
const { idsIn, MEMBER_ID, OTHER_ID, OWN_SERVER, reported } = bot;

let count = 0;
let server = "";
const MAKE = "POST /guilds/";

const join = (userId = MEMBER_ID) => goTo(server, userId, idsIn(server).lobby);
const leave = (userId = MEMBER_ID) => goTo(server, userId, null);
const made = () => [...channels.values()];
/** The tables a problem was written to or taken away from. */
const problemWrites = () => bot.trace(server).filter((line) => line.includes("discord_server_problems"));

beforeEach(() => {
  resetVoice();
  // Another server each time: what the bot remembers about one stays in memory.
  server = `9100000000000${String(++count).padStart(4, "0")}`;
});

describe("a streamer's server with voice on", () => {
  beforeEach(() => setUpServer(server));

  test("a member gets a channel next to the lobby and is moved into it", async () => {
    await join();
    expect(made()).toHaveLength(1);
    const [channel] = made();
    expect(channel).toMatchObject({ name: `user-2's channel`, parent_id: idsIn(server).category });
    expect(placeOf(MEMBER_ID)).toBe(channel!.id);
    expect(rowsOf("discord_voice_channels")).toMatchObject([{ channel_id: channel!.id, guild_id: server, owner_discord_user_id: MEMBER_ID }]);
    // The message with the commands and buttons.
    expect(requests(`/channels/${channel!.id}/messages`)).toHaveLength(2);
    expect(problemsOf(server)).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("the channel goes when the last person leaves it", async () => {
    await join();
    await leave();
    expect(made()).toEqual([]);
    expect(rowsOf("discord_voice_channels")).toEqual([]);
  });

  test("a bot gets no channel", async () => {
    await goTo(server, bot.BOT_ID, idsIn(server).lobby);
    expect(made()).toEqual([]);
  });

  test("an owner who comes back to the lobby is moved to the channel they have", async () => {
    await join();
    const { id } = made()[0]!;
    await goTo(server, OTHER_ID, id);
    await join();
    expect(made()).toHaveLength(1);
    expect(placeOf(MEMBER_ID)).toBe(id);
  });

  test("the category's rules come along, without the ones the bot can't set", async () => {
    const { memberRole } = idsIn(server);
    categoryRules(server, { id: memberRole, deny: Bit.Speak | Bit.SendMessages });
    await join();
    const rule = made()[0]!.permission_overwrites.find(({ id }) => id === memberRole);
    expect(rule).toEqual({ id: memberRole, type: OverwriteType.Role, allow: "0", deny: String(Bit.SendMessages) });
    expect(problemsOf(server)).toEqual(["category_permissions"]);
  });

  test("a staff role that was deleted doesn't stop the channel", async () => {
    const { managerRole } = idsIn(server);
    rowsOf("discord_voice_hubs")[0]!.staff_role_ids = [`${server}98`, managerRole];
    dropServerCaches(server);
    await join();
    const roles = made()[0]!.permission_overwrites.filter(({ type }) => type === OverwriteType.Role).map(({ id }) => id);
    expect(roles).toEqual([managerRole]);
  });

  test("a channel that can't be saved is deleted again", async () => {
    outage.of = (name) => name === "discord_voice_channels";
    await join();
    expect(requests(MAKE)).toHaveLength(1);
    expect(made()).toEqual([]);
    expect(reported).toHaveLength(1);
  });

  test("somebody who got a channel from the process this one takes over from keeps that one", async () => {
    const theirs = { channel_id: `${server}03`, guild_id: server, hub_id: `hub-${server}`, owner_discord_user_id: MEMBER_ID, locked: false, hidden: false, banned_user_ids: [], created_at: new Date().toISOString() };
    rowsOf("discord_voice_channels").push(theirs);
    const save = spyOn(store, "addTempChannel").mockRejectedValue(Object.assign(new Error("duplicate"), { code: "23505" }));
    await join();
    save.mockRestore();
    expect(made()).toEqual([]);
    expect(reported).toEqual([]);

    await leave();
    await join();
    expect(placeOf(MEMBER_ID)).toBe(theirs.channel_id);
  });
});

describe("nothing new starts", () => {
  const nothing = async () => {
    await join();
    expect(requests()).toEqual([]);
    expect(placeOf(MEMBER_ID)).toBe(idsIn(server).lobby);
    expect(problemWrites()).toEqual([]);
  };

  test("with the switch off", async () => {
    setUpServer(server, { switches: { voice_enabled: false } });
    await nothing();
  });

  test("without a plan", async () => {
    setUpServer(server, { row: { has_plan: false } });
    await nothing();
  });

  test("in a server that is nobody's", async () => {
    setUpServer(server, { own: true });
    await nothing();
  });

  test("while the database doesn't say whose server it is, and it works again after that", async () => {
    setUpServer(server);
    outage.of = (name) => name === "discord_servers";
    await nothing();
    outage.of = null;
    await leave();
    await join();
    expect(made()).toHaveLength(1);
  });
});

test("a channel that was open goes on after the switch went off, and goes when it is empty", async () => {
  setUpServer(server);
  await join();
  rowsOf("discord_server_settings").find((row) => row.guild_id === server)!.voice_enabled = false;
  dropServerCaches(server);

  await goTo(server, OTHER_ID, idsIn(server).lobby);
  expect(made()).toHaveLength(1);
  await leave();
  expect(made()).toEqual([]);
});

describe("a lobby that can't work", () => {
  beforeEach(() => setUpServer(server));

  test("the ones the plan has no room for do nothing, the oldest ones work", async () => {
    const { talk, lobby } = idsIn(server);
    functions.discord_limits_for_user = () => ({ max_voice_hubs: 2 });
    rowsOf("discord_voice_hubs").push(hubRow(server, { id: "second", lobby_channel_id: `${server}98` }), hubRow(server, { id: "third", lobby_channel_id: talk }));
    dropServerCaches(server);
    await goTo(server, MEMBER_ID, talk);
    expect(requests()).toEqual([]);
    await leave();
    await goTo(server, MEMBER_ID, lobby);
    expect(made()).toHaveLength(1);
  });

  test("without a permission Discord isn't asked, and the dashboard hears it once", async () => {
    botMay(server, BOT_MAY & ~Bit.MoveMembers);
    await join();
    await join(OTHER_ID);
    expect(requests()).toEqual([]);
    expect(problemsOf(server)).toEqual(["missing_permission"]);
    expect(problemWrites()).toHaveLength(1);
    // Theirs to fix, not an error of ours.
    expect(reported).toEqual([]);
  });

  test("the problem goes away with the next channel that is made", async () => {
    botMay(server, BOT_MAY & ~Bit.MoveMembers);
    await join();
    botMay(server, BOT_MAY);
    await leave();
    await join();
    expect(made()).toHaveLength(1);
    expect(problemsOf(server)).toEqual([]);
  });

  test("after a no from Discord the next ones who join don't ask again, until something is saved", async () => {
    botMay(server, BOT_MAY & ~Bit.ManageChannels, { untold: true });
    await join();
    expect(problemsOf(server)).toEqual(["missing_permission"]);
    await join(OTHER_ID);
    expect(requests(MAKE)).toHaveLength(1);

    botMay(server, BOT_MAY, { untold: true });
    dropServerCaches(server);
    await leave(OTHER_ID);
    await join(OTHER_ID);
    expect(made()).toHaveLength(1);
    expect(problemsOf(server)).toEqual([]);
  });

  test("a no from Discord is forgotten after a minute", async () => {
    refuse.with = (method, path) => (method === "POST" && path.endsWith("/channels") ? refusal(400, RESTJSONErrorCodes.MaximumNumberOfGuildChannelsReached) : null);
    await join();
    expect(problemsOf(server)).toEqual(["server_full"]);
    refuse.with = null;
    setSystemTime(Date.now() + REST_MS + 1);
    await leave();
    await join();
    setSystemTime();
    expect(made()).toHaveLength(1);
  });

  test("a category that is full in Discord", async () => {
    for (let n = 0; n < 46; n++) channels.set(`full-${n}`, { id: `full-${n}`, guild_id: server, type: 2, name: "full", parent_id: idsIn(server).category, permission_overwrites: [] });
    await join();
    expect(problemsOf(server)).toEqual(["category_full"]);
    expect(placeOf(MEMBER_ID)).toBe(idsIn(server).lobby);
  });

  test("Discord's limit on making channels: nobody hangs, and the whole server waits for it", async () => {
    refuse.with = (method, path) => (method === "POST" && path.endsWith("/channels") ? slowDown(3600) : null);
    await join();
    expect(problemsOf(server)).toEqual(["slowed_down"]);
    expect(reported).toEqual([]);

    // Saving something doesn't make Discord faster.
    refuse.with = null;
    dropServerCaches(server);
    await join(OTHER_ID);
    expect(requests(MAKE)).toHaveLength(1);
    expect(made()).toEqual([]);
  });

  test("somebody who can't be moved leaves no empty channel behind", async () => {
    botMay(server, BOT_MAY, { untold: true });
    refuse.with = (method, path) => (method === "PATCH" && path.includes("/members/") ? refusal(403, 50013) : null);
    await join();
    expect(requests(MAKE)).toHaveLength(1);
    expect(made()).toEqual([]);
    expect(rowsOf("discord_voice_channels")).toEqual([]);
    expect(problemsOf(server)).toEqual(["missing_permission"]);
  });

  test("somebody who left before it was ready leaves no empty channel behind", async () => {
    refuse.with = (method, path) => (method === "PATCH" && path.includes("/members/") ? refusal(400, RESTJSONErrorCodes.TargetUserIsNotConnectedToVoice) : null);
    await join();
    expect(made()).toEqual([]);
    expect(problemsOf(server)).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("trouble at Discord is an error of nobody here: reported, and the next one may try", async () => {
    let trouble = true;
    refuse.with = (method, path) => (trouble && method === "POST" && path.endsWith("/channels") ? refusal(400, 0) : null);
    await join();
    expect(reported).toHaveLength(1);
    expect(problemsOf(server)).toEqual([]);
    trouble = false;
    dropServerCaches(server);
    await leave();
    await join();
    expect(made()).toHaveLength(1);
  });

  test("a full category doesn't keep an owner out of the channel they have", async () => {
    await join();
    const { id } = made()[0]!;
    await goTo(server, OTHER_ID, id);
    for (let n = 0; n < 46; n++) {
      bot.gateway("CHANNEL_CREATE", { id: `${server}8${100 + n}`, guild_id: server, type: 0, name: "full", position: 1, parent_id: idsIn(server).category, permission_overwrites: [] });
    }
    await join();
    expect(placeOf(MEMBER_ID)).toBe(id);
  });
});

test("our own server makes channels as before and has no problems on a dashboard", async () => {
  server = OWN_SERVER;
  setUpServer(server, { own: true });
  await join();
  expect(made()).toHaveLength(1);
  expect(placeOf(MEMBER_ID)).toBe(made()[0]!.id);
  await leave();

  bot.forgetTraces();
  refuse.with = (method, path) => (method === "POST" && path.endsWith("/channels") ? refusal(403, 50013) : null);
  await join();
  expect(reported).toHaveLength(1);
  expect(problemWrites()).toEqual([]);
});
