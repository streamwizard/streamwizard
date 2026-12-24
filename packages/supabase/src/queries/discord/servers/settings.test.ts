import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { createServerTestClient, type TestRow } from "../../../lib/server-test-client";
import { updateServerSettings } from "./settings";

const NOW = "2027-03-01T12:00:00.000Z";
const OLD = "2027-01-01T00:00:00.000Z";
beforeEach(() => void setSystemTime(new Date(NOW)));
afterEach(() => void setSystemTime());

const problem = (feature: string) => ({ guild_id: "one", feature, code: "missing_permission", subject_id: "" });

function setUp(current: TestRow) {
  return createServerTestClient({
    discord_server_settings: [{ guild_id: "one", ...current }],
    discord_alert_targets: [{ guild_id: "one", post_from: OLD }, { guild_id: "other", post_from: OLD }],
    discord_clip_rules: [{ guild_id: "one", post_from: OLD }],
    discord_server_problems: [problem("alerts"), problem("clips"), problem("live_role"), problem("twitch_roles")],
  });
}
const points = (tables: ReturnType<typeof setUp>["tables"]) => ({
  alerts: tables.discord_alert_targets?.map((row) => row.post_from),
  clips: tables.discord_clip_rules?.map((row) => row.post_from),
});

describe("updateServerSettings", () => {
  it("posts from now when alerts or clips go on, for this server only", async () => {
    const { client, tables } = setUp({ alerts_enabled: false, clips_enabled: false });
    expect(await updateServerSettings(client, "one", { alerts_enabled: true })).toMatchObject({ alerts_enabled: true });
    expect(points(tables)).toEqual({ alerts: [NOW, OLD], clips: [OLD] });
    await updateServerSettings(client, "one", { clips_enabled: true });
    expect(points(tables).clips).toEqual([NOW]);
  });

  it("keeps the posting points when the switch was on already or isn't in the change", async () => {
    const { client, tables } = setUp({ alerts_enabled: true, clips_enabled: false });
    await updateServerSettings(client, "one", { alerts_enabled: true, recap_channel_id: "5" });
    expect(points(tables)).toEqual({ alerts: [OLD, OLD], clips: [OLD] });
    expect(tables.discord_server_settings?.[0]?.recap_channel_id).toBe("5");
  });

  it("drops the problems of the switch that goes off and leaves the others", async () => {
    const { client, tables, calls } = setUp({ alerts_enabled: true });
    await updateServerSettings(client, "one", { alerts_enabled: false });
    expect(tables.discord_server_problems?.map((row) => row.feature)).toEqual(["clips", "live_role", "twitch_roles"]);
    expect(calls).toEqual([]);
  });

  it("takes back the roles a switch gave, also when it is saved as off again", async () => {
    const { client, calls } = setUp({ live_role_enabled: true, twitch_roles_enabled: false });
    await updateServerSettings(client, "one", { live_role_enabled: false });
    await updateServerSettings(client, "one", { twitch_roles_enabled: false });
    expect(calls.map(({ name, args }) => [name, args.p_guild_id, args.p_sources])).toEqual([
      ["end_discord_role_grants", "one", ["live"]],
      ["end_discord_role_grants", "one", ["twitch"]],
    ]);
  });

  it("answers null and changes nothing for a server that is gone", async () => {
    const { client, tables } = setUp({ alerts_enabled: false });
    expect(await updateServerSettings(client, "other", { alerts_enabled: true })).toBeNull();
    expect(points(tables).alerts).toEqual([OLD, OLD]);
  });
});
