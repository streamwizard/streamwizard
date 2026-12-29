import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  gateway,
  idsIn,
  MEMBER_ID,
  reported,
  rolePayload,
  sent,
  servers,
  settle,
  startQuietBot,
} from "@/test/fake-bot";
import { outage } from "@/test/fake-database";
import { messageAnswers, refusal } from "@/test/fake-messages";
import { createMessage, planDiscordMessages, type BuiltMessage } from "@repo/discord-message";
import { ComponentType, type StringSelectMenuInteraction } from "discord.js";

const { answers, press, problems, resetServers, roleChanges, saveDesign } = await import("./test-support");
const { handleRoleMenu, isRoleMenu } = await import("./pick");

const SERVER = "10000000000000008";
const OTHER_SERVER = "10000000000000009";
const ids = idsIn(SERVER);
const [RED, BLUE, GREEN] = [`${SERVER}51`, `${SERVER}52`, `${SERVER}53`] as const;

function design(roleIds: string[], onlyOne = false): BuiltMessage {
  const roles = roleIds.map((roleId) => ({ roleId, label: "Color", description: "", emoji: "" }));
  return createMessage([{ type: "roles", placeholder: "Pick", onlyOne, roles }]);
}

/** Somebody picks these from the dropdown, as it was posted. */
function choose(message: BuiltMessage, values: string[], guildId = SERVER): void {
  const [planned] = planDiscordMessages(message);
  const components = planned?.kind === "embeds" ? planned.components : [];
  const custom_id = `roles:${message.elements[0]!.id}`;
  press(MEMBER_ID, guildId, { custom_id, component_type: ComponentType.StringSelect, values }, components);
}

async function pick(...choice: Parameters<typeof choose>): Promise<void> {
  choose(...choice);
  await settle();
}

const has = () => [...servers.get(SERVER)!.members.get(MEMBER_ID)!].sort();

beforeAll(async () => {
  const client = await startQuietBot();
  client.on(
    "interactionCreate",
    (interaction) => void handleRoleMenu(interaction as StringSelectMenuInteraction, null),
  );
});
resetServers(SERVER, OTHER_SERVER);
beforeEach(async () => {
  for (const roleId of [RED, BLUE, GREEN]) {
    servers.get(SERVER)!.roles.set(roleId, 0n);
    gateway("GUILD_ROLE_CREATE", { guild_id: SERVER, role: rolePayload(roleId, 0n) });
  }
  await settle();
});

describe("a choice", () => {
  test("gives what is picked and takes off what isn't, and nothing outside the list", async () => {
    servers.get(SERVER)!.members.set(MEMBER_ID, [ids.memberRole, RED]);
    const message = design([RED, BLUE, GREEN]);
    saveDesign(SERVER, message);
    await pick(message, [BLUE, GREEN]);
    expect(has()).toEqual([ids.memberRole, BLUE, GREEN].sort());
    expect(roleChanges()).toEqual(["PUT", "PUT", "DELETE"]);
    expect(answers()).toEqual([
      `You have now: <@&${BLUE}> and <@&${GREEN}>.\nOff: <@&${RED}>.\nPick everything you want at once: what you don't pick comes off.`,
    ]);
    // Only they see it.
    const first = sent.find(({ path }) => path.startsWith("/interactions/"));
    expect(first?.body).toMatchObject({ data: { flags: 64 } });
  });

  test("of nothing takes them all off", async () => {
    servers.get(SERVER)!.members.set(MEMBER_ID, [RED]);
    const message = design([RED, BLUE]);
    saveDesign(SERVER, message);
    await pick(message, []);
    expect(has()).toEqual([]);
    expect(answers()[0]).toStartWith("You have none of these roles now.");
  });

  test("right after another one wins", async () => {
    const message = design([RED, BLUE, GREEN]);
    saveDesign(SERVER, message);
    choose(message, [RED, BLUE]);
    choose(message, [GREEN]);
    await settle();
    expect(has()).toEqual([GREEN]);
    expect(answers().at(-1)).toStartWith(`You have now: <@&${GREEN}>.`);
  });

  test("the 13th in a minute has to wait", async () => {
    const message = design([RED, BLUE]);
    saveDesign(SERVER, message);
    for (let i = 0; i < 13; i++) await pick(message, [i % 2 ? RED : BLUE]);
    expect(has()).toEqual([RED]);
    expect(answers().at(-1)).toBe("That's a lot of presses. Try again in a minute.");
  });
});

describe("a role that fails", () => {
  test("doesn't stop the others, and is named", async () => {
    const message = design([ids.managerRole, BLUE]);
    saveDesign(SERVER, message);
    await pick(message, [ids.managerRole, BLUE]);
    expect(has()).toEqual([BLUE]);
    expect(answers()[0]).toContain(`You have now: <@&${BLUE}>.`);
    expect(answers()[0]).toContain(`can't change <@&${ids.managerRole}> right now`);
    expect(problems()).toEqual([`messages:role_too_powerful:${ids.managerRole}`]);
  });

  test("leaves the old one on where somebody can have only one", async () => {
    servers.get(SERVER)!.members.set(MEMBER_ID, [RED]);
    const message = design([RED, BLUE], true);
    saveDesign(SERVER, message);
    messageAnswers.with = (method) => (method === "PUT" ? refusal(403, 50013) : null);
    await pick(message, [BLUE]);
    expect(has()).toEqual([RED]);
    messageAnswers.with = null;
    await pick(message, [BLUE]);
    expect(has()).toEqual([BLUE]);
  });

  test("without an answer from the database nothing changes", async () => {
    const message = design([RED]);
    saveDesign(SERVER, message);
    outage.of = (name) => name === "discord_built_messages";
    await pick(message, [RED]);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual(["That didn't work. Look at your roles, then try again in a minute."]);
    expect(reported).toHaveLength(1);
  });
});

describe("only what a design still has counts", () => {
  const OLD = "This list is out of date and does nothing any more.";

  test("a role that was taken out, a list that is gone, another server", async () => {
    const message = design([RED, BLUE]);
    const now = structuredClone(message);
    if (now.elements[0]?.type === "roles") now.elements[0].roles.pop();
    saveDesign(SERVER, now);
    await pick(message, [RED, BLUE]);
    await pick(design([RED]), [RED]);
    await pick(message, [RED], OTHER_SERVER);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual([OLD, OLD, OLD]);
  });

  test("a role that isn't in the list is never given", async () => {
    const message = design([RED]);
    saveDesign(SERVER, message);
    await pick(message, [GREEN]);
    expect(roleChanges()).toEqual([]);
    expect(answers()).toEqual([OLD]);
  });
});

test("only whole dropdown ids are taken", () => {
  expect(isRoleMenu("roles:abc")).toBe(true);
  for (const id of ["roles", "roles:", "roles:a:b", `built:role:abc:${RED}`]) expect(isRoleMenu(id)).toBe(false);
});
