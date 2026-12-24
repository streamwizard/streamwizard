import { describe, expect, it } from "bun:test";
import {
  ALERT_AMOUNT_LABELS,
  ALERT_DEFAULT_ON_EVENTS,
  ALERT_EVENT_CATEGORIES,
  ALERT_EVENT_LABELS,
  ALERT_EVENT_SUBSCRIPTION_TYPES,
  ALERT_EVENT_TYPES,
  ALERT_EVENT_TWITCH_FEATURES,
  ALERT_NAME_LABELS,
  ALERT_MAX_HOLD_MS,
  ALERT_MEDIA_END_GRACE_MS,
  ALERT_MIN_HOLD_MS,
  DEFAULT_ALERT_VARIANT_TITLES,
  alertInstanceFromSocketMessage,
  alertLiveLook,
  alertMediaOutAtMs,
  alertSkipReason,
  alertTimeline,
  alertTokensForEvent,
  alertVariationParameters,
  alertVariationOperators,
  alertVariationSummary,
  createAlertVariation,
  pickAlertVariation,
  ALERT_VARIATION_EVENTS,
  type AlertInstance,
  type AlertVariation,
  type AlertVariationCondition,
  applyAlertLookToAll,
  buildTestAlertSocketMessage,
  clampAlertOutAtMs,
  createDefaultAlertVariantConfig,
  createDefaultAlertWidgetConfig,
  normalizeAlertWidgetConfig,
  renderAlertTemplate,
  truncateAlertName,
  type AlertEventType,
} from "./alert-widget-config";
import {
  ALERT_LOOK_KEYS,
  migrateAlertAnimationIn,
  migrateAlertAnimationOut,
  alertPresentationOf,
  ALERT_PRESENTATION_KEYS,
} from "./alert-presentation";
import { buildWidgetTestEvent } from "@repo/schemas/widgets/test-events";
import {
  ALERT_ENTER_ANIMATIONS,
  ALERT_EXIT_ANIMATIONS,
  ALERT_HIGHLIGHT_ANIMATIONS,
  alertEffectKeyframes,
  alertEffectStyle,
} from "./alert-animations";
import { alertWidgetItemConfigSchema } from "../../../../overlay-schemas";

/** A `channel.chat.notification` payload with one notice block populated. */
function notice(
  noticeType: string,
  blocks: Record<string, unknown> = {},
  extra: Record<string, unknown> = {}
) {
  return {
    type: "channel.chat.notification",
    payload: {
      chatter_user_name: "toastcrumb",
      chatter_is_anonymous: false,
      notice_type: noticeType,
      message: { text: "hello", fragments: [] },
      ...blocks,
      ...extra,
    },
  };
}

describe("alert event tables", () => {
  // Adding an event means touching five tables. Miss one and the editor renders
  // `undefined` at a streamer rather than failing anywhere a developer looks.
  for (const event of ALERT_EVENT_TYPES) {
    it(`${event} is described in every table`, () => {
      expect(ALERT_EVENT_LABELS[event]).toBeTruthy();
      expect(ALERT_NAME_LABELS[event]).toBeTruthy();
      expect(DEFAULT_ALERT_VARIANT_TITLES[event]).toBeTruthy();
      expect(ALERT_EVENT_SUBSCRIPTION_TYPES[event]?.type).toBeTruthy();
      expect(event in ALERT_AMOUNT_LABELS).toBe(true);
    });
  }

  it("has no event in two categories", () => {
    const flat = ALERT_EVENT_CATEGORIES.flatMap((c) => c.events);
    expect(new Set(flat).size).toBe(flat.length);
  });

  it("only uses {amount} in a default title when the event carries one", () => {
    for (const event of ALERT_EVENT_TYPES) {
      if (DEFAULT_ALERT_VARIANT_TITLES[event].includes("{amount}")) {
        expect(ALERT_AMOUNT_LABELS[event]).toBeTruthy();
      }
    }
  });
});

describe("test alerts round-trip", () => {
  /*
   * The strongest guard on the whole feature: every Test button in the editor
   * must produce an event the widget maps back to the alert the streamer
   * pressed. A wrong variant name or a fixture whose notice_type drifted shows
   * up here instead of as a dead Test button.
   */
  for (const event of ALERT_EVENT_TYPES) {
    it(`${event} test fixture maps back to ${event}`, () => {
      const msg = buildTestAlertSocketMessage(event);
      const alert = alertInstanceFromSocketMessage(msg);
      expect(alert?.event).toBe(event);
    });
  }
});

describe("dedupe: the chat notice is the single source", () => {
  // These five arrive twice -- once on their own subscription, once as a chat
  // notice. The dedicated one is dropped so one celebration is one alert.
  const DOUBLED = [
    "channel.subscribe",
    "channel.subscription.message",
    "channel.subscription.gift",
    "channel.raid",
  ];

  for (const type of DOUBLED) {
    it(`${type} does not fire an alert`, () => {
      expect(alertInstanceFromSocketMessage({ type, payload: {} })).toBeNull();
    });
  }

  it("skips the per-recipient notices inside a gift bomb", () => {
    // A 100-sub bomb sends one community_sub_gift plus 100 sub_gift notices.
    const inBomb = alertInstanceFromSocketMessage(
      notice("sub_gift", {
        sub_gift: { cumulative_total: 12, community_gift_id: "bomb-1" },
      })
    );
    expect(inBomb).toBeNull();

    const lone = alertInstanceFromSocketMessage(
      notice("sub_gift", { sub_gift: { cumulative_total: 12, community_gift_id: null } })
    );
    expect(lone?.event).toBe("gift_sub");
  });

  it("ignores notices relayed from another channel's shared chat", () => {
    expect(alertInstanceFromSocketMessage(notice("shared_chat_sub"))).toBeNull();
    expect(
      alertInstanceFromSocketMessage(notice("sub", {}, { is_source_only: true }))
    ).toBeNull();
  });

  it("ignores unraid and notice types it has never heard of", () => {
    expect(alertInstanceFromSocketMessage(notice("unraid"))).toBeNull();
    expect(alertInstanceFromSocketMessage(notice("unknown"))).toBeNull();
    expect(alertInstanceFromSocketMessage(notice("something_new_2027"))).toBeNull();
  });

  it("holds when the demo bar sends a raw message instead of an alert type", () => {
    // The demo bar fires whatever the picker holds down the same local path as
    // the inspector's Test button. Its "Sub" button is wired to the chat notice
    // for exactly this reason -- the dedicated subscription still drops.
    const { type, variant } = ALERT_EVENT_SUBSCRIPTION_TYPES.sub;
    expect(
      alertInstanceFromSocketMessage(buildWidgetTestEvent(type, undefined, variant))?.event
    ).toBe("sub");
    expect(
      alertInstanceFromSocketMessage(buildWidgetTestEvent("channel.subscribe"))
    ).toBeNull();
  });

  it("still fires follow and cheer from their own subscriptions", () => {
    expect(
      alertInstanceFromSocketMessage({
        type: "channel.follow",
        payload: { user_name: "pixelgremlin" },
      })?.event
    ).toBe("follow");
    expect(
      alertInstanceFromSocketMessage({
        type: "channel.cheer",
        payload: { user_name: "sandwichlord", bits: 500, message: "hi" },
      })?.amount
    ).toBe(500);
  });
});

describe("one celebration, one alert", () => {
  /*
   * The end-to-end check on the dedupe rules. Every message below really does
   * arrive at the widget -- the bot forwards every conduit event to the room
   * with no server-side filtering -- so counting the alerts a whole sequence
   * produces is the only honest test of "does a gift bomb fire once".
   */
  const fired = (msgs: { type: string; payload: unknown }[]) =>
    msgs.map(alertInstanceFromSocketMessage).filter((a) => a !== null);

  it("fires once for a 5-sub gift bomb, not twelve times", () => {
    const bombId = "bomb-1";
    const alerts = fired([
      // The dedicated subscription, carrying the whole bomb.
      { type: "channel.subscription.gift", payload: { user_name: "sandwichlord", total: 5 } },
      // The bomb's own notice.
      notice("community_sub_gift", { community_sub_gift: { id: bombId, total: 5 } }),
      // One notice per recipient, each tagged with the bomb id.
      ...Array.from({ length: 5 }, (_, i) =>
        notice("sub_gift", {
          sub_gift: { community_gift_id: bombId, recipient_user_name: `viewer${i}` },
        })
      ),
      // And a dedicated subscribe per recipient.
      ...Array.from({ length: 5 }, () => ({
        type: "channel.subscribe",
        payload: { user_name: "viewer", is_gift: true },
      })),
    ]);

    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.event).toBe("community_gift");
    expect(alerts[0]!.amount).toBe(5);
  });

  it("fires once for a single gift sub", () => {
    const alerts = fired([
      { type: "channel.subscription.gift", payload: { user_name: "toastcrumb", total: 1 } },
      notice("sub_gift", {
        sub_gift: { community_gift_id: null, recipient_user_name: "ninetoad", cumulative_total: 12 },
      }),
      { type: "channel.subscribe", payload: { user_name: "ninetoad", is_gift: true } },
    ]);

    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.event).toBe("gift_sub");
  });

  it("fires once for a plain sub, a resub and a raid", () => {
    expect(
      fired([
        { type: "channel.subscribe", payload: { user_name: "pixelgremlin", is_gift: false } },
        notice("sub", { sub: { sub_plan: "1000", is_gift: false } }),
      ])
    ).toHaveLength(1);

    expect(
      fired([
        {
          type: "channel.subscription.message",
          payload: { user_name: "sandwichlord", cumulative_months: 6 },
        },
        notice("resub", { resub: { cumulative_months: 6 } }),
      ])
    ).toHaveLength(1);

    expect(
      fired([
        { type: "channel.raid", payload: { from_broadcaster_user_name: "ModMothra", viewers: 42 } },
        notice("raid", { raid: { user_name: "ModMothra", viewer_count: 42 } }),
      ])
    ).toHaveLength(1);
  });

  it("stays silent through a shared chat session's relayed subs", () => {
    expect(
      fired([
        notice("shared_chat_sub", {}),
        notice("shared_chat_community_sub_gift", {}),
        notice("sub", { sub: { sub_plan: "1000" } }, { is_source_only: true }),
      ])
    ).toHaveLength(0);
  });
});

describe("notice payloads", () => {
  it("reads the resub month count and what the viewer typed", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("resub", { resub: { cumulative_months: 6 } })
    );
    expect(alert?.event).toBe("resub");
    expect(alert?.amount).toBe(6);
    expect(alert?.message).toBe("hello");
  });

  it("reads a gift bomb's size", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("community_sub_gift", { community_sub_gift: { total: 5 } })
    );
    expect(alert?.event).toBe("community_gift");
    expect(alert?.amount).toBe(5);
  });

  it("counts a watch streak in streams", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("watch_streak", { watch_streak: { consecutive_months: 25 } })
    );
    expect(alert?.amount).toBe(25);
  });

  it("takes the raider and viewer count off the notice's raid block", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("raid", { raid: { user_name: "ModMothra", viewer_count: 42 } })
    );
    expect(alert?.name).toBe("ModMothra");
    expect(alert?.amount).toBe(42);
  });

  it("formats a charity donation as money, and still compares as a number", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("charity_donation", {
        charity_donation: {
          charity_name: "Cats With Hats",
          amount: { value: 2500, decimal_places: 2, currency: "USD" },
        },
      })
    );
    // The threshold check runs on `amount`, so it has to be the real number.
    expect(alert?.amount).toBe(25);
    expect(alert?.amountText).toContain("25");
    expect(alert?.detail).toBe("Cats With Hats");
    expect(renderAlertTemplate("{name} gave {amount} to {charity}!", alert!)).toBe(
      `toastcrumb gave ${alert!.amountText} to Cats With Hats!`
    );
  });

  it("names the original gifter, and says so when they were anonymous", () => {
    const named = alertInstanceFromSocketMessage(
      notice("pay_it_forward", {
        pay_it_forward: { gifter_is_anonymous: false, gifter_user_name: "sandwichlord" },
      })
    );
    expect(named?.gifter).toBe("sandwichlord");

    const anon = alertInstanceFromSocketMessage(
      notice("pay_it_forward", {
        pay_it_forward: { gifter_is_anonymous: true, gifter_user_name: null },
      })
    );
    expect(anon?.gifter).toBe("an anonymous gifter");
    expect(renderAlertTemplate("paying {gifter}'s sub forward", anon!)).toBe(
      "paying an anonymous gifter's sub forward"
    );
  });
});

describe("alerts behind an extra Twitch permission", () => {
  const ban = (extra: Record<string, unknown>) =>
    alertInstanceFromSocketMessage({
      type: "channel.ban",
      payload: {
        user_name: "TrollBot", user_login: "trollbot", moderator_user_name: "ninetoad",
        reason: "spam", banned_at: "2026-10-27T12:00:00Z", ...extra,
      },
    });

  it("tells a ban from a timeout, and times the timeout", () => {
    const banned = ban({ is_permanent: true, ends_at: null });
    expect(banned?.event).toBe("ban");
    expect(banned?.name).toBe("TrollBot");
    expect(banned?.message).toBe("spam");
    expect(renderAlertTemplate("{name} by {moderator}", banned!)).toBe("TrollBot by ninetoad");

    const timedOut = ban({ is_permanent: false, ends_at: "2026-10-27T12:10:00Z" });
    expect(timedOut?.event).toBe("timeout");
    expect(timedOut?.amount).toBe(600);
    // A timeout without a readable end still fires, just without a length.
    expect(ban({ is_permanent: false, ends_at: null })?.amount).toBe(0);
  });

  it("names the new VIP and the new mod", () => {
    const vip = alertInstanceFromSocketMessage({ type: "channel.vip.add", payload: { user_name: "Toast", user_login: "toast" } });
    expect(vip).toMatchObject({ event: "vip_added", name: "Toast", login: "toast" });
    const mod = alertInstanceFromSocketMessage({ type: "channel.moderator.add", payload: { user_name: "Nine", user_login: "nine" } });
    expect(mod).toMatchObject({ event: "mod_added", name: "Nine", login: "nine" });
  });

  it("only these ask for a permission, and none of them start on", () => {
    expect(ALERT_EVENT_TWITCH_FEATURES).toEqual({
      ban: "alert_bans",
      timeout: "alert_bans",
      vip_added: "alert_vips",
      mod_added: "alert_mods",
    });
    for (const event of ["ban", "timeout", "vip_added", "mod_added", "prediction_start", "prediction_result", "goal_achieved"] as const) {
      expect(ALERT_DEFAULT_ON_EVENTS).not.toContain(event);
    }
  });
});

describe("prediction and goal alerts", () => {
  it("opens a prediction on its question", () => {
    const alert = alertInstanceFromSocketMessage({ type: "channel.prediction.begin", payload: { title: "Clutch or throw?" } });
    expect(alert).toMatchObject({ event: "prediction_start", name: "Clutch or throw?" });
  });

  it("names the winning outcome and its points, and skips a canceled prediction", () => {
    const outcomes = [
      { id: "1", title: "Clutch", channel_points: 15000 },
      { id: "2", title: "Throw", channel_points: 9000 },
    ];
    const won = alertInstanceFromSocketMessage({
      type: "channel.prediction.end",
      payload: { status: "resolved", winning_outcome_id: "2", outcomes },
    });
    expect(won).toMatchObject({ event: "prediction_result", name: "Throw", amount: 9000 });
    expect(
      alertInstanceFromSocketMessage({ type: "channel.prediction.end", payload: { status: "canceled", winning_outcome_id: "", outcomes } })
    ).toBeNull();
  });

  it("fires on a goal that was hit, not one that ran out", () => {
    const hit = alertInstanceFromSocketMessage({
      type: "channel.goal.end",
      payload: { type: "subscription_count", description: "Road to 250", target_amount: 250, is_achieved: true },
    });
    expect(hit).toMatchObject({ event: "goal_achieved", name: "Road to 250", amount: 250 });
    const unnamed = alertInstanceFromSocketMessage({
      type: "channel.goal.end",
      payload: { type: "follower", description: "", target_amount: 100, is_achieved: true },
    });
    expect(unnamed?.name).toBe("Follower goal");
    expect(
      alertInstanceFromSocketMessage({ type: "channel.goal.end", payload: { type: "follow", target_amount: 100, is_achieved: false } })
    ).toBeNull();
  });
});

describe("dedicated subscriptions the alert box still owns", () => {
  it("reads a redemption's reward and cost", () => {
    const alert = alertInstanceFromSocketMessage({
      type: "channel.channel_points_custom_reward_redemption.add",
      payload: {
        user_name: "ninetoad",
        user_input: "glug glug",
        reward: { title: "Hydrate", cost: 500 },
      },
    });
    expect(alert?.event).toBe("redemption");
    expect(alert?.amount).toBe(500);
    expect(alert?.detail).toBe("Hydrate");
    expect(renderAlertTemplate("{name} redeemed {reward}!", alert!)).toBe(
      "ninetoad redeemed Hydrate!"
    );
  });

  it("reads the ad break duration, typed or stringly", () => {
    // Real payloads carry an integer (verified against logged ad breaks and
    // the Twitch CLI), but the schema claimed string for years -- so accept
    // both rather than render "Ads for 0 seconds" if it ever comes back.
    for (const duration of [60, "60"]) {
      const alert = alertInstanceFromSocketMessage({
        type: "channel.ad_break.begin",
        payload: { broadcaster_user_name: "Broadcaster", duration_seconds: duration },
      });
      expect(alert?.amount).toBe(60);
    }
  });

  it("credits the top contributor on a hype train, or the crowd", () => {
    const withTop = alertInstanceFromSocketMessage({
      type: "channel.hype_train.end",
      payload: { level: 4, top_contributions: [{ user_name: "toastcrumb" }] },
    });
    expect(withTop?.name).toBe("toastcrumb");
    expect(withTop?.amount).toBe(4);

    const empty = alertInstanceFromSocketMessage({
      type: "channel.hype_train.begin",
      payload: { level: 1, top_contributions: [] },
    });
    expect(empty?.name).toBe("Chat");
  });

  it("announces the winning poll choice, and stays quiet on a cancelled poll", () => {
    const choices = [
      { title: "Hard socks", votes: 140 },
      { title: "Absolutely not", votes: 62 },
    ];
    const won = alertInstanceFromSocketMessage({
      type: "channel.poll.end",
      payload: { status: "completed", choices },
    });
    expect(won?.name).toBe("Hard socks");
    expect(won?.amount).toBe(140);

    expect(
      alertInstanceFromSocketMessage({
        type: "channel.poll.end",
        payload: { status: "terminated", choices },
      })
    ).toBeNull();
  });
});

describe("defaults", () => {
  it("ships only the alerts every other provider ships as standard", () => {
    const cfg = createDefaultAlertWidgetConfig();
    for (const event of ALERT_EVENT_TYPES) {
      expect(cfg.variants[event].enabled).toBe(ALERT_DEFAULT_ON_EVENTS.includes(event));
    }
  });

  it("holds every alert for its own set time until asked otherwise", () => {
    const cfg = createDefaultAlertWidgetConfig();
    for (const event of ALERT_EVENT_TYPES) {
      expect(cfg.variants[event].durationMode).toBe("fixed");
    }
  });

  it("keeps the six the widget already fired switched on", () => {
    for (const event of ["follow", "sub", "resub", "gift_sub", "cheer", "raid"] as const) {
      expect(ALERT_DEFAULT_ON_EVENTS).toContain(event);
    }
    // Gift bombs fired before too, as part of the old gift_sub alert.
    expect(ALERT_DEFAULT_ON_EVENTS).toContain("community_gift");
  });
});

describe("the gate a test alert still has to clear", () => {
  const cheer = alertInstanceFromSocketMessage({
    type: "channel.cheer",
    payload: { user_name: "sandwichlord", bits: 100, message: "hi" },
  })!;

  it("lets a live variant through", () => {
    expect(alertSkipReason(cheer, createDefaultAlertVariantConfig("cheer"))).toBeNull();
  });

  it("names a switched-off variant so the editor can say why nothing played", () => {
    const off = { ...createDefaultAlertVariantConfig("cheer"), enabled: false };
    expect(alertSkipReason(cheer, off)).toBe("disabled");
  });

  it("names a minimum the test didn't reach", () => {
    const gated = { ...createDefaultAlertVariantConfig("cheer"), minAmount: 500 };
    expect(alertSkipReason(cheer, gated)).toBe("below-minimum");

    // The boundary is inclusive: a 100-bit cheer clears a 100-bit minimum.
    expect(
      alertSkipReason(cheer, { ...createDefaultAlertVariantConfig("cheer"), minAmount: 100 })
    ).toBeNull();
  });

  it("reports the switch before the minimum -- fixing the switch comes first", () => {
    const both = {
      ...createDefaultAlertVariantConfig("cheer"),
      enabled: false,
      minAmount: 500,
    };
    expect(alertSkipReason(cheer, both)).toBe("disabled");
  });
});

describe("config migration", () => {
  it("defaults every new event on a config saved before they existed", () => {
    const cfg = normalizeAlertWidgetConfig({
      gapSeconds: 2,
      masterVolume: 0.5,
      variants: { follow: { enabled: false } },
    });
    for (const event of ALERT_EVENT_TYPES) {
      expect(cfg.variants[event]).toBeDefined();
    }
    expect(cfg.variants.follow.enabled).toBe(false);
    expect(cfg.gapSeconds).toBe(2);
  });

  it("does not switch on a single new alert when an old config is loaded", () => {
    // The upgrade guarantee: a streamer who saved this config before any of
    // these events existed must not find ad breaks and polls on their overlay.
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        follow: { enabled: true },
        sub: { enabled: true },
        resub: { enabled: true },
        gift_sub: { enabled: true },
        cheer: { enabled: true },
        raid: { enabled: true },
      },
    });
    for (const event of ALERT_EVENT_TYPES) {
      if (event === "community_gift") continue; // inherits the old gift_sub
      const wasConfigured = ["follow", "sub", "resub", "gift_sub", "cheer", "raid"].includes(
        event
      );
      expect(cfg.variants[event].enabled).toBe(wasConfigured);
    }
  });

  it("carries a disabled gift_sub's off state onto gift bombs", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { gift_sub: { enabled: false } },
    });
    expect(cfg.variants.community_gift.enabled).toBe(false);
  });

  it("hands a saved gift_sub's bomb setup to the new gift bomb alert", () => {
    // gift_sub used to BE the gift bomb, so the media and wording a streamer
    // picked belong to community_gift now.
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        gift_sub: {
          enabled: true,
          mediaUrl: "https://cdn.example/gift-bomb.webm",
          mediaKind: "video",
          titleTemplate: "{name} gifted {amount} subs!",
        },
      },
    });
    expect(cfg.variants.community_gift.mediaUrl).toBe("https://cdn.example/gift-bomb.webm");
    expect(cfg.variants.community_gift.titleTemplate).toBe("{name} gifted {amount} subs!");
    // ...and the single-gift alert goes back to wording that is true of it.
    expect(cfg.variants.gift_sub.titleTemplate).toBe(DEFAULT_ALERT_VARIANT_TITLES.gift_sub);
  });

  it("leaves a hand-written gift_sub title alone", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { gift_sub: { titleTemplate: "{name} is generous!" } },
    });
    expect(cfg.variants.gift_sub.titleTemplate).toBe("{name} is generous!");
  });

  it("leaves alerts saved before video matching existed on a set time", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        follow: { mediaUrl: "https://cdn.example/pop.webm", mediaKind: "video" },
      },
    });
    expect(cfg.variants.follow.durationMode).toBe("fixed");
  });

  it("keeps a saved video-matched alert matched", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        follow: {
          mediaUrl: "https://cdn.example/pop.webm",
          mediaKind: "video",
          durationMode: "media",
        },
      },
    });
    expect(cfg.variants.follow.durationMode).toBe("media");
  });

  it("falls back to a set time when the saved mode is junk", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { follow: { durationMode: "as-long-as-it-takes" } },
    });
    expect(cfg.variants.follow.durationMode).toBe("fixed");
  });

  it("keeps a config that already has both alerts", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        gift_sub: { titleTemplate: "{name} gifted {amount} subs!" },
        community_gift: { titleTemplate: "bomb!" },
      },
    });
    expect(cfg.variants.community_gift.titleTemplate).toBe("bomb!");
    expect(cfg.variants.gift_sub.titleTemplate).toBe("{name} gifted {amount} subs!");
  });
});

describe("alert type coverage", () => {
  it("configures 30 alerts", () => {
    // The 29 in the public catalog, plus timeout, which the catalog folds
    // into its ban demo.
    expect(ALERT_EVENT_TYPES.length).toBe(30);
  });

  it("still ships the six the widget started with", () => {
    const original: AlertEventType[] = ["follow", "sub", "resub", "gift_sub", "cheer", "raid"];
    for (const event of original) {
      expect(ALERT_EVENT_TYPES).toContain(event);
    }
  });
});

describe("the queue limit", () => {
  it("lets 50 alerts wait unless told otherwise", () => {
    expect(createDefaultAlertWidgetConfig().maxQueue).toBe(50);
    // A box saved before the limit existed gets the default, not zero.
    expect(normalizeAlertWidgetConfig({ gapSeconds: 2, variants: {} }).maxQueue).toBe(50);
  });

  it("keeps a saved limit and pulls a junk one back in range", () => {
    expect(normalizeAlertWidgetConfig({ maxQueue: 20 }).maxQueue).toBe(20);
    expect(normalizeAlertWidgetConfig({ maxQueue: 0 }).maxQueue).toBe(1);
    expect(normalizeAlertWidgetConfig({ maxQueue: 99_999 }).maxQueue).toBe(200);
    expect(normalizeAlertWidgetConfig({ maxQueue: "lots" }).maxQueue).toBe(50);
  });

  it("is not stripped by the save schema", () => {
    const saved = alertWidgetItemConfigSchema.parse({
      ...createDefaultAlertWidgetConfig(),
      maxQueue: 20,
    });
    expect(saved.maxQueue).toBe(20);
  });
});

describe("video sound", () => {
  const video = { mediaUrl: "https://cdn.test/a.webm", mediaKind: "video" };

  it("plays at its own volume on a new alert", () => {
    expect(createDefaultAlertVariantConfig("follow").videoVolume).toBe(0.8);
  });

  it("stays muted on a saved alert that also had a sound file", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { follow: { ...video, soundUrl: "https://cdn.test/a.mp3", volume: 0.6 } },
    });
    expect(cfg.variants.follow.videoVolume).toBe(0);
    expect(cfg.variants.follow.volume).toBe(0.6);
  });

  it("keeps the old shared volume on a saved alert with only a video", () => {
    const cfg = normalizeAlertWidgetConfig({ variants: { follow: { ...video, volume: 0.6 } } });
    expect(cfg.variants.follow.videoVolume).toBe(0.6);
  });

  it("keeps a saved video volume, sound file or not", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { follow: { ...video, soundUrl: "https://cdn.test/a.mp3", videoVolume: 0.4 } },
    });
    expect(cfg.variants.follow.videoVolume).toBe(0.4);
    expect(normalizeAlertWidgetConfig({ variants: { follow: { videoVolume: 7 } } }).variants.follow.videoVolume).toBe(1);
  });

  it("migrates a variation saved before it the same way", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: {
        cheer: {
          variations: [{ id: "v1", settings: { ...video, soundUrl: "https://cdn.test/a.mp3" } }],
        },
      },
    });
    expect(cfg.variants.cheer.variations[0]?.settings.videoVolume).toBe(0);
  });

  it("is not stripped by the save schema", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.follow.videoVolume = 0.3;
    const saved = alertWidgetItemConfigSchema.parse(cfg);
    expect(normalizeAlertWidgetConfig(saved).variants.follow.videoVolume).toBe(0.3);
  });
});

describe("long names", () => {
  it("cuts a name past the limit and ends it in an ellipsis", () => {
    const name = "abcdefghijklmnopqrstuvwxy"; // 25, Twitch's most
    expect(truncateAlertName(name, 12)).toBe("abcdefghijkl…");
    expect(truncateAlertName("short", 12)).toBe("short");
    expect(truncateAlertName("exactlytwelv", 12)).toBe("exactlytwelv");
  });

  it("leaves every name whole at 0", () => {
    expect(truncateAlertName("abcdefghijklmnopqrstuvwxy", 0)).toBe("abcdefghijklmnopqrstuvwxy");
  });

  it("never splits an emoji or a CJK character", () => {
    expect(truncateAlertName("🎉🎉🎉🎉", 2)).toBe("🎉🎉…");
    expect(truncateAlertName("配信者の名前", 3)).toBe("配信者…");
  });

  it("has no limit on a new box or one saved before the setting", () => {
    expect(createDefaultAlertWidgetConfig().maxNameLength).toBe(0);
    expect(normalizeAlertWidgetConfig({ gapSeconds: 2, variants: {} }).maxNameLength).toBe(0);
  });

  it("keeps a saved limit inside Twitch's 25", () => {
    expect(normalizeAlertWidgetConfig({ maxNameLength: 12 }).maxNameLength).toBe(12);
    expect(normalizeAlertWidgetConfig({ maxNameLength: 99 }).maxNameLength).toBe(25);
    expect(normalizeAlertWidgetConfig({ maxNameLength: -3 }).maxNameLength).toBe(0);
    expect(normalizeAlertWidgetConfig({ maxNameLength: "x" }).maxNameLength).toBe(0);
  });

  it("is not stripped by the save schema", () => {
    const saved = alertWidgetItemConfigSchema.parse({
      ...createDefaultAlertWidgetConfig(),
      maxNameLength: 12,
    });
    expect(saved.maxNameLength).toBe(12);
  });
});

describe("text spacing", () => {
  it("starts at what the alert box always rendered", () => {
    const v = createDefaultAlertVariantConfig("follow");
    expect([v.lineHeight, v.letterSpacing, v.wordSpacing, v.messageFontScale]).toEqual([1.2, 0, 0, 0.6]);
    // A box saved before these existed reads the same values.
    const saved = normalizeAlertWidgetConfig({ variants: { follow: { fontSize: 40 } } }).variants.follow;
    expect([saved.lineHeight, saved.letterSpacing, saved.wordSpacing, saved.messageFontScale]).toEqual([1.2, 0, 0, 0.6]);
  });

  it("keeps saved values and pulls junk back in range", () => {
    const v = normalizeAlertWidgetConfig({
      variants: { follow: { lineHeight: 1.55, letterSpacing: 2.5, wordSpacing: 99, messageFontScale: "big" } },
    }).variants.follow;
    expect(v.lineHeight).toBe(1.55);
    expect(v.letterSpacing).toBe(2.5);
    expect(v.wordSpacing).toBe(40);
    expect(v.messageFontScale).toBe(0.6);
  });

  it("travels with the look and updates an alert already playing", () => {
    for (const key of ["lineHeight", "letterSpacing", "wordSpacing", "messageFontScale"] as const) {
      expect(ALERT_LOOK_KEYS).toContain(key);
      expect(ALERT_PRESENTATION_KEYS).toContain(key);
    }
    const cfg = createDefaultAlertWidgetConfig();
    const started = { ...cfg.variants.follow };
    cfg.variants.follow.letterSpacing = 3;
    expect(alertLiveLook(cfg, "follow", null, started).letterSpacing).toBe(3);
  });

  it("is not stripped by the save schema", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.follow.lineHeight = 1.5;
    cfg.variants.follow.messageFontScale = 0.8;
    const saved = normalizeAlertWidgetConfig(alertWidgetItemConfigSchema.parse(cfg));
    expect(saved.variants.follow.lineHeight).toBe(1.5);
    expect(saved.variants.follow.messageFontScale).toBe(0.8);
  });
});

describe("custom CSS", () => {
  it("is empty on a new alert and on one saved before it", () => {
    expect(createDefaultAlertVariantConfig("follow").customCss).toBe("");
    expect(normalizeAlertWidgetConfig({ variants: { follow: {} } }).variants.follow.customCss).toBe("");
  });

  it("keeps what was saved, up to the limit", () => {
    const css = '[data-part="title"]{color:red}';
    expect(normalizeAlertWidgetConfig({ variants: { follow: { customCss: css } } }).variants.follow.customCss).toBe(css);
    const long = "a".repeat(6000);
    expect(normalizeAlertWidgetConfig({ variants: { follow: { customCss: long } } }).variants.follow.customCss).toHaveLength(5000);
    expect(normalizeAlertWidgetConfig({ variants: { follow: { customCss: 42 } } }).variants.follow.customCss).toBe("");
  });

  it("travels with the look and updates an alert already playing", () => {
    expect(ALERT_LOOK_KEYS).toContain("customCss");
    const cfg = createDefaultAlertWidgetConfig();
    const started = { ...cfg.variants.follow };
    cfg.variants.follow.customCss = ".x{}";
    expect(alertLiveLook(cfg, "follow", null, started).customCss).toBe(".x{}");
  });

  it("is not stripped by the save schema, on an alert or a variation", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.cheer.customCss = ".a{}";
    cfg.variants.cheer.variations = [
      { ...createAlertVariation("cheer", cfg.variants.cheer, "v1", "Big"), conditions: [atLeast(100)] },
    ];
    cfg.variants.cheer.variations[0]!.settings.customCss = ".b{}";
    const saved = normalizeAlertWidgetConfig(alertWidgetItemConfigSchema.parse(cfg));
    expect(saved.variants.cheer.customCss).toBe(".a{}");
    expect(saved.variants.cheer.variations[0]?.settings.customCss).toBe(".b{}");
  });
});

describe("resub wording", () => {
  const OLD_DEFAULT = "{name} subscribed for {amount} months in a row!";

  it("does not promise a streak while printing the total", () => {
    expect(DEFAULT_ALERT_VARIANT_TITLES.resub).not.toContain("in a row");
  });

  it("moves a saved box off the old default", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { resub: { titleTemplate: OLD_DEFAULT } },
    });
    expect(cfg.variants.resub.titleTemplate).toBe(DEFAULT_ALERT_VARIANT_TITLES.resub);
  });

  it("leaves a hand-written resub title alone", () => {
    const mine = "{name} is back for month {amount}";
    const cfg = normalizeAlertWidgetConfig({
      variants: { resub: { titleTemplate: mine } },
    });
    expect(cfg.variants.resub.titleTemplate).toBe(mine);
  });

  it("only rewrites that wording on resub", () => {
    const cfg = normalizeAlertWidgetConfig({
      variants: { sub: { titleTemplate: OLD_DEFAULT } },
    });
    expect(cfg.variants.sub.titleTemplate).toBe(OLD_DEFAULT);
  });
});

describe("templates", () => {
  it("shows a token the viewer typed as typed", () => {
    const alert = alertInstanceFromSocketMessage({
      type: "channel.channel_points_custom_reward_redemption.add",
      payload: {
        user_name: "toastcrumb",
        user_input: "{reward} {charity} {gifter} {amount} {name}",
        reward: { title: "Hydrate", cost: 500 },
      },
    })!;
    expect(renderAlertTemplate("{name} redeemed {reward}: {message}", alert)).toBe(
      "toastcrumb redeemed Hydrate: {reward} {charity} {gifter} {amount} {name}"
    );
  });

  it("names who got a gift sub", () => {
    const alert = alertInstanceFromSocketMessage(
      notice("sub_gift", {
        sub_gift: { cumulative_total: 3, recipient_user_name: "ninetoad" },
      })
    )!;
    expect(renderAlertTemplate("{name} gifted a sub to {recipient}!", alert)).toBe(
      "toastcrumb gifted a sub to ninetoad!"
    );
  });

  it("leaves a token it does not know in place", () => {
    const alert = alertInstanceFromSocketMessage({
      type: "channel.follow",
      payload: { user_name: "toastcrumb" },
    })!;
    expect(renderAlertTemplate("{name} {nope}", alert)).toBe("toastcrumb {nope}");
  });
});

describe("video-matched timing", () => {
  const IN_MS = 500;

  it("measures the video's end from where playback stands, not the alert's start", () => {
    // A 4 s video whose metadata landed 1.2 s in still gets its full 4 s.
    expect(alertMediaOutAtMs(1200, 4, 0)).toBe(1200 + 4000 + ALERT_MEDIA_END_GRACE_MS);
    // Already half a second into playback: only the rest is left.
    expect(alertMediaOutAtMs(1200, 4, 0.5)).toBe(1200 + 3500 + ALERT_MEDIA_END_GRACE_MS);
  });

  it("has no answer for a video that does not know its length", () => {
    expect(alertMediaOutAtMs(1200, Infinity, 0)).toBeNull();
    expect(alertMediaOutAtMs(1200, NaN, 0)).toBeNull();
    expect(alertMediaOutAtMs(1200, 0, 0)).toBeNull();
  });

  it("holds a blink-length video for the minimum and cuts a long one at the ceiling", () => {
    expect(clampAlertOutAtMs(300, IN_MS)).toBe(IN_MS + ALERT_MIN_HOLD_MS);
    expect(clampAlertOutAtMs(3_600_000, IN_MS)).toBe(IN_MS + ALERT_MAX_HOLD_MS);
    expect(clampAlertOutAtMs(5000, IN_MS)).toBe(5000);
  });
});

describe("one look for every alert", () => {
  const base = createDefaultAlertWidgetConfig();
  const cfg = {
    ...base,
    variants: {
      ...base.variants,
      follow: {
        ...base.variants.follow,
        fontSize: 48,
        accentColor: "#ff0066",
        animationIn: "bounce_in" as const,
        layout: "row" as const,
        textShadow: false,
      },
      cheer: {
        ...base.variants.cheer,
        enabled: false,
        mediaUrl: "https://cdn.example/cheer.webm",
        mediaKind: "video" as const,
        soundUrl: "https://cdn.example/cheer.mp3",
        minAmount: 100,
        durationSeconds: 12,
        titleTemplate: "{name} dropped {amount}",
      },
    },
  };
  const copied = applyAlertLookToAll(cfg, "follow");

  it("gives every alert the source alert's look", () => {
    for (const event of ALERT_EVENT_TYPES) {
      for (const key of ALERT_LOOK_KEYS) {
        expect(copied.variants[event][key]).toBe(cfg.variants.follow[key]);
      }
    }
  });

  it("leaves what each alert says, plays and when it fires alone", () => {
    const look = new Set<string>(ALERT_LOOK_KEYS);
    for (const event of ALERT_EVENT_TYPES) {
      for (const [key, value] of Object.entries(cfg.variants[event])) {
        if (look.has(key)) continue;
        expect(copied.variants[event][key as keyof typeof cfg.variants.follow]).toBe(value);
      }
    }
    expect(copied.variants.cheer.mediaUrl).toBe("https://cdn.example/cheer.webm");
    expect(copied.variants.cheer.enabled).toBe(false);
    expect(copied.gapSeconds).toBe(cfg.gapSeconds);
  });

  it("does not write into the config it was handed", () => {
    expect(cfg.variants.cheer.fontSize).toBe(base.variants.cheer.fontSize);
  });
});

describe("the tokens an alert can fill", () => {
  it("always offers the name", () => {
    for (const event of ALERT_EVENT_TYPES) {
      expect(alertTokensForEvent(event).has("name")).toBe(true);
    }
  });

  it("offers only what the event carries", () => {
    expect([...alertTokensForEvent("follow")]).toEqual(["name"]);
    expect([...alertTokensForEvent("cheer")].sort()).toEqual(["amount", "message", "name"]);
    expect(alertTokensForEvent("gift_sub").has("recipient")).toBe(true);
    expect(alertTokensForEvent("charity_donation").has("charity")).toBe(true);
    expect(alertTokensForEvent("charity_donation").has("reward")).toBe(false);
    expect(alertTokensForEvent("pay_it_forward").has("gifter")).toBe(true);
  });

  it("offers every token a default title uses", () => {
    for (const event of ALERT_EVENT_TYPES) {
      const offered = alertTokensForEvent(event);
      for (const [, token] of DEFAULT_ALERT_VARIANT_TITLES[event].matchAll(/\{(\w+)\}/g)) {
        expect(offered.has(token as never)).toBe(true);
      }
    }
  });
});

// ─── Variations ─────────────────────────────────────────────────────────────

/** A cheer of `bits` from `name`, as the renderer would see it. */
function cheer(bits: number, name = "toastcrumb"): AlertInstance {
  return alertInstanceFromSocketMessage({
    type: "channel.cheer",
    payload: { user_name: name, user_login: name.toLowerCase(), bits, message: "" },
  })!;
}

function variation(
  id: string,
  condition: AlertVariationCondition | null,
  extra: Partial<AlertVariation> = {}
): AlertVariation {
  return {
    ...createAlertVariation("cheer", createDefaultAlertVariantConfig("cheer"), id, id),
    conditions: condition ? [condition] : [],
    ...extra,
  };
}

/** A cheer alert carrying `variations`. */
function cheerAlert(variations: AlertVariation[], randomPick = false) {
  return { ...createDefaultAlertVariantConfig("cheer"), variations, randomPick };
}

/** Rolls that always pass a chance above 0. */
const always = { random: () => 0, sessionTop: 0 };
const atLeast = (value: number): AlertVariationCondition => ({
  parameter: "amount",
  operator: "at_least",
  value,
});

describe("which alerts take variations", () => {
  it("is the twenty that have something to match on", () => {
    expect([...ALERT_VARIATION_EVENTS].sort() as string[]).toEqual(
      [
        "ad_break",
        "goal_achieved",
        "prediction_result",
        "timeout",
        "bits_badge",
        "charity_donation",
        "cheer",
        "community_gift",
        "gift_sub",
        "hype_train_end",
        "hype_train_start",
        "modiversary",
        "poll_winner",
        "raid",
        "redemption",
        "resub",
        "shoutout_received",
        "shoutout_sent",
        "sub",
        "watch_streak",
      ].sort()
    );
  });

  it("offers nothing on the rest", () => {
    for (const event of ["follow", "gift_upgrade", "prime_upgrade", "pay_it_forward", "announcement", "poll_start"] as const) {
      expect(alertVariationParameters(event)).toEqual([]);
    }
  });

  it("offers each alert only what its events carry", () => {
    expect(alertVariationParameters("cheer")).toEqual(["amount", "name", "anonymous"]);
    expect(alertVariationParameters("sub")).toEqual(["tier", "name", "gifted"]);
    expect(alertVariationParameters("resub")).toEqual(["amount", "tier", "name", "gifted"]);
    expect(alertVariationParameters("gift_sub")).toEqual(["amount", "tier", "name", "anonymous"]);
    // No year in the payload: a modiversary can only be told apart by who it is.
    expect(alertVariationParameters("modiversary")).toEqual(["name"]);
    // Nobody to name on an ad break or a poll.
    expect(alertVariationParameters("ad_break")).toEqual(["amount"]);
    expect(alertVariationParameters("poll_winner")).toEqual(["amount"]);
  });

  it("keeps the biggest-of-the-stream condition to the events people celebrate it on", () => {
    expect(alertVariationOperators("cheer")).toContain("session_top");
    expect(alertVariationOperators("raid")).toContain("session_top");
    expect(alertVariationOperators("watch_streak")).not.toContain("session_top");
    expect(alertVariationOperators("ad_break")).not.toContain("session_top");
  });
});

describe("which variation plays", () => {
  it("plays the alert itself when there are none, or none match", () => {
    expect(pickAlertVariation(cheer(50), cheerAlert([]), always)).toBeNull();
    expect(pickAlertVariation(cheer(50), cheerAlert([variation("big", atLeast(100))]), always)).toBeNull();
  });

  it("matches exactly, and at least", () => {
    const exact = variation("exact", { parameter: "amount", operator: "exact", value: 100 });
    expect(pickAlertVariation(cheer(100), cheerAlert([exact]), always)?.id).toBe("exact");
    expect(pickAlertVariation(cheer(101), cheerAlert([exact]), always)).toBeNull();

    const more = variation("more", atLeast(100));
    expect(pickAlertVariation(cheer(100), cheerAlert([more]), always)?.id).toBe("more");
    expect(pickAlertVariation(cheer(5000), cheerAlert([more]), always)?.id).toBe("more");
    expect(pickAlertVariation(cheer(99), cheerAlert([more]), always)).toBeNull();
  });

  it("matches at most, and between with both ends included", () => {
    const most = variation("most", { parameter: "amount", operator: "at_most", value: 99 });
    expect(pickAlertVariation(cheer(1), cheerAlert([most]), always)?.id).toBe("most");
    expect(pickAlertVariation(cheer(99), cheerAlert([most]), always)?.id).toBe("most");
    expect(pickAlertVariation(cheer(100), cheerAlert([most]), always)).toBeNull();

    const range = variation("range", { parameter: "amount", operator: "between", value: 100, max: 999 });
    expect(pickAlertVariation(cheer(99), cheerAlert([range]), always)).toBeNull();
    expect(pickAlertVariation(cheer(100), cheerAlert([range]), always)?.id).toBe("range");
    expect(pickAlertVariation(cheer(999), cheerAlert([range]), always)?.id).toBe("range");
    expect(pickAlertVariation(cheer(1000), cheerAlert([range]), always)).toBeNull();
  });

  it("prefers a range over at least, and the tighter of two ceilings", () => {
    const list = cheerAlert([
      variation("least", atLeast(100)),
      variation("range", { parameter: "amount", operator: "between", value: 100, max: 999 }),
    ]);
    expect(pickAlertVariation(cheer(500), list, always)?.id).toBe("range");
    expect(pickAlertVariation(cheer(5000), list, always)?.id).toBe("least");

    const ceilings = cheerAlert([
      variation("under-500", { parameter: "amount", operator: "at_most", value: 500 }),
      variation("under-100", { parameter: "amount", operator: "at_most", value: 100 }),
    ]);
    expect(pickAlertVariation(cheer(50), ceilings, always)?.id).toBe("under-100");
    expect(pickAlertVariation(cheer(300), ceilings, always)?.id).toBe("under-500");
  });

  it("plays the highest requirement a cheer reaches, whatever the list order", () => {
    const tiers = [atLeast(1000), atLeast(1), atLeast(10000), atLeast(100)].map((c) =>
      variation(`at-${c.parameter === "amount" ? c.value : 0}`, c)
    );
    expect(pickAlertVariation(cheer(1000), cheerAlert(tiers), always)?.id).toBe("at-1000");
    expect(pickAlertVariation(cheer(9999), cheerAlert(tiers), always)?.id).toBe("at-1000");
    expect(pickAlertVariation(cheer(50), cheerAlert(tiers), always)?.id).toBe("at-1");
    expect(pickAlertVariation(cheer(25000), cheerAlert(tiers), always)?.id).toBe("at-10000");
  });

  it("lets the more specific kind of condition win over a higher number", () => {
    const list = [
      variation("least", atLeast(500)),
      variation("exact", { parameter: "amount", operator: "exact", value: 100 }),
      variation("top", { parameter: "amount", operator: "session_top", value: 0 }),
      variation("named", { parameter: "name", names: ["toastcrumb"] }),
      variation("any", null),
    ];
    const pick = (ids: string[], bits: number) =>
      pickAlertVariation(cheer(bits), cheerAlert(list.filter((v) => ids.includes(v.id))), always)?.id;

    expect(pick(["least", "exact", "top", "named", "any"], 100)).toBe("named");
    expect(pick(["least", "exact", "top", "any"], 100)).toBe("top");
    // 600 bits is no longer the exact 100, and still a record.
    expect(pick(["least", "exact", "any"], 100)).toBe("exact");
    expect(pick(["least", "any"], 600)).toBe("least");
    expect(pick(["any"], 1)).toBe("any");
  });

  it("only calls it the biggest of the stream when it beats what came before", () => {
    const top = cheerAlert([variation("top", { parameter: "amount", operator: "session_top", value: 0 })]);
    // The first cheer of a stream is the biggest so far.
    expect(pickAlertVariation(cheer(100), top, { random: () => 0, sessionTop: 0 })?.id).toBe("top");
    expect(pickAlertVariation(cheer(500), top, { random: () => 0, sessionTop: 100 })?.id).toBe("top");
    // Matching the record is not beating it.
    expect(pickAlertVariation(cheer(500), top, { random: () => 0, sessionTop: 500 })).toBeNull();
    expect(pickAlertVariation(cheer(499), top, { random: () => 0, sessionTop: 500 })).toBeNull();
  });

  it("holds a record variation to its own minimum as well", () => {
    const top = cheerAlert([variation("top", { parameter: "amount", operator: "session_top", value: 1000 })]);
    expect(pickAlertVariation(cheer(500), top, { random: () => 0, sessionTop: 100 })).toBeNull();
    expect(pickAlertVariation(cheer(1000), top, { random: () => 0, sessionTop: 100 })?.id).toBe("top");
  });

  it("matches a viewer by display name or login, whatever the casing", () => {
    const named = cheerAlert([variation("vip", { parameter: "name", names: ["toastcrumb", "ninetoad"] })]);
    expect(pickAlertVariation(cheer(1, "ToastCrumb"), named, always)?.id).toBe("vip");
    expect(pickAlertVariation(cheer(1, "NINETOAD"), named, always)?.id).toBe("vip");
    expect(pickAlertVariation(cheer(1, "sandwichlord"), named, always)).toBeNull();

    // A localized display name still matches on the login behind it.
    const localized = alertInstanceFromSocketMessage({
      type: "channel.cheer",
      payload: { user_name: "トースト", user_login: "toastcrumb", bits: 1, message: "" },
    })!;
    expect(pickAlertVariation(localized, named, always)?.id).toBe("vip");
  });

  it("matches a sub on its tier, Prime included", () => {
    const sub = (block: Record<string, unknown>) =>
      alertInstanceFromSocketMessage(notice("sub", { sub: block }))!;
    const tiered = {
      ...createDefaultAlertVariantConfig("sub"),
      variations: [
        { ...variation("t3", { parameter: "tier", tier: "3000" }) },
        { ...variation("prime", { parameter: "tier", tier: "prime" }) },
      ],
    };
    // Twitch's documented field, and the one our fixtures use.
    expect(pickAlertVariation(sub({ sub_tier: "3000", is_prime: false }), tiered, always)?.id).toBe("t3");
    expect(pickAlertVariation(sub({ sub_plan: "3000" }), tiered, always)?.id).toBe("t3");
    expect(pickAlertVariation(sub({ sub_tier: "1000", is_prime: true }), tiered, always)?.id).toBe("prime");
    expect(pickAlertVariation(sub({ sub_tier: "1000", is_prime: false }), tiered, always)).toBeNull();
  });

  it("tells a gifted sub from one the viewer paid for", () => {
    const sub = (block: Record<string, unknown>) =>
      alertInstanceFromSocketMessage(notice("sub", { sub: block }))!;
    const resub = (block: Record<string, unknown>) =>
      alertInstanceFromSocketMessage(notice("resub", { resub: { cumulative_months: 3, ...block } }))!;
    const gifted = (event: "sub" | "resub") => ({
      ...createDefaultAlertVariantConfig(event),
      variations: [variation("gift", { parameter: "gifted", value: true })],
    });
    const paid = { ...gifted("sub"), variations: [variation("paid", { parameter: "gifted", value: false })] };

    expect(pickAlertVariation(sub({ sub_plan: "1000", is_gift: true }), gifted("sub"), always)?.id).toBe("gift");
    expect(pickAlertVariation(sub({ sub_plan: "1000", is_gift: false }), gifted("sub"), always)).toBeNull();
    expect(pickAlertVariation(sub({ sub_plan: "1000", is_gift: false }), paid, always)?.id).toBe("paid");
    expect(pickAlertVariation(resub({ is_gift: true }), gifted("resub"), always)?.id).toBe("gift");
    // A payload that does not say counts as paid for.
    expect(pickAlertVariation(sub({ sub_plan: "1000" }), paid, always)?.id).toBe("paid");
  });

  it("tells an anonymous cheer or gift from a named one", () => {
    const anon = (event: AlertEventType) => ({
      ...createDefaultAlertVariantConfig(event),
      variations: [variation("anon", { parameter: "anonymous", value: true })],
    });
    const anonCheer = alertInstanceFromSocketMessage({
      type: "channel.cheer",
      payload: { is_anonymous: true, user_name: null, bits: 100, message: "" },
    })!;
    expect(anonCheer.anonymous).toBe(true);
    expect(pickAlertVariation(anonCheer, anon("cheer"), always)?.id).toBe("anon");
    expect(pickAlertVariation(cheer(100), anon("cheer"), always)).toBeNull();

    const gift = (anonymous: boolean) =>
      alertInstanceFromSocketMessage(
        notice("community_sub_gift", { community_sub_gift: { total: 5 } }, { chatter_is_anonymous: anonymous })
      )!;
    expect(pickAlertVariation(gift(true), anon("community_gift"), always)?.id).toBe("anon");
    expect(pickAlertVariation(gift(false), anon("community_gift"), always)).toBeNull();
  });

  it("ignores a variation that is switched off", () => {
    const off = cheerAlert([variation("big", atLeast(100), { enabled: false }), variation("small", atLeast(1))]);
    expect(pickAlertVariation(cheer(500), off, always)?.id).toBe("small");
  });

  it("plays a variation as often as its chance says", () => {
    const quarter = cheerAlert([variation("rare", atLeast(1), { chance: 25 })]);
    expect(pickAlertVariation(cheer(1), quarter, { random: () => 0.2499, sessionTop: 0 })?.id).toBe("rare");
    expect(pickAlertVariation(cheer(1), quarter, { random: () => 0.25, sessionTop: 0 })).toBeNull();

    const never = cheerAlert([variation("never", atLeast(1), { chance: 0 })]);
    expect(pickAlertVariation(cheer(1), never, { random: () => 0, sessionTop: 0 })).toBeNull();

    const every = cheerAlert([variation("every", atLeast(1), { chance: 100 })]);
    expect(pickAlertVariation(cheer(1), every, { random: () => 0.999999, sessionTop: 0 })?.id).toBe("every");
  });

  it("falls back to a lower variation when the higher one misses its chance roll", () => {
    const list = cheerAlert([variation("big", atLeast(1000), { chance: 50 }), variation("small", atLeast(1))]);
    // Rolls come in list order: the first is big's, the second small's.
    const rolls = [0.9, 0];
    expect(pickAlertVariation(cheer(5000), list, { random: () => rolls.shift()!, sessionTop: 0 })?.id).toBe("small");
  });

  it("plays the first of several tied variations, or a random one when asked", () => {
    const tied = [variation("a", atLeast(100)), variation("b", atLeast(100)), variation("c", atLeast(100))];
    expect(pickAlertVariation(cheer(100), cheerAlert(tied), always)?.id).toBe("a");

    // Three chance rolls, then the pick itself.
    const roll = (pick: number) => {
      const rolls = [0, 0, 0, pick];
      return { random: () => rolls.shift()!, sessionTop: 0 };
    };
    expect(pickAlertVariation(cheer(100), cheerAlert(tied, true), roll(0))?.id).toBe("a");
    expect(pickAlertVariation(cheer(100), cheerAlert(tied, true), roll(0.5))?.id).toBe("b");
    expect(pickAlertVariation(cheer(100), cheerAlert(tied, true), roll(0.99))?.id).toBe("c");
  });
});

describe("several conditions on one variation", () => {
  const resub = (months: number, tier: string) =>
    alertInstanceFromSocketMessage(
      notice("resub", { resub: { cumulative_months: months, sub_plan: tier } })
    )!;
  const tier3 = { parameter: "tier", tier: "3000" } as const;
  const sixMonths = { parameter: "amount", operator: "at_least", value: 6 } as const;
  const resubAlert = (variations: AlertVariation[]) => ({
    ...createDefaultAlertVariantConfig("resub"),
    variations,
  });
  const both = (match: "all" | "any") =>
    resubAlert([variation("loyal", null, { match, conditions: [tier3, sixMonths] })]);

  it("plays on all only when every condition holds", () => {
    expect(pickAlertVariation(resub(6, "3000"), both("all"), always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(12, "3000"), both("all"), always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(5, "3000"), both("all"), always)).toBeNull();
    expect(pickAlertVariation(resub(6, "1000"), both("all"), always)).toBeNull();
    expect(pickAlertVariation(resub(1, "1000"), both("all"), always)).toBeNull();
  });

  it("plays on any when one condition holds", () => {
    expect(pickAlertVariation(resub(6, "3000"), both("any"), always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(5, "3000"), both("any"), always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(6, "1000"), both("any"), always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(1, "1000"), both("any"), always)).toBeNull();
  });

  it("plays every time with no conditions, whatever all or any says", () => {
    for (const match of ["all", "any"] as const) {
      const empty = resubAlert([variation("every", null, { match })]);
      expect(pickAlertVariation(resub(1, "1000"), empty, always)?.id).toBe("every");
    }
  });

  it("makes a range out of two amounts that both have to hold", () => {
    const range = cheerAlert([
      variation("mid", null, {
        conditions: [atLeast(100), { parameter: "amount", operator: "at_most", value: 999 }],
      }),
    ]);
    expect(pickAlertVariation(cheer(100), range, always)?.id).toBe("mid");
    expect(pickAlertVariation(cheer(999), range, always)?.id).toBe("mid");
    expect(pickAlertVariation(cheer(1000), range, always)).toBeNull();
  });

  it("lets more conditions that all hold beat fewer of the same kind", () => {
    const list = resubAlert([
      variation("tier", tier3),
      variation("loyal", null, { conditions: [tier3, sixMonths] }),
    ]);
    expect(pickAlertVariation(resub(12, "3000"), list, always)?.id).toBe("loyal");
    expect(pickAlertVariation(resub(1, "3000"), list, always)?.id).toBe("tier");
  });

  it("ranks any by its loosest condition, so it does not beat a single tighter one", () => {
    const list = resubAlert([
      variation("either", null, { match: "any", conditions: [tier3, sixMonths] }),
      variation("tier", tier3),
    ]);
    // Both match a Tier 3 at 12 months; "either" could have got in on months alone.
    expect(pickAlertVariation(resub(12, "3000"), list, always)?.id).toBe("tier");
  });
});

describe("a variation's settings", () => {
  it("starts as a full copy of what it was made from", () => {
    const base = { ...createDefaultAlertVariantConfig("cheer"), fontSize: 64, mediaUrl: "https://cdn.example/a.webm", mediaKind: "video" as const };
    const made = createAlertVariation("cheer", base, "v1", "Big cheer");
    expect(made.settings).toEqual(alertPresentationOf(base));
    expect(Object.keys(made.settings).sort()).toEqual([...ALERT_PRESENTATION_KEYS].sort());
    // The alert's own switch, minimum and variations are not part of a look.
    expect(made.settings).not.toHaveProperty("enabled");
    expect(made.settings).not.toHaveProperty("minAmount");
    expect(made.settings).not.toHaveProperty("variations");
  });

  it("starts on the condition its event is most likely wanted for", () => {
    const from = (event: AlertEventType) =>
      createAlertVariation(event, createDefaultAlertVariantConfig(event), "v", "v").conditions;
    expect(from("cheer")).toEqual([{ parameter: "amount", operator: "at_least", value: 1 }]);
    expect(from("sub")).toEqual([{ parameter: "tier", tier: "1000" }]);
    expect(from("modiversary")).toEqual([{ parameter: "name", names: [] }]);
  });

  it("stays put when the alert it came from changes", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.cheer.variations = [createAlertVariation("cheer", cfg.variants.cheer, "v1", "Big")];
    const changed = normalizeAlertWidgetConfig({
      ...cfg,
      variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, fontSize: 80 } },
    });
    expect(changed.variants.cheer.fontSize).toBe(80);
    expect(changed.variants.cheer.variations[0]!.settings.fontSize).toBe(32);
  });
});

describe("settings changed while an alert plays", () => {
  it("shows a new text style on the alert already on screen", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const started = alertPresentationOf(cfg.variants.follow);
    cfg.variants.follow = {
      ...cfg.variants.follow,
      fontSize: 72,
      fontWeight: 400,
      titleColor: "#ff0000",
      titleTemplate: "Welcome {name}",
    };
    const look = alertLiveLook(cfg, "follow", null, started);
    expect(look.fontSize).toBe(72);
    expect(look.fontWeight).toBe(400);
    expect(look.titleColor).toBe("#ff0000");
    expect(look.titleTemplate).toBe("Welcome {name}");
  });

  it("keeps the timing, media and sound it started with", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const started = alertPresentationOf(cfg.variants.follow);
    cfg.variants.follow = {
      ...cfg.variants.follow,
      durationSeconds: started.durationSeconds + 5,
      animationInSeconds: started.animationInSeconds + 1,
      textDelaySeconds: started.textDelaySeconds + 1,
      mediaUrl: "https://cdn.example/new.webm",
      mediaKind: "video",
      soundUrl: "https://cdn.example/new.mp3",
      volume: 0.1,
    };
    const look = alertLiveLook(cfg, "follow", null, started);
    expect(look).toEqual(started);
    expect(alertTimeline(look, 3000)).toEqual(alertTimeline(started, 3000));
  });

  it("reads a variation's own settings, not its alert's", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const made = createAlertVariation("cheer", cfg.variants.cheer, "v1", "Big");
    const started = made.settings;
    cfg.variants.cheer = {
      ...cfg.variants.cheer,
      fontSize: 80,
      variations: [{ ...made, settings: { ...made.settings, fontSize: 48 } }],
    };
    expect(alertLiveLook(cfg, "cheer", "v1", started).fontSize).toBe(48);
    expect(alertLiveLook(cfg, "cheer", null, started).fontSize).toBe(80);
  });

  it("leaves an alert as it started when its variation is deleted", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const started = { ...alertPresentationOf(cfg.variants.cheer), fontSize: 48 };
    expect(alertLiveLook(cfg, "cheer", "gone", started)).toEqual(started);
  });
});

describe("saved variations", () => {
  it("gives a config saved before variations existed none", () => {
    const cfg = normalizeAlertWidgetConfig({ variants: { cheer: { enabled: true } } });
    for (const event of ALERT_EVENT_TYPES) {
      expect(cfg.variants[event].variations).toEqual([]);
      expect(cfg.variants[event].randomPick).toBe(false);
    }
  });

  it("round-trips through normalize and the save schema unchanged", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.cheer.randomPick = true;
    cfg.variants.cheer.variations = [
      { ...createAlertVariation("cheer", cfg.variants.cheer, "v1", "Big cheer"), chance: 12.5, conditions: [atLeast(1000)] },
      { ...createAlertVariation("cheer", cfg.variants.cheer, "v2", "Regulars"), conditions: [{ parameter: "name", names: ["toastcrumb"] }] },
      { ...createAlertVariation("cheer", cfg.variants.cheer, "v3", "Mid"), conditions: [{ parameter: "amount", operator: "between", value: 100, max: 999 }] },
    ];
    cfg.variants.sub.variations = [
      { ...createAlertVariation("sub", cfg.variants.sub, "v1", "Tier 3"), conditions: [{ parameter: "tier", tier: "3000" }] },
      { ...createAlertVariation("sub", cfg.variants.sub, "v2", "Gifted"), conditions: [{ parameter: "gifted", value: true }] },
    ];
    const normalized = normalizeAlertWidgetConfig(cfg);
    expect(normalized).toEqual(cfg);
    expect(normalizeAlertWidgetConfig(alertWidgetItemConfigSchema.parse(cfg))).toEqual(cfg);
  });

  it("drops a variation saved on an alert that takes none", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const stray = createAlertVariation("cheer", cfg.variants.cheer, "v1", "Stray");
    const out = normalizeAlertWidgetConfig({
      ...cfg,
      variants: { ...cfg.variants, follow: { ...cfg.variants.follow, variations: [stray] } },
    });
    expect(out.variants.follow.variations).toEqual([]);
  });

  it("turns a condition the alert cannot have into no condition", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const raw = { ...createAlertVariation("cheer", cfg.variants.cheer, "v1", "x") };
    const cond = (event: AlertEventType, condition: unknown) =>
      normalizeAlertWidgetConfig({
        ...cfg,
        variants: { ...cfg.variants, [event]: { ...cfg.variants[event], variations: [{ ...raw, conditions: [condition] }] } },
      }).variants[event].variations[0]!.conditions[0] ?? null;

    // A tier on a cheer, a record on a watch streak, junk.
    expect(cond("cheer", { parameter: "tier", tier: "3000" })).toBeNull();
    expect(cond("watch_streak", { parameter: "amount", operator: "session_top", value: 5 })).toEqual({
      parameter: "amount",
      operator: "at_least",
      value: 5,
    });
    expect(cond("cheer", "nonsense")).toBeNull();
    // Gifted is a sub thing; a cheer has nothing to say about it.
    expect(cond("cheer", { parameter: "gifted", value: true })).toBeNull();
    expect(cond("cheer", { parameter: "anonymous", value: false })).toEqual({ parameter: "anonymous", value: false });
    expect(cond("cheer", { parameter: "amount", operator: "at_least", value: -5 })).toEqual(atLeast(0));
    // A range saved the wrong way round, one with no top, and a top on a non-range.
    expect(cond("cheer", { parameter: "amount", operator: "between", value: 999, max: 100 })).toEqual({
      parameter: "amount",
      operator: "between",
      value: 100,
      max: 999,
    });
    expect(cond("cheer", { parameter: "amount", operator: "between", value: 50 })).toEqual({
      parameter: "amount",
      operator: "between",
      value: 50,
      max: 50,
    });
    expect(cond("cheer", { parameter: "amount", operator: "at_most", value: 50, max: 80 })).toEqual({
      parameter: "amount",
      operator: "at_most",
      value: 50,
    });
  });

  it("reads a variation saved with one condition as a list of one", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const { conditions: _, ...old } = createAlertVariation("cheer", cfg.variants.cheer, "v1", "Old");
    const read = (condition: unknown) =>
      normalizeAlertWidgetConfig({
        ...cfg,
        variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, variations: [{ ...old, condition }] } },
      }).variants.cheer.variations[0]!;

    expect(read(atLeast(1000))).toMatchObject({ match: "all", conditions: [atLeast(1000)] });
    expect(read({ parameter: "none" }).conditions).toEqual([]);

    // Through the save schema too, which would otherwise drop the key it does not know.
    const parsed = alertWidgetItemConfigSchema.parse({
      ...cfg,
      variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, variations: [{ ...old, condition: atLeast(1000) }] } },
    });
    expect(normalizeAlertWidgetConfig(parsed).variants.cheer.variations[0]!.conditions).toEqual([atLeast(1000)]);
    const parsedNone = alertWidgetItemConfigSchema.parse({
      ...cfg,
      variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, variations: [{ ...old, condition: { parameter: "none" } }] } },
    });
    expect(normalizeAlertWidgetConfig(parsedNone).variants.cheer.variations[0]!.conditions).toEqual([]);
  });

  it("keeps all or any, and no more than five conditions", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const raw = createAlertVariation("cheer", cfg.variants.cheer, "v1", "x");
    const read = (extra: Record<string, unknown>) =>
      normalizeAlertWidgetConfig({
        ...cfg,
        variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, variations: [{ ...raw, ...extra }] } },
      }).variants.cheer.variations[0]!;

    expect(read({ match: "any" }).match).toBe("any");
    expect(read({ match: "most" }).match).toBe("all");
    expect(read({ conditions: Array.from({ length: 8 }, (_, i) => atLeast(i)) }).conditions).toHaveLength(5);
    // One bad row goes; the rest stay.
    expect(read({ conditions: [atLeast(1), { parameter: "tier", tier: "3000" }, "junk"] }).conditions).toEqual([
      atLeast(1),
    ]);
  });

  it("cleans usernames and holds the limits", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const raw = createAlertVariation("cheer", cfg.variants.cheer, "v1", "x");
    const out = normalizeAlertWidgetConfig({
      ...cfg,
      variants: {
        ...cfg.variants,
        cheer: {
          ...cfg.variants.cheer,
          variations: [
            { ...raw, name: "n".repeat(200), chance: 250, conditions: [{ parameter: "name", names: [" @ToastCrumb ", "toastcrumb", "", 7, "NineToad"] }] },
            ...Array.from({ length: 30 }, (_, i) => ({ ...raw, id: `extra-${i}` })),
          ],
        },
      },
    }).variants.cheer.variations;

    expect(out).toHaveLength(20);
    expect(out[0]!.name).toHaveLength(60);
    expect(out[0]!.chance).toBe(100);
    expect(out[0]!.conditions).toEqual([{ parameter: "name", names: ["toastcrumb", "ninetoad"] }]);
  });

  it("gives variations that lost or share an id one of their own, the same on every read", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const raw = createAlertVariation("cheer", cfg.variants.cheer, "same", "x");
    const read = () =>
      normalizeAlertWidgetConfig({
        ...cfg,
        variants: { ...cfg.variants, cheer: { ...cfg.variants.cheer, variations: [raw, raw, { ...raw, id: "" }] } },
      }).variants.cheer.variations.map((v) => v.id);
    expect(new Set(read()).size).toBe(3);
    expect(read()).toEqual(read());
  });
});

describe("a variation's condition in plain words", () => {
  const say = (event: AlertEventType, condition: AlertVariationCondition | null, chance = 100) =>
    alertVariationSummary(event, {
      ...createAlertVariation(event, createDefaultAlertVariantConfig(event), "v", "v"),
      conditions: condition ? [condition] : [],
      chance,
    });

  it("names the unit and the comparison", () => {
    expect(say("cheer", atLeast(1000))).toBe("Bits: at least 1000");
    expect(say("resub", { parameter: "amount", operator: "exact", value: 12 })).toBe("Months: exactly 12");
    expect(say("raid", { parameter: "amount", operator: "session_top", value: 0 })).toBe("Viewers: biggest of the stream");
    expect(say("cheer", { parameter: "amount", operator: "at_most", value: 99 })).toBe("Bits: at most 99");
    expect(say("cheer", { parameter: "amount", operator: "between", value: 100, max: 999 })).toBe("Bits: 100 to 999");
    expect(say("cheer", { parameter: "amount", operator: "session_top", value: 500 })).toBe(
      "Bits: biggest of the stream, at least 500"
    );
  });

  it("names the tier and the viewers", () => {
    expect(say("sub", { parameter: "tier", tier: "prime" })).toBe("Sub tier: Prime");
    expect(say("sub", { parameter: "tier", tier: "3000" })).toBe("Sub tier: Tier 3");
    expect(say("cheer", { parameter: "name", names: ["toastcrumb", "ninetoad"] })).toBe("Viewer: toastcrumb, ninetoad");
    expect(say("cheer", { parameter: "name", names: ["a", "b", "c", "d", "e"] })).toBe("Viewer: a, b, c and 2 more");
    expect(say("cheer", { parameter: "name", names: [] })).toBe("Viewer: nobody yet");
  });

  it("says whether it is a gift, and whether it is anonymous", () => {
    expect(say("sub", { parameter: "gifted", value: true })).toBe("Gifted sub");
    expect(say("resub", { parameter: "gifted", value: false })).toBe("Not gifted");
    expect(say("cheer", { parameter: "anonymous", value: true })).toBe("Anonymous");
    expect(say("cheer", { parameter: "anonymous", value: false })).toBe("Not anonymous");
  });

  it("joins several conditions with and, or or", () => {
    const loyal = (match: "all" | "any") =>
      alertVariationSummary("resub", {
        ...createAlertVariation("resub", createDefaultAlertVariantConfig("resub"), "v", "v"),
        match,
        conditions: [
          { parameter: "tier", tier: "3000" },
          { parameter: "amount", operator: "at_least", value: 6 },
        ],
        chance: 25,
      });
    expect(loyal("all")).toBe("Sub tier: Tier 3 and Months: at least 6 · 25% of the time");
    expect(loyal("any")).toBe("Sub tier: Tier 3 or Months: at least 6 · 25% of the time");
  });

  it("adds how often, when it is not every time", () => {
    expect(say("cheer", atLeast(100), 25)).toBe("Bits: at least 100 · 25% of the time");
    expect(say("cheer", atLeast(100), 12.5)).toBe("Bits: at least 100 · 12.5% of the time");
    expect(say("cheer", null)).toBe("Every time");
    expect(say("cheer", null, 10)).toBe("10% of the time");
  });
});

// ─── Animation ──────────────────────────────────────────────────────────────

describe("the effect lists", () => {
  it("offers none plus 32 entrances, and an exit mirroring each one", () => {
    expect(ALERT_ENTER_ANIMATIONS).toHaveLength(33);
    expect(ALERT_EXIT_ANIMATIONS).toHaveLength(33);
    expect(ALERT_ENTER_ANIMATIONS[0]).toBe("none");
    expect(ALERT_EXIT_ANIMATIONS.map((e) => e.replace("_out", "_in"))).toEqual([...ALERT_ENTER_ANIMATIONS]);
  });

  it("offers none plus ten highlight loops", () => {
    expect([...ALERT_HIGHLIGHT_ANIMATIONS]).toEqual([
      "none", "bounce", "flash", "pulse", "rubber_band", "tada", "wave", "wiggle", "wobble", "swing", "shake",
    ]);
  });

  it("has keyframes for every effect it offers, under a name of its own", () => {
    const all = [...ALERT_ENTER_ANIMATIONS, ...ALERT_EXIT_ANIMATIONS, ...ALERT_HIGHLIGHT_ANIMATIONS];
    for (const effect of all) {
      if (effect === "none") continue;
      const css = alertEffectKeyframes([effect]);
      expect(css.startsWith(`@keyframes sw-fx-${effect.replaceAll("_", "-")}{`)).toBe(true);
      // Balanced, so one effect cannot swallow the next in the same <style>.
      expect(css.split("{").length).toBe(css.split("}").length);
    }
  });

  it("writes only the keyframes asked for, each once, and nothing for none", () => {
    expect(alertEffectKeyframes(["none"])).toBe("");
    const css = alertEffectKeyframes(["zoom_in", "fade_out", "zoom_in", "none"]);
    expect(css.match(/@keyframes/g)).toHaveLength(2);
  });

  it("plays an entrance once and holds it, and loops a highlight", () => {
    expect(alertEffectStyle("zoom_in", 500)).toEqual({ animation: "sw-fx-zoom-in 500ms ease both" });
    expect(alertEffectStyle("pulse", 1000, true)).toEqual({ animation: "sw-fx-pulse 1000ms ease infinite" });
    // The effects that pivot or flip carry what the keyframes alone do not.
    expect(alertEffectStyle("swing", 1000, true)?.transformOrigin).toBe("top center");
    expect(alertEffectStyle("flip_in_x", 500)?.backfaceVisibility).toBe("visible");
    expect(alertEffectStyle("light_speed_in", 500)?.animation).toContain("ease-out");
  });

  it("has nothing to play for none, or with no time to play it in", () => {
    expect(alertEffectStyle("none", 500)).toBeNull();
    expect(alertEffectStyle("zoom_in", 0)).toBeNull();
  });
});

describe("alerts saved before the full effect list", () => {
  it("reads each old entrance and exit as its nearest effect", () => {
    expect(migrateAlertAnimationIn("fade", "none")).toBe("fade_in");
    expect(migrateAlertAnimationIn("slide_up", "none")).toBe("fade_in_up");
    expect(migrateAlertAnimationIn("slide_down", "none")).toBe("fade_in_down");
    expect(migrateAlertAnimationIn("zoom", "none")).toBe("zoom_in");
    expect(migrateAlertAnimationIn("bounce", "none")).toBe("bounce_in");
    expect(migrateAlertAnimationOut("fade", "none")).toBe("fade_out");
    expect(migrateAlertAnimationOut("slide_down", "none")).toBe("fade_out_down");
    expect(migrateAlertAnimationOut("zoom", "none")).toBe("zoom_out");
  });

  it("keeps a current effect and falls back on junk", () => {
    expect(migrateAlertAnimationIn("roll_in", "none")).toBe("roll_in");
    expect(migrateAlertAnimationIn("explode", "zoom_in")).toBe("zoom_in");
    expect(migrateAlertAnimationOut(7, "fade_out")).toBe("fade_out");
    // An exit is not an entrance.
    expect(migrateAlertAnimationIn("roll_out", "zoom_in")).toBe("zoom_in");
  });

  it("gives them the speeds the alert box always had, and no text or highlight motion", () => {
    const old = normalizeAlertWidgetConfig({
      variants: { follow: { enabled: true, animationIn: "bounce", animationOut: "zoom" } },
    }).variants.follow;
    expect(old.animationIn).toBe("bounce_in");
    expect(old.animationInSeconds).toBe(0.5);
    expect(old.animationOut).toBe("zoom_out");
    expect(old.animationOutSeconds).toBe(0.35);
    expect(old.textAnimationIn).toBe("none");
    expect(old.textAnimationOut).toBe("none");
    expect(old.textDelaySeconds).toBe(0);
    expect(old.textEarlyExitSeconds).toBe(0);
    expect(old.highlightAnimation).toBe("none");
  });

  it("still saves: the schema takes the old names and writes the new ones", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const legacy = {
      ...cfg,
      variants: { ...cfg.variants, follow: { ...cfg.variants.follow, animationIn: "zoom", animationOut: "fade" } },
    };
    const saved = alertWidgetItemConfigSchema.parse(legacy);
    expect(saved.variants.follow?.animationIn).toBe("zoom_in");
    expect(saved.variants.follow?.animationOut).toBe("fade_out");
  });

  it("keeps the new settings through normalize and the save schema", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.waitForSound = true;
    cfg.variants.cheer = {
      ...cfg.variants.cheer,
      animationIn: "roll_in",
      animationInSeconds: 1.2,
      animationOut: "light_speed_out",
      animationOutSeconds: 0.8,
      textAnimationIn: "fade_in_up",
      textAnimationInSeconds: 0.6,
      textAnimationOut: "fade_out_down",
      textAnimationOutSeconds: 0.4,
      textDelaySeconds: 1.5,
      textEarlyExitSeconds: 2,
      highlightAnimation: "tada",
    };
    expect(normalizeAlertWidgetConfig(cfg)).toEqual(cfg);
    expect(normalizeAlertWidgetConfig(alertWidgetItemConfigSchema.parse(cfg))).toEqual(cfg);
  });

  it("holds every animation time between 0 and 10 seconds", () => {
    const cfg = createDefaultAlertWidgetConfig();
    const out = normalizeAlertWidgetConfig({
      ...cfg,
      variants: {
        ...cfg.variants,
        follow: { ...cfg.variants.follow, animationInSeconds: -3, textDelaySeconds: 99, textEarlyExitSeconds: "soon" },
      },
    }).variants.follow;
    expect(out.animationInSeconds).toBe(0);
    expect(out.textDelaySeconds).toBe(10);
    expect(out.textEarlyExitSeconds).toBe(0);
  });

  it("copies the motion along with the rest of a look", () => {
    const cfg = createDefaultAlertWidgetConfig();
    cfg.variants.follow = { ...cfg.variants.follow, animationIn: "roll_in", textDelaySeconds: 2, highlightAnimation: "wave" };
    const copied = applyAlertLookToAll(cfg, "follow");
    expect(copied.variants.cheer.animationIn).toBe("roll_in");
    expect(copied.variants.cheer.textDelaySeconds).toBe(2);
    expect(copied.variants.cheer.highlightAnimation).toBe("wave");
  });
});

describe("an alert's schedule", () => {
  const base = createDefaultAlertVariantConfig("follow");

  it("runs the entrance inside the time on screen and the exit after it", () => {
    const t = alertTimeline({ ...base, animationInSeconds: 1, animationOutSeconds: 1 }, 10_000);
    expect(t.enterMs).toBe(1000);
    expect(t.outAtMs).toBe(10_000);
    expect(t.exitMs).toBe(1000);
    // Ten seconds on screen, then a one second exit: eleven in all.
    expect(t.endAtMs).toBe(11_000);
  });

  it("gives an effect set to none no time at all", () => {
    const t = alertTimeline(
      { ...base, animationIn: "none", animationInSeconds: 3, animationOut: "none", animationOutSeconds: 3 },
      10_000
    );
    expect(t.enterMs).toBe(0);
    expect(t.exitMs).toBe(0);
    expect(t.endAtMs).toBe(10_000);
  });

  it("brings the text in after its delay and takes it out early", () => {
    const t = alertTimeline(
      {
        ...base,
        textAnimationIn: "fade_in",
        textAnimationInSeconds: 1,
        textAnimationOut: "fade_out",
        textAnimationOutSeconds: 0.5,
        textDelaySeconds: 1.5,
        textEarlyExitSeconds: 2,
      },
      10_000
    );
    expect(t.textInAtMs).toBe(1500);
    expect(t.textEnterMs).toBe(1000);
    expect(t.textOutAtMs).toBe(8000);
    expect(t.textExitMs).toBe(500);
  });

  it("has the text there from the start and to the end when nothing says otherwise", () => {
    const t = alertTimeline(base, 6000);
    expect(t.textInAtMs).toBe(0);
    expect(t.textOutAtMs).toBe(6000);
    expect(t.textEnterMs).toBe(0);
    expect(t.textExitMs).toBe(0);
  });

  it("never takes the text out before it came in, nor in after the alert left", () => {
    // A two second alert with a five second delay: the text gets no screen time.
    const late = alertTimeline({ ...base, textDelaySeconds: 5 }, 2000);
    expect(late.textInAtMs).toBe(2000);
    expect(late.textOutAtMs).toBe(2000);
    // Leaving eight seconds early on a three second alert is leaving at once.
    const early = alertTimeline({ ...base, textDelaySeconds: 1, textEarlyExitSeconds: 8 }, 3000);
    expect(early.textOutAtMs).toBe(1000);
  });
});
