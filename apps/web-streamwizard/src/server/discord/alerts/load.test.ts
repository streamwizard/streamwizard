import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import * as alerts from "@repo/supabase/queries/discord/servers/alerts";
import * as problems from "@repo/supabase/queries/discord/servers/problems";
import * as identity from "@repo/supabase/queries/users/identity";
import { loadAlertsPage } from "./load";

const GUILD = "500000000000000021";
const list = spyOn(alerts, "listAlertTargets");
const listProblems = spyOn(problems, "listProblems");
const who = spyOn(identity, "getUserIdentity");
afterAll(() => {
  for (const spy of [list, listProblems, who]) spy.mockRestore();
});

const access = (broadcasterId: string | null = "1001") =>
  ({ status: "active", server: { guild_id: GUILD, user_id: "user-1" }, settings: {}, limits: { max_alert_targets: 5 }, broadcasterId }) as never;
const target = (id: string, isOwn: boolean) =>
  ({
    id,
    is_own: isOwn,
    broadcaster_id: `twitch-${id}`,
    broadcaster_login: id,
    broadcaster_name: id,
    avatar_url: null,
    enabled: true,
    channel_id: "1",
    text: "Hi",
    ping: "here",
    on_end: "delete",
  }) as never;
const problem = (subjectId: string, detail: string, feature = "alerts") => ({ feature, code: detail, subject_id: subjectId, detail }) as never;

beforeEach(() => {
  list.mockReset().mockResolvedValue([target("own", true), target("clyde", false), target("nelly", false)]);
  listProblems.mockReset().mockResolvedValue([problem("clyde", "Clyde's channel is gone."), problem("", "All alerts wait."), problem("clyde", "Not ours.", "clips")]);
  who.mockReset().mockResolvedValue({ twitch: { userId: "1001", username: "Wumpus", profileImageUrl: "https://a/b.png" } } as never);
});

test("a problem stands with the alert it is about, and the own channel doesn't count against the plan", async () => {
  const page = await loadAlertsPage(access());
  expect(page.own).toMatchObject({ id: "own", problems: [], draft: { channelId: "1", text: "Hi", ping: "here", onEnd: "delete" } });
  expect(page.others.map(({ id, problems }) => [id, problems])).toEqual([["clyde", ["Clyde's channel is gone."]], ["nelly", []]]);
  expect(page.problems).toEqual(["All alerts wait."]);
  expect(page.usage).toEqual({ used: 2, allowed: 5 });
  expect(page.ownChannel).toEqual({ broadcasterId: "1001", login: "wumpus", name: "Wumpus", avatarUrl: "https://a/b.png" });
});

test("without a Twitch channel there is no own channel to set up", async () => {
  who.mockResolvedValue({ twitch: null } as never);
  list.mockResolvedValue([]);
  expect(await loadAlertsPage(access(null))).toMatchObject({ ownChannel: null, own: null, others: [] });
});
