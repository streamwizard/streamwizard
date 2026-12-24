import { z } from "zod";
import {
  ALERT_ENTER_ANIMATIONS,
  ALERT_EXIT_ANIMATIONS,
  ALERT_HIGHLIGHT_ANIMATIONS,
  type AlertEnterAnimation,
  type AlertExitAnimation,
} from "./alert-animations";
import { DEFAULT_GOOGLE_FONT_FAMILY, isValidGoogleFontFamilyName } from "../../types/base";
import { resolvedTextWidgetFontFamily } from "../../types/widgets";
import { googleFontFamilySchema, hexColorSchema } from "../../lib/config-schemas";
import { clamped, text, type NumberRange } from "../../lib/config-values";

/**
 * How one alert looks, sounds and moves: media, copy, timing and look & feel.
 * The alert for an event has one, and so does each of its variations.
 *
 * `ALERT_SETTINGS` is the one place a setting is added. The type, the save
 * schema, the defaults, what is read from a stored alert and what "Use this
 * look for all alerts" copies all follow from it. Only its field in the
 * settings panel is made by hand.
 */

export const ALERT_MEDIA_KINDS = ["", "image", "video"] as const;
export type AlertMediaKind = (typeof ALERT_MEDIA_KINDS)[number];

export const ALERT_DURATION_MODES = ["fixed", "media"] as const;
/** fixed: `durationSeconds` on screen · media: as long as the video itself runs */
export type AlertDurationMode = (typeof ALERT_DURATION_MODES)[number];

export const ALERT_LAYOUTS = ["stacked", "row", "overlay"] as const;
/** stacked: media above text · row: media beside text · overlay: text over media */
export type AlertLayout = (typeof ALERT_LAYOUTS)[number];

export const ALERT_ANIMATIONS_IN = ALERT_ENTER_ANIMATIONS;
export type AlertAnimationIn = AlertEnterAnimation;

export const ALERT_ANIMATIONS_OUT = ALERT_EXIT_ANIMATIONS;
export type AlertAnimationOut = AlertExitAnimation;

/** Longest any one animation, text delay or early text exit can be set to. */
export const ALERT_ANIMATION_MAX_SECONDS = 10;

/** Most characters of custom CSS one alert keeps. */
export const ALERT_CUSTOM_CSS_MAX_LENGTH = 5000;

/** Ranges for the spacing settings, shared with the panel. */
export const ALERT_TYPOGRAPHY_LIMITS = {
  lineHeight: { min: 0.8, max: 2.5 },
  letterSpacing: { min: -5, max: 20 },
  wordSpacing: { min: -10, max: 40 },
  messageFontScale: { min: 0.3, max: 1 },
} as const;

/**
 * The five entrances and three exits the alert box had before it took the full
 * effect list, and the effect each one is now. A saved alert still on one of
 * these is read as its nearest equivalent, at the speed it always had.
 */
const LEGACY_ANIMATIONS_IN: Record<string, AlertAnimationIn> = {
  fade: "fade_in",
  slide_up: "fade_in_up",
  slide_down: "fade_in_down",
  zoom: "zoom_in",
  bounce: "bounce_in",
};
const LEGACY_ANIMATIONS_OUT: Record<string, AlertAnimationOut> = {
  fade: "fade_out",
  slide_down: "fade_out_down",
  zoom: "zoom_out",
};

/** A saved entrance as a current one; anything unknown comes back as `fallback`. */
export function migrateAlertAnimationIn(value: unknown, fallback: AlertAnimationIn): AlertAnimationIn {
  if (typeof value !== "string") return fallback;
  if ((ALERT_ENTER_ANIMATIONS as readonly string[]).includes(value)) return value as AlertAnimationIn;
  return LEGACY_ANIMATIONS_IN[value] ?? fallback;
}

/** A saved exit as a current one; anything unknown comes back as `fallback`. */
export function migrateAlertAnimationOut(value: unknown, fallback: AlertAnimationOut): AlertAnimationOut {
  if (typeof value !== "string") return fallback;
  if ((ALERT_EXIT_ANIMATIONS as readonly string[]).includes(value)) return value as AlertAnimationOut;
  return LEGACY_ANIMATIONS_OUT[value] ?? fallback;
}

type StoredAlert = Record<string, unknown>;

/** What a setting holds. It always has a value, also when saving it is optional. */
type Value<Schema extends z.ZodType> = NonNullable<z.output<Schema>>;

interface AlertSetting<Schema extends z.ZodType> {
  /** What may be saved. Its default is what a new alert has. */
  schema: Schema;
  /** Part of what "Use this look for all alerts" copies: how an alert looks and moves, never what it says or plays. */
  look: boolean;
  /**
   * Whether an alert already on screen takes a change over: how its text reads
   * and looks. Media, sound and every length stay as they were when it started,
   * since its timers and its video are already running on them.
   */
  live: boolean;
  /**
   * Reads it from a stored alert, for a value that is moved into range or
   * renamed. Without it a value the schema doesn't take gives the fallback.
   */
  read?: (stored: unknown, fallback: Value<Schema>, alert: StoredAlert) => Value<Schema>;
}

const setting = <Schema extends z.ZodType>(definition: AlertSetting<Schema>) => definition;

const share: NumberRange = { min: 0, max: 1 };
const within = ({ min, max }: NumberRange) => z.number().min(min).max(max);
const readShare = (stored: unknown, fallback: number) => clamped(stored, share, fallback);
const readString = (stored: unknown, fallback: string) => (typeof stored === "string" ? stored : fallback);
const readFilled = (stored: unknown, fallback: string) => readString(stored, "") || fallback;

/** A number kept in range and rounded to `places` decimals. */
const readRounded = (range: NumberRange, places: number) => (stored: unknown, fallback: number) => {
  const value = clamped(stored, range, NaN);
  return Number.isNaN(value) ? fallback : Math.round(value * 10 ** places) / 10 ** places;
};

const template = setting({ schema: z.string().max(200).default(""), look: false, live: true });

/**
 * Seconds for an animation. Hundredths, not the tenths the editor steps in, so
 * the 0.35 s exit every alert always had survives.
 */
const seconds = (initial: number) =>
  setting({
    schema: within({ min: 0, max: ALERT_ANIMATION_MAX_SECONDS }).default(initial),
    look: true,
    live: false,
    read: readRounded({ min: 0, max: ALERT_ANIMATION_MAX_SECONDS }, 2),
  });

// The animations are preprocessed, not a bare enum: a box saved before the
// full effect list still holds one of the old names, and must keep saving.
const entrance = (initial: AlertAnimationIn) =>
  setting({
    schema: z.preprocess((value) => migrateAlertAnimationIn(value, initial), z.enum(ALERT_ANIMATIONS_IN)),
    look: true,
    live: false,
    read: migrateAlertAnimationIn,
  });
const exit = (initial: AlertAnimationOut) =>
  setting({
    schema: z.preprocess((value) => migrateAlertAnimationOut(value, initial), z.enum(ALERT_ANIMATIONS_OUT)),
    look: true,
    live: false,
    read: migrateAlertAnimationOut,
  });

const textColor = (initial: string) =>
  setting({ schema: hexColorSchema.default(initial), look: true, live: true, read: readString });

const spacing = (range: NumberRange, places: number, initial: number) =>
  setting({ schema: within(range).default(initial), look: true, live: true, read: readRounded(range, places) });

const ALERT_SETTINGS = {
  /**
   * CDN URL from the media library. Empty = no media, except on an alert whose
   * media used to be the widget's: there it is the fallback.
   */
  mediaUrl: setting({ schema: z.string().max(2000).default(""), look: false, live: false, read: readFilled }),
  mediaKind: setting({
    schema: z.enum(ALERT_MEDIA_KINDS).default(""),
    look: false,
    live: false,
    // Says something about the stored media, so it never comes without it.
    read: (stored, fallback, alert) => {
      if (!readFilled(alert.mediaUrl, "")) return fallback;
      return stored === "image" || stored === "video" ? stored : "";
    },
  }),
  /** CDN URL from the media library. Empty = no sound. */
  soundUrl: setting({ schema: z.string().max(2000).default(""), look: false, live: false, read: readFilled }),
  /** 0–1. The sound file's volume. */
  volume: setting({ schema: within(share).default(0.8), look: false, live: false, read: readShare }),
  /**
   * 0–1. The video's own audio. Saved without a default: for an alert from
   * before it existed `normalizeAlertWidgetConfig` works out what it was.
   */
  videoVolume: setting({ schema: within(share).optional(), look: false, live: false, read: readShare }),
  /** e.g. `{name} just followed!` */
  titleTemplate: template,
  /** Secondary line; empty = hidden. `{message}` shows the viewer's message. */
  messageTemplate: template,
  /** Seconds on screen. Ignored while `durationMode` is `media`. */
  durationSeconds: setting({
    schema: z.number().min(0).max(60).default(6),
    look: false,
    live: false,
    // 0 used to mean "inherit the widget duration" — keep those alerts sane.
    read: (stored, fallback) =>
      typeof stored === "number" && stored > 0 ? readRounded({ min: 1, max: 60 }, 0)(stored, fallback) : fallback,
  }),
  /**
   * `media` holds the alert for the video's own length instead of
   * `durationSeconds`, and falls back to it when there is no video or its
   * length never resolves.
   */
  durationMode: setting({ schema: z.enum(ALERT_DURATION_MODES).default("fixed"), look: false, live: false }),

  layout: setting({ schema: z.enum(ALERT_LAYOUTS).default("stacked"), look: true, live: true }),

  // The speeds are the ones the alert box always had, back when they could not be set.
  /** How the whole alert, media and text together, comes on. */
  animationIn: entrance("zoom_in"),
  /** Seconds the entrance takes. It runs inside `durationSeconds`, from 0. */
  animationInSeconds: seconds(0.5),
  /** How the whole alert leaves. */
  animationOut: exit("fade_out"),
  /** Seconds the exit takes. It runs after `durationSeconds`, so it adds to the time on screen. */
  animationOutSeconds: seconds(0.35),

  /** The text's own entrance, on its own schedule inside the alert's. */
  textAnimationIn: entrance("none"),
  textAnimationInSeconds: seconds(1),
  textAnimationOut: exit("none"),
  textAnimationOutSeconds: seconds(1),
  /** Seconds after the alert appears before its text does. */
  textDelaySeconds: seconds(0),
  /** Seconds before the alert's exit that its text leaves. */
  textEarlyExitSeconds: seconds(0),
  /** What `{name}` and `{amount}` keep doing in the title while it shows. */
  highlightAnimation: setting({ schema: z.enum(ALERT_HIGHLIGHT_ANIMATIONS).default("none"), look: true, live: true }),

  fontFamily: setting({
    schema: z.preprocess(
      (value) =>
        typeof value === "string" && isValidGoogleFontFamilyName(value) ? value.trim() : DEFAULT_GOOGLE_FONT_FAMILY,
      googleFontFamilySchema
    ),
    look: true,
    live: true,
    read: (stored, fallback) =>
      typeof stored === "string" ? resolvedTextWidgetFontFamily({ fontFamily: stored }) : fallback,
  }),
  fontSize: setting({
    schema: z.number().min(8).max(200).default(32),
    look: true,
    live: true,
    read: (stored, fallback) =>
      typeof stored === "number" && stored >= 8 && stored <= 200 ? Math.round(stored) : fallback,
  }),
  fontWeight: setting({
    schema: z.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700)]).default(700),
    look: true,
    live: true,
  }),
  align: setting({ schema: z.enum(["left", "center", "right"]).default("center"), look: true, live: true }),
  titleColor: textColor("#ffffff"),
  messageColor: textColor("#d4d4d8"),
  /** Highlights `{name}` and `{amount}` inside the title. */
  accentColor: textColor("#9e7aff"),
  textShadow: setting({ schema: z.boolean().default(true), look: true, live: true }),
  // The defaults are what the alert box always rendered, before these could be set.
  /** The title's line height; the second line sits 0.1 looser, as it always has. */
  lineHeight: spacing(ALERT_TYPOGRAPHY_LIMITS.lineHeight, 2, 1.2),
  /** px between letters, on both lines. */
  letterSpacing: spacing(ALERT_TYPOGRAPHY_LIMITS.letterSpacing, 1, 0),
  /** px added between words, on both lines. */
  wordSpacing: spacing(ALERT_TYPOGRAPHY_LIMITS.wordSpacing, 1, 0),
  /** The second line's size as a share of `fontSize`. */
  messageFontScale: spacing(ALERT_TYPOGRAPHY_LIMITS.messageFontScale, 2, 0.6),
  /**
   * The streamer's own CSS for this alert, scoped to its box by `scopeCss`.
   * Targets the documented `data-part` hooks; see ALERT_CSS_PARTS.
   */
  customCss: setting({
    schema: z.string().max(ALERT_CUSTOM_CSS_MAX_LENGTH).default(""),
    look: true,
    live: true,
    read: (stored, fallback) => text(stored, ALERT_CUSTOM_CSS_MAX_LENGTH, fallback),
  }),
};

type AlertSettings = typeof ALERT_SETTINGS;
type AlertSettingKey = keyof AlertSettings;
type AlertSettingSchemas = { [Key in AlertSettingKey]: AlertSettings[Key]["schema"] };

export type AlertPresentation = { [Key in AlertSettingKey]: Value<AlertSettingSchemas[Key]> };

/** Every setting, for lifting a presentation out of a larger object. */
export const ALERT_PRESENTATION_KEYS = Object.keys(ALERT_SETTINGS) as AlertSettingKey[];

/** What "Use this look for all alerts" copies. */
export const ALERT_LOOK_KEYS = ALERT_PRESENTATION_KEYS.filter((key) => ALERT_SETTINGS[key].look);

/** What an alert already on screen takes from the settings as they change. */
export const ALERT_LIVE_KEYS = ALERT_PRESENTATION_KEYS.filter((key) => ALERT_SETTINGS[key].live);

/** An object with one value per setting, so none can be left out. */
function perSetting<Values extends Record<AlertSettingKey, unknown>>(
  value: (key: AlertSettingKey) => Values[AlertSettingKey]
): Values {
  return Object.fromEntries(ALERT_PRESENTATION_KEYS.map((key) => [key, value(key)])) as Values;
}

/** How a presentation is saved; shared by an alert and its variations. */
export const alertPresentationSchema = z.object(perSetting<AlertSettingSchemas>((key) => ALERT_SETTINGS[key].schema));

/** What a new alert has, for every setting whose schema says so. */
export const ALERT_PRESENTATION_DEFAULTS = perSetting<{ [Key in AlertSettingKey]: z.output<AlertSettingSchemas[Key]> }>(
  (key) => ALERT_SETTINGS[key].schema.parse(undefined)
);

/** Just the presentation of an alert or variation, as its own object. */
export function alertPresentationOf(source: AlertPresentation): AlertPresentation {
  return perSetting<AlertPresentation>((key) => source[key]);
}

/** One setting of a stored alert, or the fallback when it isn't there or can't be used. */
export function readAlertSetting<Key extends AlertSettingKey>(
  key: Key,
  alert: StoredAlert,
  fallback: AlertPresentation
): AlertPresentation[Key] {
  const { schema, read } = ALERT_SETTINGS[key] as unknown as AlertSetting<z.ZodType<AlertPresentation[Key]>>;
  const stored = alert[key];
  if (read) return read(stored, fallback[key], alert);
  const parsed = stored === undefined ? null : schema.safeParse(stored);
  return parsed?.success ? parsed.data : fallback[key];
}

/** The presentation of a stored alert, with `fallback` for what isn't there or can't be used. */
export function readAlertPresentation(alert: StoredAlert, fallback: AlertPresentation): AlertPresentation {
  return perSetting<AlertPresentation>((key) => readAlertSetting(key, alert, fallback));
}
