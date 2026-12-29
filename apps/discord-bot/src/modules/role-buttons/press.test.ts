import { beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import {
  gateway,
  idsIn,
  MEMBER_ID,
  membersWith,
  reported,
  rolePayload,
  sent,
  servers,
  settle,
  startQuietBot,
} from "@/test/fake-bot";
import { outage, reads, rowsOf } from "@/test/fake-database";
import { messageAnswers, refusal } from "@/test/fake-messages";
import { createMessage, defaultTicketPanel, roleButtonCustomId, type BuiltMessage } from "@repo/discord-message";
import type { ButtonInteraction, Client } from "discord.js";

const { answers, press: pressBy, problems, resetServers, roleChanges, saveDesign } = await import("./test-support");
const { handleRoleButton, isRoleButton } = await import("./press");
const { checkRoleButtons } = await import("./check-buttons");
const { forgetServerButtons } = await import("./designs");
const { resetPresses } = await import("./press-limits");

const SERVER = "10000000000000006";
const OTHER_SERVER = "10000000000000007";
const ids = idsIn(SERVER);
const LIVE_ROLE = `${SERVER}77`;

/** A design with one button for a role, and the button's custom id. */
function design(roleId: string): { message: BuiltMessage; buttonId: string; customId: string } {
  const message = createMessage([
    { type: "buttons", buttons: [{ kind: "role", label: "Pings", roleId, style: "primary" }] },
  ]);
  const element = message.elements[0]!;
  const buttonId = element.type === "buttons" ? element.buttons[0]!.id : "";
  return { message, buttonId, customId: roleButtonCustomId(buttonId, roleId) };
}
let client: Client<true>;
let liveRoleId: string | null = LIVE_ROLE;

async function press(customId: string, guildId = SERVER): Promise<void> {
  pressBy(MEMBER_ID, guildId, { custom_id: customId });
  await settle();
}

beforeAll(async () => {
  client = await startQuietBot();
  client.on("interactionCreate", (interaction) => void handleRoleButton(interaction as ButtonInteraction, liveRoleId));
});
resetServers(SERVER, OTHER_SERVER);

describe("a press", () => {
  test("gives the role, and the next one takes it off", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    await press(customId);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([MEMBER_ID]);
    expect(answers()).toEqual([`You have the <@&${ids.memberRole}> role now. Press the button again to take it off.`]);

    setSystemTime(Date.now() + 4_000);
    await press(customId);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([]);
    expect(answers()[1]).toContain("is off");
    // Private, and both were marked as our own changes.
    expect(
      sent
        .filter(({ path }) => path.startsWith("/interactions/"))
        .map(({ body }) => (body as { data: { flags: number } }).data.flags),
    ).toEqual([64, 64]);
    expect(rowsOf("discord_role_marks")).toEqual([
      expect.objectContaining({ discord_user_id: MEMBER_ID, role_id: ids.memberRole }),
    ]);
  });

  test("works from a welcome message, a ticket panel and a design that is only a draft", async () => {
    for (const place of ["welcome", "panel", "draft"]) {
      const { message, customId } = design(ids.memberRole);
      if (place === "welcome")
        rowsOf("discord_server_settings").push({ guild_id: SERVER, welcome_enabled: false, welcome_message: message });
      if (place === "panel")
        rowsOf("discord_ticket_panels").push({
          id: "panel",
          guild_id: SERVER,
          channel_id: ids.general,
          panel: { ...defaultTicketPanel(), message },
        });
      if (place === "draft") saveDesign(SERVER, null, message);
      forgetServerButtons(SERVER);
      resetPresses();
      servers.get(SERVER)!.members.set(MEMBER_ID, []);
      await press(customId);
      expect({ place, members: membersWith(SERVER, ids.memberRole) }).toEqual({ place, members: [MEMBER_ID] });
    }
  });

  test("does nothing when the design has another role by now, or belongs to another server", async () => {
    const { message, customId, buttonId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    saveDesign(OTHER_SERVER, design(idsIn(OTHER_SERVER).memberRole).message);
    await press(roleButtonCustomId(buttonId, `${SERVER}66`));
    await press(customId, OTHER_SERVER);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual(Array(2).fill("This button is out of date and does nothing any more."));
  });

  test("finds a button that was posted after the designs were read", async () => {
    const first = design(ids.memberRole);
    saveDesign(SERVER, first.message);
    await press(first.customId);
    const second = design(ids.memberRole);
    saveDesign(SERVER, second.message);
    setSystemTime(Date.now() + 6_000);
    await press(second.customId);
    expect(roleChanges()).toEqual(["PUT", "DELETE"]);
  });

  test("a second copy of the bot that hears the same press leaves the role alone", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    messageAnswers.with = (_method, path) => (path.startsWith("/interactions/") ? refusal(400, 40060) : null);
    await press(customId);
    expect(roleChanges()).toEqual([]);
    expect(reported).toEqual([]);
  });
});

describe("a row where somebody can have only one", () => {
  const OTHER_ROLE = `${SERVER}55`;
  const has = () => servers.get(SERVER)!.members.get(MEMBER_ID);

  /** Two buttons in one row, posted, and the custom id of each. */
  function rowOfTwo(onlyOne = true): string[] {
    servers.get(SERVER)!.roles.set(OTHER_ROLE, 0n);
    gateway("GUILD_ROLE_CREATE", { guild_id: SERVER, role: rolePayload(OTHER_ROLE, 0n) });
    const button = (roleId: string) => ({ kind: "role" as const, label: "Color", roleId, style: "primary" as const });
    const message = createMessage([
      { type: "buttons", onlyOne, buttons: [button(ids.memberRole), button(OTHER_ROLE)] },
    ]);
    saveDesign(SERVER, message);
    const element = message.elements[0]!;
    return element.type === "buttons"
      ? element.buttons.map(({ id }, i) => roleButtonCustomId(id, [ids.memberRole, OTHER_ROLE][i]!))
      : [];
  }

  test("gives the new role first, then takes the old one off", async () => {
    const [first, second] = rowOfTwo();
    await press(first!);
    await press(second!);
    expect(roleChanges()).toEqual(["PUT", "PUT", "DELETE"]);
    expect(has()).toEqual([OTHER_ROLE]);
    expect(answers().at(-1)).toBe(
      `You have the <@&${OTHER_ROLE}> role now. Press the button again to take it off.\nOff: <@&${ids.memberRole}>.`,
    );
  });

  test("two buttons right after each other end with the last one", async () => {
    const [first, second] = rowOfTwo();
    pressBy(MEMBER_ID, SERVER, { custom_id: first! });
    pressBy(MEMBER_ID, SERVER, { custom_id: second! });
    await settle();
    expect(has()).toEqual([OTHER_ROLE]);
  });

  test("a row without it leaves the others alone", async () => {
    const [first, second] = rowOfTwo(false);
    await press(first!);
    await press(second!);
    expect(roleChanges()).toEqual(["PUT", "PUT"]);
  });

  test("keeps the old role when the new one can't be given", async () => {
    const [first, second] = rowOfTwo();
    await press(first!);
    messageAnswers.with = (method) => (method === "PUT" ? refusal(403, 50013) : null);
    await press(second!);
    expect(has()).toEqual([ids.memberRole]);
  });

  test("says so when the old role stays on", async () => {
    const [first, second] = rowOfTwo();
    await press(first!);
    messageAnswers.with = (method) => (method === "DELETE" ? refusal(403, 50013) : null);
    await press(second!);
    expect(has()).toEqual([ids.memberRole, OTHER_ROLE]);
    expect(answers().at(-1)).toContain(`couldn't take the <@&${ids.memberRole}> role off`);
    expect(answers().at(-1)).not.toContain("Off:");
  });
});

describe("a role that can't be given", () => {
  test.each([
    ["can manage the server by now", ids.managerRole, "role_too_powerful"],
    ["was deleted", `${SERVER}99`, "role_gone"],
    ["is the live role", LIVE_ROLE, "role_gone"],
  ])("one that %s", async (_what, roleId, code) => {
    const { message, customId } = design(roleId);
    saveDesign(SERVER, message);
    await press(customId);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual(["The bot can't change this role right now. Let the people who run this server know."]);
    expect(problems()).toEqual([`messages:${code}:${roleId}`]);
  });

  test("a role with a Twitch rule is neither given nor taken off", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    rowsOf("discord_role_rules").push({ id: "rule", guild_id: SERVER, kind: "subscriber", role_id: ids.memberRole });
    await press(customId);
    servers.get(SERVER)!.members.set(MEMBER_ID, [ids.memberRole]);
    setSystemTime(Date.now() + 4_000);
    await press(customId);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual(
      Array(2).fill("This role stands for something on Twitch, so a button can't give it or take it off."),
    );
    expect(problems()).toEqual([`messages:role_from_twitch:${ids.memberRole}`]);
  });

  test("the live role goes to nobody else", async () => {
    liveRoleId = ids.memberRole;
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    await press(customId);
    liveRoleId = LIVE_ROLE;
    expect(roleChanges()).toEqual([]);
    expect(problems()).toEqual([`messages:role_from_twitch:${ids.memberRole}`]);
  });

  test("a no from Discord is a problem until it works again", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    messageAnswers.with = (_method, path) => (path.includes("/roles/") ? refusal(403, 50013) : null);
    await press(customId);
    expect(problems()).toEqual([`messages:bot_cannot_manage_roles:${ids.memberRole}`]);
    messageAnswers.with = null;
    setSystemTime(Date.now() + 4_000);
    await press(customId);
    expect(problems()).toEqual([]);
    expect(membersWith(SERVER, ids.memberRole)).toEqual([MEMBER_ID]);
  });

  test.each(["discord_built_messages", "discord_role_rules", "discord_role_marks"])(
    "without an answer about %s the role stays as it is",
    async (table) => {
      const { message, customId } = design(ids.memberRole);
      saveDesign(SERVER, message);
      outage.of = (name) => name === table;
      await press(customId);
      expect(roleChanges()).toEqual([]);
      expect(answers()).toEqual(["That didn't work. Look at your roles, then try again in a minute."]);
      expect(problems()).toEqual([]);
      expect(reported).toHaveLength(1);
    },
  );
});

describe("many presses", () => {
  test("a double click changes the role once", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    pressBy(MEMBER_ID, SERVER, { custom_id: customId });
    pressBy(MEMBER_ID, SERVER, { custom_id: customId });
    await settle();
    await press(customId);
    expect(roleChanges()).toEqual(["PUT"]);
    expect(answers().filter((text) => text.startsWith("One press is enough"))).toHaveLength(2);
  });

  test("200 people in one second all get the role, with the designs read once", async () => {
    const { message, customId } = design(ids.memberRole);
    saveDesign(SERVER, message);
    const people = Array.from({ length: 200 }, (_, i) => `7100000000000${String(1000 + i)}`);
    for (const id of people) servers.get(SERVER)!.members.set(id, []);
    reads.length = 0;
    for (const id of people) pressBy(id, SERVER, { custom_id: customId });
    await settle();
    // Discord waits 3 seconds for the first answer, so those don't stand in line behind the role changes.
    expect(sent.filter(({ path }) => path.startsWith("/interactions/"))).toHaveLength(200);
    expect(membersWith(SERVER, ids.memberRole)).toHaveLength(200);
    expect(reads.filter((name) => name === "discord_built_messages")).toHaveLength(1);
    expect(reads.filter((name) => name === "discord_role_rules")).toHaveLength(1);
  });

  test("one person going through many roles is stopped for a minute", async () => {
    const designs = Array.from({ length: 13 }, (_, i) => {
      const roleId = `${SERVER}${20 + i}`;
      servers.get(SERVER)!.roles.set(roleId, 0n);
      gateway("GUILD_ROLE_CREATE", { guild_id: SERVER, role: rolePayload(roleId, 0n) });
      return design(roleId);
    });
    // Above all of them, or the bot couldn't give any.
    gateway("GUILD_ROLE_UPDATE", {
      guild_id: SERVER,
      role: { ...rolePayload(ids.botRole, servers.get(SERVER)!.roles.get(ids.botRole)!), position: 90 },
    });
    for (const { message } of designs) saveDesign(SERVER, message);
    for (const { customId } of designs) await press(customId);
    expect(roleChanges()).toHaveLength(12);
    expect(answers().at(-1)).toBe("That's a lot of presses. Try again in a minute.");
  });
});

describe("the check after a save", () => {
  const guild = () => client.guilds.cache.get(SERVER)!;

  test("shows a bad role in a posted button, not in a draft, and forgets it with the button", async () => {
    saveDesign(SERVER, design(ids.managerRole).message);
    saveDesign(SERVER, null, design(ids.botRole).message);
    await checkRoleButtons(guild(), LIVE_ROLE);
    expect(problems()).toEqual([`messages:role_too_powerful:${ids.managerRole}`]);

    rowsOf("discord_built_messages")[0]!.published = design(ids.memberRole).message;
    rowsOf("discord_built_messages")[0]!.draft = design(ids.memberRole).message;
    await checkRoleButtons(guild(), LIVE_ROLE);
    expect(problems()).toEqual([]);
  });

  test("forgets a bad role once it is put right in Discord, with the button still there", async () => {
    saveDesign(SERVER, design(ids.managerRole).message);
    await checkRoleButtons(guild(), LIVE_ROLE);
    expect(problems()).toHaveLength(1);

    gateway("GUILD_ROLE_UPDATE", { guild_id: SERVER, role: rolePayload(ids.managerRole, 0n) });
    await checkRoleButtons(guild(), LIVE_ROLE);
    expect(problems()).toEqual([]);
  });

  test("leaves the problems of timed messages alone", async () => {
    rowsOf("discord_server_problems").push({
      guild_id: SERVER,
      feature: "messages",
      code: "channel_gone",
      subject_id: "a-schedule",
      last_seen_at: new Date().toISOString(),
    });
    await checkRoleButtons(guild(), LIVE_ROLE);
    expect(problems()).toEqual(["messages:channel_gone:a-schedule"]);
  });
});

test("only whole role button ids are taken", () => {
  expect(isRoleButton(`built:role:abc:${ids.memberRole}`)).toBe(true);
  for (const id of ["built:role:abc", "built:link_account:abc", "built:role:abc:123", "wf:abc:hi", "ticket:close"])
    expect(isRoleButton(id)).toBe(false);
});
