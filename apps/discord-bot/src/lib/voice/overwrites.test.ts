import { describe, expect, test } from "bun:test";
import { OverwriteType, PermissionFlagsBits, type OverwriteData } from "discord.js";
import {
  BANNED_PERMISSIONS,
  BOT_EXTRA_PERMISSIONS,
  BOT_PERMISSIONS,
  buildTempOverwrites,
  currentGuestIds,
  GUEST_PERMISSIONS,
  OWNER_PERMISSIONS,
  sameOverwrites,
  STAFF_PERMISSIONS,
  type RawOverwrite,
  type TempOverwriteInput,
} from "./overwrites";

const { ViewChannel, Connect, Speak } = PermissionFlagsBits;
const EVERYONE = "guild";
const MEMBERS_ROLE = "members";

const input = (overrides: Partial<TempOverwriteInput> = {}): TempOverwriteInput => ({
  parent: [],
  everyoneId: EVERYONE,
  botId: "bot",
  ownerId: "owner",
  ownerCanRename: true,
  locked: false,
  hidden: false,
  bannedUserIds: [],
  guestIds: [],
  ...overrides,
});

const find = (list: OverwriteData[], id: string) => list.find((o) => o.id === id);
const bits = (value: OverwriteData["allow"]) => (value ?? 0n) as bigint;

// A members-only category: @everyone can't see it, the Members role can.
const membersOnly: RawOverwrite[] = [
  { id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: ViewChannel },
  { id: MEMBERS_ROLE, type: OverwriteType.Role, allow: ViewChannel | Connect, deny: 0n },
];

describe("buildTempOverwrites", () => {
  test("a fresh channel: the category's rules plus the owner and the bot", () => {
    const list = buildTempOverwrites(input({ parent: membersOnly }));
    expect(find(list, EVERYONE)).toEqual({ id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: ViewChannel });
    expect(bits(find(list, MEMBERS_ROLE)?.allow)).toBe(ViewChannel | Connect);
    expect(find(list, "owner")).toEqual({ id: "owner", type: OverwriteType.Member, allow: OWNER_PERMISSIONS, deny: 0n });
    expect(find(list, "bot")).toEqual({ id: "bot", type: OverwriteType.Member, allow: BOT_PERMISSIONS, deny: 0n });
  });

  test("an owner who may not rename keeps everything but Manage Channels", () => {
    const list = buildTempOverwrites(input({ locked: true, ownerCanRename: false }));
    expect(find(list, "owner")).toEqual({
      id: "owner",
      type: OverwriteType.Member,
      allow: OWNER_PERMISSIONS & ~PermissionFlagsBits.ManageChannels,
      deny: 0n,
    });
    expect(bits(find(list, "bot")?.allow)).toBe(BOT_PERMISSIONS);
  });

  test("the bot gets the chat permissions it has server-wide, and nothing it lacks", () => {
    const { SendMessages, EmbedLinks, ManageMessages } = PermissionFlagsBits;
    const list = buildTempOverwrites(input({ botExtraPermissions: SendMessages | EmbedLinks | ManageMessages }));
    expect(bits(find(list, "bot")?.allow)).toBe(BOT_PERMISSIONS | SendMessages | EmbedLinks);

    const all = buildTempOverwrites(input({ botExtraPermissions: BOT_EXTRA_PERMISSIONS }));
    expect(bits(find(all, "bot")?.allow)).toBe(BOT_PERMISSIONS | BOT_EXTRA_PERMISSIONS);
  });

  test("staff roles keep getting in through a lock and a hide", () => {
    const list = buildTempOverwrites(input({ parent: membersOnly, locked: true, hidden: true, staffRoleIds: ["staff", MEMBERS_ROLE] }));
    expect(find(list, "staff")).toEqual({ id: "staff", type: OverwriteType.Role, allow: STAFF_PERMISSIONS, deny: 0n });
    // The members role lost its allows to the lock and hide, and got them back as a staff role.
    expect(bits(find(list, MEMBERS_ROLE)?.allow) & STAFF_PERMISSIONS).toBe(STAFF_PERMISSIONS);
    expect(bits(find(list, EVERYONE)?.deny) & (ViewChannel | Connect)).toBe(ViewChannel | Connect);
  });

  test("a staff role that is @everyone is ignored, and a member ban stays", () => {
    const list = buildTempOverwrites(input({ locked: true, staffRoleIds: [EVERYONE, "staff"], bannedUserIds: ["banned"] }));
    expect(bits(find(list, EVERYONE)?.allow)).toBe(0n);
    expect(find(list, "banned")?.deny).toBe(BANNED_PERMISSIONS);
  });

  test("staff role overwrites go away with the role", () => {
    expect(find(buildTempOverwrites(input({ staffRoleIds: [] })), "staff")).toBeUndefined();
  });

  test("lock denies Connect to @everyone and strips it from roles the category allowed", () => {
    const list = buildTempOverwrites(input({ parent: membersOnly, locked: true }));
    expect(bits(find(list, EVERYONE)?.deny) & Connect).toBe(Connect);
    expect(bits(find(list, MEMBERS_ROLE)?.allow)).toBe(ViewChannel);
    expect(bits(find(list, "owner")?.allow) & Connect).toBe(Connect);
  });

  test("unlocking puts back exactly what the category had", () => {
    const list = buildTempOverwrites(input({ parent: membersOnly, locked: false }));
    expect(bits(find(list, EVERYONE)?.deny)).toBe(ViewChannel);
    expect(bits(find(list, MEMBERS_ROLE)?.allow)).toBe(ViewChannel | Connect);
  });

  test("hide adds an @everyone overwrite when the category has none", () => {
    const list = buildTempOverwrites(input({ hidden: true }));
    expect(find(list, EVERYONE)).toEqual({ id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: ViewChannel });
  });

  test("other role permissions survive a lock", () => {
    const parent: RawOverwrite[] = [{ id: MEMBERS_ROLE, type: OverwriteType.Role, allow: Connect | Speak, deny: 0n }];
    const list = buildTempOverwrites(input({ parent, locked: true }));
    expect(bits(find(list, MEMBERS_ROLE)?.allow)).toBe(Speak);
  });

  test("guests get back in only while the channel is locked or hidden", () => {
    expect(find(buildTempOverwrites(input({ guestIds: ["g"] })), "g")).toBeUndefined();
    expect(bits(find(buildTempOverwrites(input({ guestIds: ["g"], locked: true })), "g")?.allow)).toBe(GUEST_PERMISSIONS);
    expect(bits(find(buildTempOverwrites(input({ guestIds: ["g"], hidden: true })), "g")?.allow)).toBe(GUEST_PERMISSIONS);
  });

  test("banned members are denied View Channel and Connect, even as guests", () => {
    const list = buildTempOverwrites(input({ bannedUserIds: ["b"], guestIds: ["b"], locked: true }));
    expect(find(list, "b")).toEqual({ id: "b", type: OverwriteType.Member, allow: 0n, deny: BANNED_PERMISSIONS });
  });

  test("a stale ban never locks out the owner or the bot", () => {
    const list = buildTempOverwrites(input({ bannedUserIds: ["owner", "bot"] }));
    expect(find(list, "owner")?.deny).toBe(0n);
    expect(find(list, "bot")?.deny).toBe(0n);
  });

  test("drops overwrites that end up empty", () => {
    const parent: RawOverwrite[] = [{ id: MEMBERS_ROLE, type: OverwriteType.Role, allow: Connect, deny: 0n }];
    const list = buildTempOverwrites(input({ parent, locked: true }));
    expect(find(list, MEMBERS_ROLE)).toBeUndefined();
  });
});

describe("currentGuestIds", () => {
  test("member overwrites that allow Connect, minus owner, bot and banned", () => {
    const overwrites: RawOverwrite[] = [
      { id: EVERYONE, type: OverwriteType.Role, allow: 0n, deny: Connect },
      { id: MEMBERS_ROLE, type: OverwriteType.Role, allow: Connect, deny: 0n },
      { id: "owner", type: OverwriteType.Member, allow: OWNER_PERMISSIONS, deny: 0n },
      { id: "bot", type: OverwriteType.Member, allow: BOT_PERMISSIONS, deny: 0n },
      { id: "guest", type: OverwriteType.Member, allow: GUEST_PERMISSIONS, deny: 0n },
      { id: "previous-owner", type: OverwriteType.Member, allow: OWNER_PERMISSIONS, deny: 0n },
      { id: "banned", type: OverwriteType.Member, allow: 0n, deny: BANNED_PERMISSIONS },
    ];
    expect(currentGuestIds(overwrites, { ownerId: "owner", botId: "bot", bannedUserIds: ["banned"] })).toEqual([
      "guest",
      "previous-owner",
    ]);
  });
});

describe("sameOverwrites", () => {
  const rule = (id: string, allow = Connect, deny = 0n): RawOverwrite => ({ id, type: OverwriteType.Role, allow, deny });

  test("the order doesn't matter", () => {
    expect(sameOverwrites([rule("a"), rule("b")], [rule("b"), rule("a")])).toBe(true);
  });

  test.each([
    ["one more", [rule("a"), rule("b")]],
    ["one less", []],
    ["another role", [rule("b")]],
    ["another permission", [rule("a", Speak)]],
    ["a denied one", [rule("a", Connect, Speak)]],
  ])("%s is a change", (_what, other) => {
    expect(sameOverwrites([rule("a")], other)).toBe(false);
  });
});
