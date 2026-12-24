import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { dispatchNotifications, resolveRoute, type EnvRoute } from "./notify";
import type { AlertNotification } from "./types";

const notification: AlertNotification = {
  kind: "fired",
  ruleId: "probe.node_unreachable",
  ruleTitle: "Node unreachable",
  entityId: "obs-node:obs-node-1",
  env: "staging",
  severity: "warn",
  message: "Probe obs-node:obs-node-1 failed: 502",
  firedAt: new Date().toISOString(),
};
const failedEntry = { ruleId: "probe.node_unreachable", entityId: "obs-node:obs-node-1" };

describe("dispatchNotifications without a working channel", () => {
  test("open gate with no configured channel is reported as failed, not skipped", async () => {
    // The staging default route when ALERT_DISCORD_CHANNEL_ID is unset:
    // Discord gate open at warn, but no address to deliver to.
    const route: EnvRoute = {
      discordId: undefined,
      discordTarget: "channel",
      discordSeverity: "warn",
      telegramChatId: undefined,
      telegramSeverity: "off",
    };
    const { failed } = await dispatchNotifications([notification], route);
    expect(failed).toEqual([failedEntry]);
  });

  test("deliberately closed gates (dev default) still skip silently", async () => {
    const route = resolveRoute("dev");
    const { failed } = await dispatchNotifications([notification], route);
    expect(failed).toEqual([]);
  });
});

describe("dispatchNotifications to Discord and Telegram", () => {
  const prodRoute: EnvRoute = {
    discordId: "chan-1",
    discordTarget: "channel",
    discordSeverity: "warn",
    telegramChatId: "chat-1",
    telegramSeverity: "crit",
  };
  const warn: AlertNotification = { ...notification, env: "prod" };
  const crit: AlertNotification = { ...warn, severity: "crit" };

  const savedEnv = { discord: process.env.DISCORD_BOT_TOKEN, telegram: process.env.TELEGRAM_BOT_TOKEN };
  const restoreEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };

  let requests: { channel: "discord" | "telegram"; path: string }[] = [];
  /** Answers per channel, used in order; ok once they run out. */
  let answers: Record<"discord" | "telegram", (() => Response)[]>;
  const sentTo = (channel: "discord" | "telegram") => requests.filter((r) => r.channel === channel).length;
  const serverError = () => new Response("down", { status: 503 });

  beforeEach(() => {
    process.env.DISCORD_BOT_TOKEN = "test-token";
    process.env.TELEGRAM_BOT_TOKEN = "test-token";
    requests = [];
    answers = { discord: [], telegram: [] };
    const fakeFetch = async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const channel = url.hostname === "discord.com" ? "discord" : "telegram";
      requests.push({ channel, path: url.pathname });
      return answers[channel].shift()?.() ?? Response.json({ id: "opened-1" });
    };
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(fakeFetch, { preconnect: () => {} }));
    // The waits between attempts pass at once.
    const immediate = (fn: () => void) => setImmediate(fn);
    spyOn(globalThis, "setTimeout").mockImplementation(Object.assign(immediate, setTimeout) as unknown as typeof setTimeout);
  });
  afterEach(() => {
    mock.restore();
    restoreEnv("DISCORD_BOT_TOKEN", savedEnv.discord);
    restoreEnv("TELEGRAM_BOT_TOKEN", savedEnv.telegram);
  });

  test("a prod crit goes to both channels, a prod warn only to Discord", async () => {
    expect(await dispatchNotifications([crit], prodRoute)).toEqual({ failed: [] });
    expect(requests.map((r) => r.channel).sort()).toEqual(["discord", "telegram"]);

    requests = [];
    expect(await dispatchNotifications([warn], prodRoute)).toEqual({ failed: [] });
    expect(requests).toEqual([{ channel: "discord", path: "/api/v10/channels/chan-1/messages" }]);
  });

  test("a DM target opens a direct message with that user first", async () => {
    await dispatchNotifications([warn], { ...prodRoute, discordId: "user-1", discordTarget: "dm" });
    expect(requests.map((r) => r.path)).toEqual([
      "/api/v10/users/@me/channels",
      "/api/v10/channels/opened-1/messages",
    ]);
  });

  test("a rate-limited send is tried again", async () => {
    answers.discord = [() => Response.json({ retry_after: 0.5 }, { status: 429 })];
    expect(await dispatchNotifications([warn], prodRoute)).toEqual({ failed: [] });
    expect(sentTo("discord")).toBe(2);
  });

  test("one working channel counts as delivered", async () => {
    answers.telegram = [serverError, serverError, serverError];
    expect(await dispatchNotifications([crit], prodRoute)).toEqual({ failed: [] });
    expect(sentTo("telegram")).toBe(3);
  });

  test("failing on every channel is reported as failed", async () => {
    answers.discord = [serverError, serverError, serverError];
    answers.telegram = [serverError, serverError, serverError];
    expect(await dispatchNotifications([crit], prodRoute)).toEqual({ failed: [failedEntry] });
  });

  test("a message sent again gets one attempt per pass", async () => {
    answers.discord = [serverError];
    expect(await dispatchNotifications([{ ...warn, resend: true }], prodRoute)).toEqual({ failed: [failedEntry] });
    expect(sentTo("discord")).toBe(1);
  });

  describe("while Discord hangs", () => {
    const start = Date.parse("2026-08-16T12:00:00Z");
    const CALL_LIMIT_MS = 10_000;
    const many = (n: AlertNotification) => Array.from({ length: 10 }, (_, i) => ({ ...n, entityId: `node-${i}` }));

    beforeEach(() => {
      setSystemTime(start);
      // Each call ends at its own time limit, without an answer.
      answers.discord = Array.from({ length: 100 }, () => () => {
        setSystemTime(Date.now() + CALL_LIMIT_MS);
        throw new DOMException("The operation timed out.", "TimeoutError");
      });
    });
    afterEach(() => {
      setSystemTime();
    });

    test("a pass stops sending after its time is up, and the rest stays owed", async () => {
      const { failed } = await dispatchNotifications(many(warn), prodRoute);
      expect(Date.now() - start).toBeLessThanOrEqual(45_000 + CALL_LIMIT_MS);
      expect(failed.map((f) => f.entityId)).toEqual(many(warn).map((n) => n.entityId));
    });

    test("Telegram still gets every message", async () => {
      expect(await dispatchNotifications(many(crit), prodRoute)).toEqual({ failed: [] });
      expect(sentTo("telegram")).toBe(10);
    });
  });

  test("says what it is about to send before the first message, and each delivery after it", async () => {
    const steps: string[] = [];
    answers.discord = [serverError, serverError, serverError];
    await dispatchNotifications([warn, { ...warn, entityId: "node-2" }], prodRoute, {
      beforeSending: async () => void steps.push(`before (${requests.length} sent)`),
      onDelivered: async (n) => void steps.push(n.entityId),
    });
    expect(steps).toEqual(["before (0 sent)", "node-2"]);
  });

  test("a closed gate is not a delivery", async () => {
    const steps: string[] = [];
    const quiet: EnvRoute = { ...prodRoute, discordSeverity: "off" };
    await dispatchNotifications([warn], quiet, {
      beforeSending: async () => void steps.push("before"),
      onDelivered: async (n) => void steps.push(n.entityId),
    });
    expect(steps).toEqual([]);
  });
});
