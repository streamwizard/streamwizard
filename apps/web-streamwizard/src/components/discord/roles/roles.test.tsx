import { afterAll, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import type { ServerOptions } from "@/lib/discord/picker-options";
import { checkRewardDraft, daysOf, toDraft } from "@/lib/discord/roles/reward-draft";
import type { ChannelRewards } from "@/lib/discord/roles/rewards";
import { bySlot } from "@/lib/discord/roles/twitch-roles";

// The forms ask the router to stay when something isn't saved.
const realNavigation = { ...(await import("next/navigation")) };
mock.module("next/navigation", () => ({ ...realNavigation, useRouter: () => ({}) }));
afterAll(() => void mock.module("next/navigation", () => realNavigation));

const { ConnectTwitch } = await import("./connect-twitch");
const { LiveRoleForm } = await import("./live-role-form");
const { NeedsTwitch } = await import("./needs-twitch");
const { RewardRoles } = await import("./reward-roles");
const { TwitchRolesForm } = await import("./twitch-roles-form");

const GUILD = "500000000000000021";
const [FANS, MODS, CHANNEL] = ["41", "42", "31"];
const options: ServerOptions = {
  status: "ready",
  channels: [{ value: CHANNEL, label: "#rules", kind: "text" }],
  roles: [
    { value: FANS, label: "Fans", notGiven: null, notGivenToMods: null, mentionable: false },
    { value: MODS, label: "Moderators", notGiven: "It can moderate.", notGivenToMods: null, mentionable: false },
  ],
};

async function draw(node: ReactNode): Promise<string> {
  const stream = await renderToReadableStream(<ServerOptionsProvider options={Promise.resolve(options)}>{node}</ServerOptionsProvider>);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("<!-- -->", "");
}

describe("ConnectTwitch", () => {
  const connect = (channelId: string | null, connected = 0) =>
    draw(<ConnectTwitch guildId={GUILD} connected={connected} channelId={channelId} linkUrl="https://streamwizard.test/discord/link" />);

  test("no message yet: post it, or copy the link", async () => {
    const html = await connect(null);
    expect(html).toContain(">Post<");
    expect(html).toContain('value="https://streamwizard.test/discord/link"');
    expect(html).toContain("Nobody in this server is connected yet.");
    expect(html).not.toContain("Take out of Discord");
  });

  test("a message that is there can be posted again and taken away", async () => {
    const html = await connect(CHANNEL, 1);
    expect(html).toContain(">Post again<");
    expect(html).toContain(">Take out of Discord<");
    expect(html).toContain("1 member of this server is connected.");
  });
});

describe("TwitchRolesForm", () => {
  const form = (roles: Partial<Record<"follower" | "moderator" | "vip" | "tier_2", { roleId: string | null; problems: string[] }>>) =>
    draw(<TwitchRolesForm guildId={GUILD} enabled roles={bySlot((slot) => ({ roleId: null, problems: [], ...(roles as Record<string, object>)[slot] }))} needsTwitch={[]} />);

  test("the tiers are folded away until one has a role", async () => {
    expect(await form({})).not.toContain("Tier 2 subs");
    expect(await form({ tier_2: { roleId: FANS, problems: [] } })).toContain("Tier 2 subs");
  });

  test("says what is wrong with a role at its own row, and has nothing to save", async () => {
    const html = await form({ vip: { roleId: FANS, problems: ["It is above the bot's role."] } });
    expect(html.indexOf("It is above the bot's role.")).toBeGreaterThan(html.indexOf(">VIPs<"));
    expect(html.indexOf("It is above the bot's role.")).toBeLessThan(html.indexOf(">Mods<"));
    expect(html).not.toContain("Save changes");
  });
});

describe("RewardRoles", () => {
  const rule = { ruleId: "a", rewardId: "r1", rewardTitle: "Hydrate", roleId: FANS, days: 30, problems: [] };
  const section = (rewards: ChannelRewards, { rules = [rule], enabled = true, allowed = 2 } = {}) =>
    draw(
      <RewardRoles guildId={GUILD} path="/roles" enabled={enabled} rewardRoles={rules} rewardUsage={{ used: rules.length, allowed }} rewards={Promise.resolve(rewards)} />,
    );
  const ready: ChannelRewards = { status: "ready", rewards: [{ id: "r1", title: "Hydrate" }] };

  test("shows how many are used, and room for another", async () => {
    const html = await section(ready);
    expect(html).toContain("1 of 2");
    expect(html).toContain("Add a channel point role");
    expect(html).not.toContain("isn't on your Twitch channel any more");
  });

  test("at the limit there is nothing to add, and it says why", async () => {
    const html = await section(ready, { allowed: 1 });
    expect(html).toContain("You're using all 1.");
    expect(html).not.toContain("Add a channel point role");
  });

  test("a channel without channel points gets the reason, not an error or a button to connect", async () => {
    const html = await section({ status: "not_affiliate" }, { rules: [] });
    expect(html).toContain("Affiliates and Partners");
    expect(html).not.toContain("Connect Twitch<");
  });

  test("a missing permission can be given right here", async () => {
    expect(await section({ status: "needs_twitch" }, { rules: [] })).toContain("Connect Twitch<");
  });

  test("a reward is only called gone when Twitch gave the list", async () => {
    expect(await section({ status: "ready", rewards: [] })).toContain("isn't on your Twitch channel any more");
    for (const status of ["not_answering", "needs_twitch", "not_affiliate"] as const) {
      expect(await section({ status })).not.toContain("isn't on your Twitch channel any more");
    }
  });

  test("says that a redemption gives nothing while Twitch roles is off", async () => {
    expect(await section(ready, { enabled: false })).toContain("gives no role right now");
    expect(await section(ready)).not.toContain("gives no role right now");
  });
});

describe("LiveRoleForm", () => {
  const form = (streamer: { name: string | null } | null) => draw(<LiveRoleForm guildId={GUILD} roleId={null} enabled={false} streamer={streamer} />);

  test("says for whom it is", async () => {
    expect(await form({ name: "koala" })).toContain("koala");
    expect(await form({ name: null })).toContain("For the Discord account you connected");
    expect(await form(null)).toContain("Connect your own Discord");
  });
});

describe("NeedsTwitch", () => {
  test("asks once for all of them, and not at all without any", async () => {
    const html = await draw(<NeedsTwitch slots={["vip", "moderator", "tier_1", "subscriber"]} next="/roles" />);
    expect(html).toContain("who your VIPs, mods and subs are");
    expect(html).toContain("those roles");
    expect(await draw(<NeedsTwitch slots={[]} next="/roles" />)).not.toContain("Twitch");
  });
});

describe("the days of a channel point role", () => {
  test("a role that stays has none", () => {
    expect(daysOf(toDraft({ roleId: FANS, days: null }))).toBeNull();
    expect(daysOf(toDraft({ roleId: FANS, days: 7 }))).toBe(7);
  });

  test("what was typed is checked before it is saved", () => {
    const draft = { roleId: FANS, days: "30", stays: false };
    expect(checkRewardDraft(draft)).toBeNull();
    for (const days of ["", "0", "366", "2.5", "x"]) expect(checkRewardDraft({ ...draft, days })).toContain("whole number of days");
    expect(checkRewardDraft({ ...draft, days: "", stays: true })).toBeNull();
    expect(checkRewardDraft({ ...draft, roleId: null })).toBe("Pick a role first.");
  });
});
