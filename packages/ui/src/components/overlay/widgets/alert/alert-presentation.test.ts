import { describe, expect, it } from "bun:test";
import {
  ALERT_EVENT_TYPES,
  alertLiveLook,
  applyAlertLookToAll,
  createDefaultAlertWidgetConfig,
  normalizeAlertWidgetConfig,
} from "./alert-widget-config";
import {
  ALERT_LIVE_KEYS,
  ALERT_LOOK_KEYS,
  ALERT_PRESENTATION_KEYS,
  alertPresentationOf,
  type AlertPresentation,
} from "./alert-presentation";
import { alertWidgetItemConfigSchema } from "../../../../overlay-schemas";

/** What a new alert has, apart from its texts. */
const NEW_LOOK = {
  mediaUrl: "",
  mediaKind: "",
  soundUrl: "",
  volume: 0.8,
  videoVolume: 0.8,
  durationSeconds: 6,
  durationMode: "fixed",
  layout: "stacked",
  animationIn: "zoom_in",
  animationInSeconds: 0.5,
  animationOut: "fade_out",
  animationOutSeconds: 0.35,
  textAnimationIn: "none",
  textAnimationInSeconds: 1,
  textAnimationOut: "none",
  textAnimationOutSeconds: 1,
  textDelaySeconds: 0,
  textEarlyExitSeconds: 0,
  highlightAnimation: "none",
  fontFamily: "Inter",
  fontSize: 32,
  fontWeight: 700,
  align: "center",
  titleColor: "#ffffff",
  messageColor: "#d4d4d8",
  accentColor: "#9e7aff",
  textShadow: true,
  lineHeight: 1.2,
  letterSpacing: 0,
  wordSpacing: 0,
  messageFontScale: 0.6,
  customCss: "",
} as const;

/** Every setting on something else than what a new alert has. */
const FULL: AlertPresentation = {
  mediaUrl: "https://cdn.example/a.webm",
  mediaKind: "video",
  soundUrl: "https://cdn.example/a.mp3",
  volume: 0.25,
  videoVolume: 0.4,
  titleTemplate: "{name} is here",
  messageTemplate: "Hi {name}",
  durationSeconds: 11,
  durationMode: "media",
  layout: "row",
  animationIn: "bounce_in",
  animationInSeconds: 0.75,
  animationOut: "zoom_out",
  animationOutSeconds: 1.25,
  textAnimationIn: "fade_in_up",
  textAnimationInSeconds: 2,
  textAnimationOut: "fade_out_down",
  textAnimationOutSeconds: 3,
  textDelaySeconds: 0.5,
  textEarlyExitSeconds: 0.6,
  highlightAnimation: "bounce",
  fontFamily: "Roboto",
  fontSize: 48,
  fontWeight: 500,
  align: "left",
  titleColor: "#112233",
  messageColor: "#abc",
  accentColor: "#445566",
  textShadow: false,
  lineHeight: 1.55,
  letterSpacing: 2.5,
  wordSpacing: -3,
  messageFontScale: 0.85,
  customCss: ".x { color: red; }",
};

const alert = (stored: unknown, event: "follow" | "resub" | "cheer" = "follow", widget: object = {}) =>
  normalizeAlertWidgetConfig({ ...widget, variants: { [event]: stored } }).variants[event];

describe("stored settings are read as they always were", () => {
  it("nothing stored gives what a new alert has", () => {
    for (const stored of [undefined, null, {}, "x"]) {
      expect(alert(stored)).toMatchObject({
        ...NEW_LOOK,
        enabled: true,
        minAmount: 0,
        variations: [],
        randomPick: false,
        titleTemplate: "{name} just followed!",
        messageTemplate: "",
      });
    }
    expect(alertPresentationOf(normalizeAlertWidgetConfig({}).variants.cheer)).toEqual(
      alertPresentationOf(createDefaultAlertWidgetConfig().variants.cheer)
    );
  });

  it("a full set comes back unchanged", () => {
    expect(alertPresentationOf(alert(FULL))).toEqual(FULL);
  });

  it("a widget from when the look was the widget's own passes it on to every alert", () => {
    const old = normalizeAlertWidgetConfig({
      gapSeconds: 2,
      mediaUrl: "https://cdn.example/old.png",
      mediaKind: "image",
      soundUrl: "https://cdn.example/old.mp3",
      durationSeconds: 9.4,
      layout: "overlay",
      animationIn: "slide_up",
      animationOut: "zoom",
      fontFamily: " Open Sans ",
      fontSize: 40.4,
      fontWeight: 600,
      align: "right",
      titleColor: "red",
      messageColor: "#000",
      accentColor: "#111111",
      textShadow: false,
      variants: {
        follow: { enabled: false, titleTemplate: "Welcome {name}", durationSeconds: 0, volume: 0.5 },
        cheer: { minAmount: 99.6, mediaUrl: "https://cdn.example/cheer.webm", mediaKind: "gif", soundUrl: "" },
      },
    }).variants;
    const shared = {
      ...NEW_LOOK,
      mediaUrl: "https://cdn.example/old.png",
      mediaKind: "image",
      soundUrl: "https://cdn.example/old.mp3",
      videoVolume: 0,
      durationSeconds: 9,
      layout: "overlay",
      animationIn: "fade_in_up",
      animationOut: "zoom_out",
      fontFamily: "Open Sans",
      fontSize: 40,
      fontWeight: 600,
      align: "right",
      titleColor: "red",
      messageColor: "#000",
      accentColor: "#111111",
      textShadow: false,
    };
    expect(old.follow).toMatchObject({ ...shared, enabled: false, titleTemplate: "Welcome {name}", volume: 0.5 });
    expect(old.cheer).toMatchObject({
      ...shared,
      minAmount: 100,
      mediaUrl: "https://cdn.example/cheer.webm",
      mediaKind: "",
    });
    expect(old.raid).toMatchObject(shared);
  });

  it("a value out of range or of the wrong kind is moved or left out, never the whole alert", () => {
    expect(
      alert({
        mediaKind: "video",
        volume: 7,
        videoVolume: -1,
        titleTemplate: "x".repeat(201),
        messageTemplate: 5,
        durationSeconds: 90,
        durationMode: "loop",
        layout: "grid",
        animationIn: "nope",
        animationInSeconds: 99,
        animationOut: "fade",
        animationOutSeconds: 0.123456,
        textAnimationIn: "zoom",
        textDelaySeconds: -4,
        textEarlyExitSeconds: "1",
        highlightAnimation: null,
        fontFamily: "<b>",
        fontSize: 500,
        fontWeight: 650,
        align: "justify",
        titleColor: 0,
        messageColor: "not a color",
        textShadow: "yes",
        lineHeight: 9,
        letterSpacing: 1.26,
        wordSpacing: -99,
        messageFontScale: 0.666,
        customCss: "a".repeat(6000),
      })
    ).toMatchObject({
      ...NEW_LOOK,
      volume: 1,
      videoVolume: 0,
      titleTemplate: "{name} just followed!",
      messageTemplate: "",
      durationSeconds: 60,
      animationInSeconds: 10,
      animationOutSeconds: 0.12,
      textAnimationIn: "zoom_in",
      messageColor: "not a color",
      lineHeight: 2.5,
      letterSpacing: 1.3,
      wordSpacing: -10,
      messageFontScale: 0.67,
      customCss: "a".repeat(5000),
    });
  });

  it("a video from before it had its own volume keeps sounding as it did", () => {
    expect(alert({ volume: 0.3 }).videoVolume).toBe(0.3);
    expect(alert({ volume: 0.3, soundUrl: "https://cdn.example/a.mp3" }).videoVolume).toBe(0);
    expect(alert({ volume: 0.3, soundUrl: "" }, "follow", { soundUrl: "https://cdn.example/w.mp3" }).videoVolume).toBe(0);
  });

  it("the old default title of a resub becomes the new one, on a resub only", () => {
    const titleTemplate = "{name} subscribed for {amount} months in a row!";
    expect(alert({ titleTemplate }, "resub").titleTemplate).toBe(
      createDefaultAlertWidgetConfig().variants.resub.titleTemplate
    );
    expect(alert({ titleTemplate }, "cheer").titleTemplate).toBe(titleTemplate);
  });
});

describe("every setting is known everywhere", () => {
  const defaults = createDefaultAlertWidgetConfig();
  const differs = ALERT_PRESENTATION_KEYS.filter((key) => FULL[key] !== defaults.variants.follow[key]);

  it("has a value in this test that no new alert has", () => {
    expect(Object.keys(FULL).sort()).toEqual([...ALERT_PRESENTATION_KEYS].sort());
    expect(differs).toEqual([...ALERT_PRESENTATION_KEYS]);
  });

  it("a new alert has a value for it", () => {
    for (const event of ALERT_EVENT_TYPES) {
      for (const key of ALERT_PRESENTATION_KEYS) expect(defaults.variants[event][key]).toBeDefined();
    }
  });

  it("is still there after a save, on the alert and on a variation of it", () => {
    const variation = { id: "v1", name: "Big", enabled: true, chance: 100, match: "all", conditions: [], settings: FULL };
    const saved = alertWidgetItemConfigSchema.parse({
      ...defaults,
      variants: { ...defaults.variants, cheer: { ...defaults.variants.cheer, ...FULL, variations: [variation] } },
    });
    const { cheer } = normalizeAlertWidgetConfig(saved).variants;
    expect(alertPresentationOf(cheer)).toEqual(FULL);
    expect(cheer.variations[0]!.settings).toEqual(FULL);
  });
});

describe("what a setting is part of", () => {
  const content = ["mediaUrl", "mediaKind", "soundUrl", "volume", "videoVolume", "titleTemplate", "messageTemplate", "durationSeconds", "durationMode"] as const;
  const motion = [
    "animationIn", "animationInSeconds", "animationOut", "animationOutSeconds",
    "textAnimationIn", "textAnimationInSeconds", "textAnimationOut", "textAnimationOutSeconds",
    "textDelaySeconds", "textEarlyExitSeconds",
  ] as const;
  /** The settings above, so a new one is free to be part of either. */
  const known = Object.keys({ ...NEW_LOOK, titleTemplate: "", messageTemplate: "" }) as (keyof AlertPresentation)[];
  const changed = {
    ...createDefaultAlertWidgetConfig(),
    variants: { ...createDefaultAlertWidgetConfig().variants, follow: { ...createDefaultAlertWidgetConfig().variants.follow, ...FULL } },
  };

  it("the look goes to every alert; what one says, plays and how long it shows doesn't", () => {
    const { raid } = applyAlertLookToAll(changed, "follow").variants;
    const { raid: before } = changed.variants;
    for (const key of known) {
      const stays = (content as readonly string[]).includes(key);
      expect(raid[key]).toBe(stays ? before[key] : FULL[key]);
      expect((ALERT_LOOK_KEYS as readonly string[]).includes(key)).toBe(!stays);
    }
  });

  it("an alert on screen takes over its text and look; media, sound and every length stay", () => {
    const started = alertPresentationOf(createDefaultAlertWidgetConfig().variants.follow);
    const now = alertLiveLook(changed, "follow", null, started);
    for (const key of known) {
      const text = key === "titleTemplate" || key === "messageTemplate";
      const stays = !text && ([...content, ...motion] as string[]).includes(key);
      expect(now[key]).toBe(stays ? started[key] : FULL[key]);
      expect((ALERT_LIVE_KEYS as readonly string[]).includes(key)).toBe(!stays);
    }
  });
});
