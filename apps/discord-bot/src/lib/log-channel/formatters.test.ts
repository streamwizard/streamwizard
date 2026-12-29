import { describe, expect, test } from "bun:test";
import { PLATFORM_EVENT_TYPES } from "@repo/schemas/platform-events";
import type { PlatformEvent } from "@repo/supabase/queries/platform/events";
import { WIZARD_PURPLE } from "@repo/discord-message";
import { DANGER_RED } from "../branding";
import { FORMATTERS, formatPlatformEvent, formatSettingValue } from "./formatters";

function event(
  event_type: string,
  payload: PlatformEvent["payload"],
  extra: Partial<PlatformEvent> = {},
): PlatformEvent {
  return {
    id: 42,
    event_type,
    payload,
    actor_user_id: null,
    subject_user_id: null,
    created_at: "2026-09-14T12:00:00.000Z",
    status: "pending",
    attempts: 1,
    next_attempt_at: "2026-09-14T12:00:00.000Z",
    locked_until: null,
    delivered_at: null,
    discord_message_id: null,
    last_error: null,
    ...extra,
  };
}

const AVATAR = "https://static-cdn.jtvnw.net/jtv_user_pictures/logtester-profile_image.png";
const identity = {
  twitch_username: "logtester",
  twitch_user_id: "999000111",
  discord_user_id: "123456789012345678",
  avatar_url: AVATAR,
};

const fieldValue = (embed: ReturnType<ReturnType<typeof formatPlatformEvent>["toJSON"]>, name: string) =>
  embed.fields?.find((f) => f.name === name)?.value;

describe("log channel formatters", () => {
  test("every registered event type has a formatter", () => {
    for (const type of PLATFORM_EVENT_TYPES) expect(typeof FORMATTERS[type]).toBe("function");
  });

  test("every type renders with an empty payload", () => {
    for (const type of PLATFORM_EVENT_TYPES) {
      const embed = formatPlatformEvent(event(type, {})).toJSON();
      expect(embed.title).toBeTruthy();
      expect(embed.footer?.text).toBe("StreamWizard log · Event #42");
      expect(JSON.stringify(embed)).not.toContain("—");
    }
  });

  test("content published: linked title, slug and the admin", () => {
    const embed = formatPlatformEvent(
      event("content.published", {
        content_id: "6a0b2c1d-0000-4000-8000-000000000001",
        content_type: "guide",
        title: "Set up [alerts] in OBS",
        slug: "set-up-alerts",
        url: "https://streamwizard.org/guides/set-up-alerts",
        first_publish: true,
        actor_twitch_username: "logtester",
        actor_avatar_url: AVATAR,
      }),
    ).toJSON();
    expect(embed.description).toBe(
      "New guide on the site: [Set up alerts in OBS](https://streamwizard.org/guides/set-up-alerts).",
    );
    expect(fieldValue(embed, "Slug")).toBe("`set-up-alerts`");
    expect(fieldValue(embed, "By")).toBe("[logtester](https://twitch.tv/logtester)");
    expect(embed.author?.name).toBe("logtester");
    expect(embed.color).toBe(WIZARD_PURPLE);
  });

  test("content scheduled: names the time in Discord's own format", () => {
    const embed = formatPlatformEvent(
      event("content.scheduled", {
        content_type: "blog",
        title: "Launch week",
        slug: "launch-week",
        publish_at: "2026-10-20T09:00:00.000Z",
      }),
    ).toJSON();
    expect(embed.description).toBe(
      "The blog post **Launch week** goes live <t:1792486800:f> (<t:1792486800:R>).",
    );
  });

  test("content schedule failed: the reason, red", () => {
    const embed = formatPlatformEvent(
      event("content.schedule_failed", {
        content_type: "guide",
        title: "Alerts",
        slug: "alerts",
        error: "cms_invalid: at least one author is required",
      }),
    ).toJSON();
    expect(fieldValue(embed, "Why")).toBe("cms\\_invalid: at least one author is required");
    expect(embed.color).toBe(DANGER_RED);
  });

  test("content schedule failed: the time it missed", () => {
    const failed = (extra: Record<string, unknown>) =>
      formatPlatformEvent(
        event("content.schedule_failed", { content_type: "guide", title: "Alerts", slug: "alerts", error: "No.", ...extra }),
      ).toJSON().description;
    expect(failed({ publish_at: "2026-10-20T09:00:00.000Z" })).toBe(
      "The guide **Alerts** didn't go live at <t:1792486800:f> (<t:1792486800:R>). It's a draft again.",
    );
    expect(failed({ publish_at: null })).toBe("The guide **Alerts** didn't go live at its time. It's a draft again.");
  });

  test("a planned update: the post stays live, whatever happens to it", () => {
    const describe = (type: Parameters<typeof event>[0], extra: Record<string, unknown> = {}) =>
      formatPlatformEvent(
        event(type, { content_type: "guide", title: "Alerts", slug: "alerts", update: true, ...extra }),
      ).toJSON().description;
    const publish_at = "2026-10-20T09:00:00.000Z";
    expect(describe("content.scheduled", { publish_at })).toBe(
      "An update to the guide **Alerts** goes live <t:1792486800:f> (<t:1792486800:R>).",
    );
    expect(describe("content.unscheduled")).toBe(
      "The planned update to the guide **Alerts** is cancelled. The post stays live as it is.",
    );
    expect(describe("content.schedule_failed", { publish_at, error: "No." })).toBe(
      "The planned update to the guide **Alerts** didn't go live at <t:1792486800:f> (<t:1792486800:R>). The post stays live as it was.",
    );
  });

  test("content updated: says when the scheduler did it", () => {
    const updated = (extra: Record<string, unknown>) =>
      formatPlatformEvent(
        event("content.updated", { content_type: "guide", title: "Alerts", slug: "alerts", minor_edit: false, ...extra }),
      ).toJSON();
    expect(fieldValue(updated({ scheduled: true }), "How")).toBe("Scheduled");
    expect(updated({}).fields?.some((item) => item.name === "How")).toBe(false);
  });

  test("content: the id of a post nobody could look up", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const describe = (title: string | null) =>
      formatPlatformEvent(
        event("content.schedule_failed", { content_id: id, content_type: null, title, slug: "", error: "No." }),
      ).toJSON().description;
    expect(describe(null)).toBe(`The post \`${id}\` didn't go live at its time. It's a draft again.`);
    expect(describe("")).toBe("The post **Untitled** didn't go live at its time. It's a draft again.");
  });

  test("content trashed: unlinked title and red", () => {
    const embed = formatPlatformEvent(
      event("content.trashed", { content_type: "blog", title: "Old news", slug: "old-news", was_public: true }),
    ).toJSON();
    expect(embed.description).toBe(
      "The blog post **Old news** was taken off the site and moved to the trash.",
    );
    expect(embed.color).toBe(DANGER_RED);
  });

  test("content trashed: a very long title still fits in the embed", () => {
    const embed = formatPlatformEvent(
      event("content.trashed", { content_type: "blog", title: "x".repeat(9000), slug: "long", was_public: false }),
    ).toJSON();
    expect(embed.description?.length).toBeLessThan(300);
  });

  test("old posts: one line per post with its link, views and last update, then how many more", () => {
    const post = (n: number, views: number) => ({
      content_id: `post-${n}`,
      content_type: "guide" as const,
      title: n === 1 ? "Set up [alerts]" : "_".repeat(300),
      url: `https://streamwizard.org/guides/post-${n}`,
      updated_at: "2026-03-01T10:00:00.000Z",
      views,
    });
    const lines = (posts: ReturnType<typeof post>[], total: number) =>
      formatPlatformEvent(event("content.outdated", { days: 180, total, posts })).toJSON().description!.split("\n");

    const few = lines([post(1, 1240), post(1, 1)], 2);
    expect(few[0]).toBe("People still open these posts, and nobody has updated them for 180 days or more. Worth a check.");
    expect(few.slice(2)).toEqual([
      "• [Set up alerts](https://streamwizard.org/guides/post-1): 1,240 views in 30 days, last updated <t:1772359200:D>",
      "• [Set up alerts](https://streamwizard.org/guides/post-1): 1 view in 30 days, last updated <t:1772359200:D>",
    ]);

    // Ten long titles still fit in one embed, last line included.
    const many = lines(Array.from({ length: 10 }, () => post(2, 5)), 14);
    expect(many).toHaveLength(13);
    expect(many.at(-1)).toBe("And 4 more.");
  });

  test("content published: a challenge reads as a Minecraft challenge", () => {
    const embed = formatPlatformEvent(
      event("content.published", {
        content_type: "challenge",
        title: "Random letter blocks",
        slug: "random-letter-blocks",
        url: "https://streamwizard.org/minecraft-challenges/random-letter-blocks",
        first_publish: true,
      }),
    ).toJSON();
    expect(embed.description).toBe(
      "New Minecraft challenge on the site: [Random letter blocks](https://streamwizard.org/minecraft-challenges/random-letter-blocks).",
    );
  });

  test("eventsub connection lost: reason, close code and keepalive silence, no author", () => {
    const embed = formatPlatformEvent(
      event("eventsub.connection_lost", {
        service: "streamwizard-bot",
        reason: "keepalive timeout",
        close_code: null,
        keepalive_silent_ms: 15_000,
      }),
    ).toJSON();
    expect(embed.title).toBe("🔴 EventSub connection lost");
    expect(embed.color).toBe(DANGER_RED);
    expect(embed.author).toBeUndefined();
    expect(embed.description).toContain("**streamwizard-bot** lost its EventSub connection");
    expect(fieldValue(embed, "Reason")).toBe("keepalive timeout");
    expect(fieldValue(embed, "Close code")).toBeUndefined();
    expect(fieldValue(embed, "Silent for")).toBe("15s");
  });

  test("eventsub reconnected: downtime, attempts and session", () => {
    const embed = formatPlatformEvent(
      event("eventsub.reconnected", { service: "streamwizard-bot", session_id: "AQoQ1", downtime_ms: 73_400, attempts: 3 }),
    ).toJSON();
    expect(embed.title).toBe("🟢 EventSub reconnected");
    expect(embed.color).toBe(WIZARD_PURPLE);
    expect(embed.description).toContain("after 1m 13s");
    expect(fieldValue(embed, "Down for")).toBe("1m 13s");
    expect(fieldValue(embed, "Attempts")).toBe("3");
    expect(fieldValue(embed, "Session")).toBe("`AQoQ1`");
  });

  test("eventsub rows the bot merged name every shard and say how many", () => {
    const lost = formatPlatformEvent(
      event("eventsub.connection_lost", {
        service: "streamwizard-bot",
        shard_ids: ["0", "1", "2"],
        reason: "keepalive timeout",
        close_code: null,
        keepalive_silent_ms: 18_000,
      }),
    ).toJSON();
    expect(lost.description).toContain("lost its EventSub connection to Twitch on 3 shards.");
    expect(fieldValue(lost, "Shards (3)")).toBe("`0`, `1`, `2`");
    expect(fieldValue(lost, "Shard")).toBeUndefined();

    const back = formatPlatformEvent(
      event("eventsub.reconnected", {
        service: "streamwizard-bot",
        shard_ids: ["0", "1", "2"],
        session_id: null,
        downtime_ms: 9500,
        attempts: 3,
      }),
    ).toJSON();
    expect(back.description).toContain("is back on EventSub on 3 shards after 10s");
    expect(fieldValue(back, "Down for (longest)")).toBe("10s");
    expect(fieldValue(back, "Session")).toBeUndefined();
  });

  test("new user: avatar as author icon and thumbnail, Twitch link, Discord mention, no email", () => {
    const embed = formatPlatformEvent(event("user.created", { ...identity, email: "x@example.com" })).toJSON();
    expect(embed.title).toBe("👋 New user");
    expect(embed.color).toBe(WIZARD_PURPLE);
    expect(embed.timestamp).toBe("2026-09-14T12:00:00.000Z");
    expect(embed.author).toEqual({ name: "logtester", icon_url: AVATAR, url: "https://twitch.tv/logtester" });
    expect(embed.thumbnail?.url).toBe(AVATAR);
    expect(embed.description).toBe("**logtester** just signed up for StreamWizard.");
    expect(fieldValue(embed, "Twitch")).toBe("[logtester](https://twitch.tv/logtester)");
    expect(fieldValue(embed, "Twitch ID")).toBe("`999000111`");
    expect(fieldValue(embed, "Discord")).toBe("<@123456789012345678>");
    expect(JSON.stringify(embed)).not.toContain("x@example.com");
  });

  test("twitch conflict: red, names the signup and the account holding the Twitch id", () => {
    const embed = formatPlatformEvent(
      event("user.twitch_conflict", { ...identity, existing_user_id: "00000000-0000-0000-0000-000000000001" }),
    ).toJSON();
    expect(embed.color).toBe(DANGER_RED);
    expect(embed.description).toContain("**logtester** signed up, but another account already holds this Twitch ID.");
    expect(fieldValue(embed, "Twitch ID")).toBe("`999000111`");
    expect(fieldValue(embed, "Account holding it")).toBe("`00000000-0000-0000-0000-000000000001`");
  });

  test("non-https avatars are ignored", () => {
    const embed = formatPlatformEvent(
      event("user.created", { ...identity, avatar_url: "http://evil.example/a.png" }),
    ).toJSON();
    expect(embed.thumbnail).toBeUndefined();
    expect(embed.author?.icon_url).toBeUndefined();
  });

  test("destructive events are red", () => {
    for (const type of ["user.deleted", "discord.unlinked", "subscription.revoked"]) {
      expect(formatPlatformEvent(event(type, identity)).toJSON().color).toBe(DANGER_RED);
    }
  });

  test("plan revoked names the user and the admin", () => {
    const embed = formatPlatformEvent(
      event("subscription.revoked", {
        ...identity,
        product_id: "cloud_obs",
        plan_id: "cloud_obs_1080p_60",
        plan_name: "Cloud OBS 1080p60",
        status: "canceled",
        actor_twitch_username: "jochem",
      }),
    ).toJSON();
    expect(embed.description).toBe("**logtester** lost **Cloud OBS 1080p60**.");
    expect(embed.author?.name).toBe("logtester");
    expect(fieldValue(embed, "Revoked by")).toBe("[jochem](https://twitch.tv/jochem)");
    expect(fieldValue(embed, "Product")).toBe("`cloud_obs`");
    expect(fieldValue(embed, "Status")).toBe("Canceled");
  });

  test("plan events name a user without Twitch", () => {
    const withName = formatPlatformEvent(
      event("subscription.revoked", {
        display_name: "Test Streamer",
        product_id: "cloud_obs",
        plan_id: "cloud_obs_1080p_60",
      }),
    ).toJSON();
    expect(withName.description).toBe("**Test Streamer** lost **cloud\\_obs\\_1080p\\_60**.");
    expect(fieldValue(withName, "Account")).toBe("Test Streamer");

    const byId = formatPlatformEvent(
      event(
        "subscription.granted",
        { product_id: "cloud_obs", plan_id: "p" },
        { subject_user_id: "b61c3ff6-d65f-4d62-8479-642747eda7a4" },
      ),
    ).toJSON();
    expect(fieldValue(byId, "User ID")).toBe("`b61c3ff6-d65f-4d62-8479-642747eda7a4`");
  });

  test("usernames that aren't Twitch logins are escaped, not linked", () => {
    const embed = formatPlatformEvent(event("user.created", { twitch_username: "evil](https://x.com)" })).toJSON();
    expect(JSON.stringify(embed)).not.toContain("](https://x.com)](");
    expect(embed.author?.url).toBeUndefined();
  });

  test("setting changes: admin as author, ids as mentions", () => {
    const embed = formatPlatformEvent(
      event("discord_settings.changed", {
        guild_id: "1",
        section: "welcome",
        action: "update",
        actor_twitch_username: "jochem",
        actor_avatar_url: AVATAR,
        changes: {
          welcome_channel_id: { from: null, to: "223456789012345678" },
          welcome_enabled: { from: false, to: true },
        },
      }),
    ).toJSON();
    expect(embed.author).toEqual({ name: "jochem", icon_url: AVATAR, url: "https://twitch.tv/jochem" });
    expect(embed.description).toContain("**jochem** changed the **welcome** settings.");
    expect(embed.description).toContain("**Welcome channel id** none → <#223456789012345678>");
    expect(embed.description).toContain("**Welcome enabled** off → on");
  });

  test("formatSettingValue handles roles, lists and plain values", () => {
    expect(formatSettingValue("role_ids", ["323456789012345678"])).toBe("<@&323456789012345678>");
    expect(formatSettingValue("log_disabled_event_types", [])).toBe("none");
    expect(formatSettingValue("log_disabled_event_types", ["user.created"])).toBe("`user.created`");
  });

  test("account deleted says why", () => {
    const requested = formatPlatformEvent(event("user.deleted", { ...identity, reason: "requested" })).toJSON();
    expect(requested.description).toBe("Removed **logtester**'s account and data.");
    expect(fieldValue(requested, "Reason")).toBe("Requested");

    const revoked = formatPlatformEvent(event("user.deleted", { ...identity, reason: "twitch_revoked" })).toJSON();
    expect(revoked.description).toContain("They disconnected StreamWizard on Twitch.");
    expect(fieldValue(revoked, "Reason")).toBe("Twitch revoked");

    const inactive = formatPlatformEvent(event("user.deleted", { ...identity, reason: "inactive" })).toJSON();
    expect(inactive.description).toContain("after 24 months without activity");
    expect(fieldValue(inactive, "Reason")).toBe("Inactive");
  });

  test("admin deletion and bans name the admin", () => {
    const admin = { actor_twitch_username: "jochem" };
    const deleted = formatPlatformEvent(event("user.deleted", { ...identity, ...admin, reason: "admin" })).toJSON();
    expect(deleted.description).toBe("An admin removed **logtester**'s account and data.");
    expect(fieldValue(deleted, "Deleted by")).toContain("jochem");

    const banned = formatPlatformEvent(
      event("user.banned", { ...identity, ...admin, reason: "spam bot", discord_banned: true }),
    ).toJSON();
    expect(banned.title).toBe("⛔ User banned");
    expect(banned.description).toBe("**logtester** is banned from StreamWizard and the Discord server.");
    expect(fieldValue(banned, "Reason")).toBe("spam bot");
    expect(fieldValue(banned, "Banned by")).toContain("jochem");

    const unbanned = formatPlatformEvent(event("user.unbanned", { ...identity, ...admin, discord_unbanned: false })).toJSON();
    expect(unbanned.description).toBe("**logtester** can sign in again.");
  });

  test("admin roles: granted purple, revoked red, by the database without an actor", () => {
    const granted = formatPlatformEvent(event("admin.role_granted", { ...identity, role: "admin" })).toJSON();
    expect(granted.title).toBe("🛡️ Admin role granted");
    expect(granted.color).toBe(WIZARD_PURPLE);
    expect(granted.description).toBe("**logtester** is now **admin**.");
    expect(fieldValue(granted, "By")).toBe("Database");

    const revoked = formatPlatformEvent(event("admin.role_revoked", { ...identity, role: "admin" })).toJSON();
    expect(revoked.color).toBe(DANGER_RED);
    expect(revoked.description).toBe("**logtester** is no longer **admin**.");
    expect(fieldValue(revoked, "By")).toBe("Database");
  });

  test("admin roles changed in the dashboard name the admin", () => {
    const actorId = "aaaaaaaa-0000-4000-8000-000000000001";
    const payload = { ...identity, role: "admin", actor_twitch_username: "jochem" };
    for (const type of ["admin.role_granted", "admin.role_revoked"]) {
      const embed = formatPlatformEvent(event(type, payload, { actor_user_id: actorId })).toJSON();
      expect(fieldValue(embed, "By")).toBe("[jochem](https://twitch.tv/jochem)");
    }
    // An admin without a Twitch link is still named, by user id.
    const noTwitch = formatPlatformEvent(
      event("admin.role_granted", { ...identity, role: "admin" }, { actor_user_id: actorId }),
    ).toJSON();
    expect(fieldValue(noTwitch, "By")).toBe(`\`${actorId}\``);
  });

  test("feedback quotes the description and shows contact as plain text", () => {
    const embed = formatPlatformEvent(
      event("feedback.submitted", {
        ...identity,
        feedback_id: "f1",
        title: "Overlay flickers",
        category: "bug",
        priority: "high",
        description: "Line one\nLine two",
        contact: "<@999> someone",
      }),
    ).toJSON();
    expect(embed.description).toBe("**logtester** sent feedback: **Overlay flickers**\n> Line one\n> Line two");
    expect(fieldValue(embed, "Category")).toBe("Bug");
    expect(fieldValue(embed, "Priority")).toBe("High");
    expect(fieldValue(embed, "Contact")).toBe("<@999> someone");
    expect(fieldValue(embed, "Feedback ID")).toBe("`f1`");
  });

  test("clip sync: started, completed with count and duration, failed red with the error", () => {
    const started = formatPlatformEvent(
      event("clips.sync_started", { ...identity, sync_id: "s1", last_sync: null }),
    ).toJSON();
    expect(started.title).toBe("🎬 Clip sync started");
    expect(started.description).toBe("Syncing **logtester**'s Twitch clips.");
    expect(fieldValue(started, "Previous sync")).toBe("First sync");

    const completed = formatPlatformEvent(
      event("clips.sync_completed", { ...identity, sync_id: "s1", clip_count: 1234, duration_seconds: 133 }),
    ).toJSON();
    expect(completed.description).toBe("Synced 1,234 clips for **logtester**.");
    expect(fieldValue(completed, "Took")).toBe("2m 13s");

    const one = formatPlatformEvent(
      event("clips.sync_completed", { ...identity, sync_id: "s1", clip_count: 1 }),
    ).toJSON();
    expect(one.description).toBe("Synced 1 clip for **logtester**.");

    const failed = formatPlatformEvent(
      event("clips.sync_failed", {
        ...identity,
        sync_id: "s1",
        error: "Request failed with status code 429",
        duration_seconds: 4000,
      }),
    ).toJSON();
    expect(failed.color).toBe(DANGER_RED);
    expect(failed.description).toBe("Clip sync for **logtester** failed.");
    expect(fieldValue(failed, "Error")).toBe("> Request failed with status code 429");
    expect(fieldValue(failed, "Failed after")).toBe("1h 6m");
  });

  test("token refresh failed is red and names the user", () => {
    const embed = formatPlatformEvent(
      event("twitch.token_refresh_failed", { ...identity, error: "invalid_grant", status: 400 }),
    ).toJSON();
    expect(embed.color).toBe(DANGER_RED);
    expect(embed.description).toContain("Couldn't refresh **logtester**'s Twitch token.");
    expect(fieldValue(embed, "Error")).toBe("> invalid_grant");
    expect(fieldValue(embed, "Status")).toBe("400");
  });

  test("stream online failed explains a vanished stream", () => {
    const embed = formatPlatformEvent(
      event("stream.online_failed", { ...identity, reason: "stream_not_found", stream_id: "42", waited_seconds: 110 }),
    ).toJSON();
    expect(embed.color).toBe(DANGER_RED);
    expect(embed.description).toContain("still didn't list it");
    expect(fieldValue(embed, "Reason")).toBe("`stream_not_found`");
    expect(fieldValue(embed, "Stream ID")).toBe("`42`");
    expect(fieldValue(embed, "Waited")).toBe("110s");
  });

  test("stream online failed explains a stream that ended while we waited", () => {
    const embed = formatPlatformEvent(
      event("stream.online_failed", { ...identity, reason: "ended_before_tracked", stream_id: "42", waited_seconds: 20 }),
    ).toJSON();
    expect(embed.description).toContain("ended before Twitch listed it");
    expect(fieldValue(embed, "Reason")).toBe("`ended_before_tracked`");
    expect(fieldValue(embed, "Waited")).toBe("20s");
  });

  test("stream online failed leaves Waited out for older rows", () => {
    const embed = formatPlatformEvent(
      event("stream.online_failed", { ...identity, reason: "stream_not_found", stream_id: "42" }),
    ).toJSON();
    expect(fieldValue(embed, "Waited")).toBeUndefined();
  });

  test("unknown event types fall back to the raw payload", () => {
    const embed = formatPlatformEvent(event("future.thing", { a: 1 })).toJSON();
    expect(embed.title).toBe("📌 future.thing");
    expect(embed.description).toContain('"a": 1');
  });
});

describe("server log formatters", () => {
  const member = {
    id: "123456789012345678",
    username: "alt",
    display_name: "Alt",
    avatar_url: "https://cdn.discordapp.com/avatars/1/a.png",
  };
  const channel = { id: "223456789012345678", name: "general", type: "text" };

  test("member joined: blurple, Discord avatar, mention", () => {
    const embed = formatPlatformEvent(
      event("member.joined", { guild_id: "1", member, member_count: 1234, twitch_username: "logtester" }),
    ).toJSON();
    expect(embed.color).toBe(0x5865f2);
    expect(embed.title).toBe("📥 Member joined");
    expect(embed.author?.name).toBe("Alt (@alt)");
    expect(embed.thumbnail?.url).toBe(member.avatar_url);
    expect(embed.description).toBe("<@123456789012345678> joined the server. Member 1,234.");
    expect(fieldValue(embed, "StreamWizard")).toBe("[logtester](https://twitch.tv/logtester)");
  });

  test("message edited quotes before and after, with a jump link", () => {
    const embed = formatPlatformEvent(
      event("message.edited", {
        guild_id: "1",
        member,
        channel,
        message_id: "9",
        url: "https://discord.com/channels/1/2/9",
        before: "helo",
        after: "hello\nthere",
      }),
    ).toJSON();
    expect(embed.description).toContain(
      "in <#223456789012345678>. [Jump to message](https://discord.com/channels/1/2/9)",
    );
    expect(fieldValue(embed, "Before")).toBe("> helo");
    expect(fieldValue(embed, "After")).toBe("> hello\n> there");
  });

  test("message deleted without cache says so, and shows a moderator when there is one", () => {
    const uncached = formatPlatformEvent(
      event("message.deleted", { guild_id: "1", channel, message_id: "9", content: null }),
    ).toJSON();
    expect(uncached.color).toBe(DANGER_RED);
    expect(uncached.description).toBe("A message was deleted in <#223456789012345678>.");
    expect(fieldValue(uncached, "Text")).toContain("Not available");

    const byMod = formatPlatformEvent(
      event("message.deleted", {
        guild_id: "1",
        member,
        channel,
        message_id: "9",
        content: "spam",
        moderator: { id: "323456789012345678", username: "mod" },
      }),
    ).toJSON();
    expect(fieldValue(byMod, "Deleted by")).toBe("<@323456789012345678>");
    expect(fieldValue(byMod, "Text")).toBe("> spam");
  });

  test("roles changed lists role mentions", () => {
    const embed = formatPlatformEvent(
      event("member.roles_changed", {
        guild_id: "1",
        member,
        added: [{ id: "423456789012345678", name: "Verified" }],
        removed: [],
      }),
    ).toJSON();
    expect(fieldValue(embed, "Added")).toBe("<@&423456789012345678>");
    expect(fieldValue(embed, "Removed")).toBeUndefined();
    expect(fieldValue(embed, "Changed by")).toBe("Unknown");
  });

  test("deleted channels and roles use their name, not a dead mention", () => {
    const deletedChannel = formatPlatformEvent(event("channel.deleted", { guild_id: "1", channel })).toJSON();
    expect(deletedChannel.description).toBe("**#general** was deleted.");
    const deletedRole = formatPlatformEvent(
      event("role.deleted", { guild_id: "1", role: { id: "5", name: "Mods" } }),
    ).toJSON();
    expect(deletedRole.description).toBe("The **Mods** role was deleted.");
  });

  test("tickets: opener as author, dashboard link, source and claimer", () => {
    const ticket = {
      guild_id: "1",
      ticket_id: "t1",
      ticket_number: 12,
      subject: "OBS won't [connect]",
      category: "bug",
      product: "cloud_obs",
      opener: member,
      channel,
      twitch_username: "logtester",
    };

    const opened = formatPlatformEvent(event("ticket.opened", { ...ticket, source: "discord" as const })).toJSON();
    expect(opened.title).toBe("🎫 Ticket opened");
    expect(opened.author?.name).toBe("Alt (@alt)");
    expect(opened.description).toBe("<@123456789012345678> opened ticket #0012 (<#223456789012345678>).");
    expect(fieldValue(opened, "Subject")).toBe("OBS won't [connect]");
    expect(fieldValue(opened, "Product")).toBe("Cloud obs");
    expect(fieldValue(opened, "StreamWizard")).toBe("[logtester](https://twitch.tv/logtester)");

    const staff = { id: "323456789012345678", username: "mod", display_name: "Mod" };
    const claimed = formatPlatformEvent(
      event("ticket.claimed", {
        ...ticket,
        source: "dashboard" as const,
        actor: staff,
        dashboard_url: "https://admin.example/discord/tickets/12",
      }),
    ).toJSON();
    expect(claimed.description).toBe(
      "<@323456789012345678> claimed [ticket #0012](https://admin.example/discord/tickets/12) from the dashboard.",
    );

    const closed = formatPlatformEvent(
      event("ticket.closed", {
        ...ticket,
        source: "discord" as const,
        actor: staff,
        claimer: null,
        duration_seconds: 5400,
        message_count: 17,
      }),
    ).toJSON();
    expect(closed.description).toBe("<@323456789012345678> closed ticket #0012 (<#223456789012345678>).");
    expect(fieldValue(closed, "Claimed by")).toBe("Unclaimed");
    expect(fieldValue(closed, "Open for")).toBe("1h 30m");
    expect(fieldValue(closed, "Messages")).toBe("17");
    expect(fieldValue(closed, "Reason")).toBeUndefined();

    // Nobody clicked Close: the sentence names the cause instead of a person.
    const orphaned = formatPlatformEvent(
      event("ticket.closed", {
        ...ticket,
        source: "discord" as const,
        actor: null,
        close_code: "channel_deleted",
        dashboard_url: "https://admin.example/discord/tickets/12",
      }),
    ).toJSON();
    expect(orphaned.description).toBe(
      "[Ticket #0012](https://admin.example/discord/tickets/12) was closed because its channel was deleted.",
    );

    const withReason = formatPlatformEvent(
      event("ticket.closed", { ...ticket, source: "discord" as const, actor: staff, close_reason: "Fixed in v2" }),
    ).toJSON();
    expect(fieldValue(withReason, "Reason")).toBe("Fixed in v2");

    const replied = formatPlatformEvent(
      event("ticket.replied", { ...ticket, source: "dashboard" as const, author_name: "Jochem" }),
    ).toJSON();
    expect(replied.description).toBe("**Jochem** replied to ticket #0012 (<#223456789012345678>) from the dashboard.");
  });

  test("tickets: close request steps read as sentences", () => {
    const ticket = {
      guild_id: "1",
      ticket_id: "t1",
      ticket_number: 12,
      subject: "Help",
      category: "bug",
      opener: member,
      channel,
      source: "discord" as const,
    };
    const staff = { id: "323456789012345678", username: "mod", display_name: "Mod" };
    const asked = formatPlatformEvent(event("ticket.updated", { ...ticket, actor: member, change: "close_requested" })).toJSON();
    expect(asked.description).toBe("<@123456789012345678> asked to close ticket #0012 (<#223456789012345678>).");
    const rejected = formatPlatformEvent(
      event("ticket.updated", { ...ticket, actor: staff, change: "close_request_rejected", target: member, source: "dashboard" as const }),
    ).toJSON();
    expect(rejected.description).toBe(
      "<@323456789012345678> kept ticket #0012 (<#223456789012345678>) open after <@123456789012345678> asked to close it from the dashboard.",
    );
    const expired = formatPlatformEvent(event("ticket.updated", { ...ticket, actor: null, change: "close_request_expired", source: "system" as const })).toJSON();
    expect(expired.description).toBe("Nobody answered the request to close ticket #0012 (<#223456789012345678>) in time; it stays open.");
  });

  test("tickets: a rating shows stars and the comment as a quote", () => {
    const ticket = { guild_id: "1", ticket_id: "t1", ticket_number: 12, subject: "Help", category: "bug", opener: member, channel, source: "discord" as const };
    const rated = formatPlatformEvent(event("ticket.feedback", { ...ticket, rating: 4, comment: "Quick and friendly" })).toJSON();
    expect(rated.title).toBe("⭐ Ticket rated by the opener");
    expect(rated.description).toBe("<@123456789012345678> rated ticket #0012 (<#223456789012345678>) ★★★★☆ (4/5).");
    expect(fieldValue(rated, "Comment")).toBe("> Quick and friendly");
    const bare = formatPlatformEvent(event("ticket.feedback", { ...ticket, rating: 5 })).toJSON();
    expect(fieldValue(bare, "Comment")).toBeUndefined();
    const blank = formatPlatformEvent(event("ticket.feedback", { ...ticket, rating: 5, comment: "  " })).toJSON();
    expect(fieldValue(blank, "Comment")).toBeUndefined();
  });

  test("bulk delete shows cached lines in a code block without breaking it", () => {
    const embed = formatPlatformEvent(
      event("message.bulk_deleted", { guild_id: "1", channel, count: 3, lines: ["a: hi", "b: ```oops```"] }),
    ).toJSON();
    expect(embed.description).toContain("3 messages were deleted in <#223456789012345678>.");
    expect(embed.description?.match(/```/g)?.length).toBe(2);
  });
});
