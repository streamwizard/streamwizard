import { DEFAULT_THEME_ID, type BannerElement, type BuiltMessage, type MessagePicture } from "./schema";
import type { BannerLayout } from "./lettering/layout";
import { EFFECTS, styleLettering, type BannerBackdrop, type BannerFrame, type Lettering, type LetterLayer } from "./lettering/style";

// Banner backgrounds, and how each writes the words on them. The files sit in
// ../assets/themes: the bot reads them from disk, the web apps bundle them for
// the preview. Original artwork made by scripts/generate-themes.py; swap a file
// (same name) to replace one, or add a row here plus its file for a new theme.

export interface ThemeDefinition {
  id: string;
  name: string;
  category: string;
  /** File name inside assets/themes. */
  file: string;
  /** Animated themes are gifs and get a GIF badge. The bot can't write on them. */
  animated: boolean;
  /** The colour of the line next to a text block, 0xRRGGBB. */
  accent: number;
  lettering: Lettering;
}

export const THEME_CATEGORIES = [
  "Classic",
  "Anime/Manga",
  "Gaming",
  "Lo-Fi/Chill Vibes",
  "Glitch",
  "Space",
  "Minimal",
] as const;

export type ThemeCategory = (typeof THEME_CATEGORIES)[number];

const lettering = (font: Lettering["font"], ...layers: LetterLayer[]): Lettering => ({ font, layers });

/** White, with a shadow that keeps it readable on anything. */
const plain = (font: Lettering["font"], shadow: string) =>
  lettering(font, ...EFFECTS.shadow(shadow), { color: "#ffffff" });
/** Fat letters with a line around them, like the title of a comic. */
const comic = (color: string, line: string) =>
  lettering("bangers", ...EFFECTS.outline(line), { color });
/** Two colours that don't line up, like a broken screen. */
const split = (font: Lettering["font"], left: string, right: string) =>
  lettering(font, EFFECTS.softShadow("#000000"), { color: left, shift: [-0.07, 0] }, { color: right, shift: [0.07, 0.03] }, { color: "#ffffff" });
const neon = (font: Lettering["font"], color: string, light: string) =>
  lettering(font, ...EFFECTS.glow(color), { color: "#0b0221", outline: 0.05 }, { color: light });

const theme = (
  id: string,
  name: string,
  category: ThemeCategory,
  accent: number,
  letters: Lettering,
  animated = false,
): ThemeDefinition => ({ id, name, category, file: `${id}.${animated ? "gif" : "jpg"}`, animated, accent, lettering: letters });

export const THEMES: ThemeDefinition[] = [
  theme(DEFAULT_THEME_ID, "Classic", "Classic", 0x9146ff, plain("archivo", "#2a0f5c")),
  theme("streamwizard", "StreamWizard", "Classic", 0x9e7aff, {
    ...lettering("archivo", { color: "#9e7aff", blur: 0.4, opacity: 0.6 }, { color: "#ffffff" }),
    // The logo is on the left, and nothing comes close to it (docs/branding.md).
    from: 0.2,
  }),
  theme("classic-blurple", "Blurple", "Classic", 0x5865f2, plain("archivo", "#1d2470")),
  theme("classic-midnight", "Midnight", "Classic", 0x7c5cff, lettering("archivo", { color: "#7c5cff", blur: 0.4 }, { color: "#ffffff" })),
  theme("anime-sakura", "Sakura", "Anime/Manga", 0xff6fa5, comic("#ffffff", "#c2356f")),
  theme("anime-sunset", "Sunset", "Anime/Manga", 0xff8a5c, comic("#ffe08a", "#4a1650")),
  theme("anime-clouds", "Clouds", "Anime/Manga", 0x4aa8ff, comic("#ffffff", "#1c5fb0")),
  theme("anime-speedlines", "Speed lines", "Anime/Manga", 0xff7a2f, comic("#ffffff", "#8a1f1f"), true),
  theme("gaming-arcade", "Arcade", "Gaming", 0xff2e97, neon("russo", "#ff2e97", "#ffffff")),
  theme("gaming-pixels", "Pixels", "Gaming", 0x22c55e, lettering("pixel", { color: "#052e16", shift: [0.14, 0.14] }, { color: "#86efac" })),
  theme("gaming-ember", "Ember", "Gaming", 0xff6a1f, lettering("russo", { color: "#ff4d00", blur: 0.3 }, { color: "#3b0d00", shift: [0, 0.08] }, { color: "#ffe9cf" })),
  theme("gaming-neon-grid", "Neon grid", "Gaming", 0x00c2ff, neon("orbitron", "#00c2ff", "#ffffff"), true),
  theme("lofi-dusk", "Dusk", "Lo-Fi/Chill Vibes", 0xf4a98a, plain("righteous", "#3a2550")),
  theme("lofi-hills", "Misty hills", "Lo-Fi/Chill Vibes", 0x6fb3a2, plain("righteous", "#12343a")),
  theme("lofi-paper", "Paper", "Lo-Fi/Chill Vibes", 0xc98b6b, lettering("righteous", { color: "#fff7e8", shift: [0.04, 0.05] }, { color: "#5b3a2a" })),
  theme("lofi-rain", "Rain", "Lo-Fi/Chill Vibes", 0x6b8fb5, plain("righteous", "#16202e"), true),
  theme("glitch-rgb", "RGB split", "Glitch", 0x00dcff, split("russo", "#ff0050", "#00dcff")),
  theme("glitch-scanlines", "Scanlines", "Glitch", 0x00ff9c, neon("orbitron", "#00ff9c", "#d6ffee")),
  theme("glitch-signal", "Lost signal", "Glitch", 0x18c8d8, split("orbitron", "#ff0050", "#00dcff"), true),
  theme("space-nebula", "Nebula", "Space", 0xb06bff, neon("orbitron", "#b06bff", "#ffffff")),
  theme("space-planet", "Planet", "Space", 0xff9d5c, plain("orbitron", "#1a0b2e")),
  theme("space-stars", "Starfield", "Space", 0x5b7cff, plain("orbitron", "#050816"), true),
  theme("minimal-slate", "Slate", "Minimal", 0x9146ff, lettering("bebas", { color: "#ffffff" })),
  theme("minimal-cream", "Cream", "Minimal", 0x2b2622, lettering("bebas", { color: "#2b2622" })),
];

const BY_ID = new Map(THEMES.map((t) => [t.id, t]));

export const isKnownTheme = (id: string): boolean => BY_ID.has(id);

/** Falls back to the default theme, so a removed theme never leaves a banner without an image. */
export function getTheme(id: string): ThemeDefinition {
  const found = BY_ID.get(id) ?? BY_ID.get(DEFAULT_THEME_ID);
  if (!found) throw new Error("The default theme is missing from THEMES");
  return found;
}

/** A picture that has to be loaded. */
export type BannerImageSource = { kind: "upload"; url: string } | { kind: "theme"; theme: ThemeDefinition };
/** Colours are drawn, see bannerWords. */
export type BannerSource = BannerImageSource | { kind: "colors" };

/** What a banner is made on: its own colours, else its own upload, else the message theme. */
export function resolveBannerSource(banner: BannerElement, message: Pick<BuiltMessage, "themeId">): BannerSource {
  if (banner.backdrop?.colors) return { kind: "colors" };
  if (banner.image) return { kind: "upload", url: banner.image.url };
  return { kind: "theme", theme: getTheme(message.themeId) };
}

/** A gif has many pictures, so nothing can be written on it. */
const isAnimated = (source: BannerSource): boolean =>
  source.kind === "theme" ? source.theme.animated : source.kind === "upload" && /\.gif$/i.test(source.url.split("?")[0] ?? "");

/** Whether the banner's picture moves, so that its words can't be on it. */
export const isMovingBanner = (banner: BannerElement, message: Pick<BuiltMessage, "themeId">): boolean =>
  isAnimated(resolveBannerSource(banner, message));

export interface BannerWords {
  /** Empty when there is only somebody's picture on it, or only a backdrop. */
  text: string;
  subtitle?: string;
  lettering: Lettering;
  /** The picture next to the words. */
  portrait?: MessagePicture;
  frame?: BannerFrame;
  layout?: BannerLayout;
  backdrop?: BannerBackdrop;
  tall?: boolean;
}

/** What is drawn on a banner's picture, or instead of it, and how. Null when the picture goes out as it is. */
export function bannerWords(banner: BannerElement, message: Pick<BuiltMessage, "themeId">): BannerWords | null {
  if (isMovingBanner(banner, message)) return null;
  const { picture, frame, layout, image, backdrop, tall } = banner;
  const lines = banner.drawText ? [banner.text.trim(), banner.subtitle?.trim() ?? ""].filter(Boolean) : [];
  const hasBackdrop = Boolean(backdrop?.colors || backdrop?.dim || backdrop?.border);
  if (lines.length === 0 && !picture && !hasBackdrop && !tall) return null;
  const [text = "", subtitle] = lines;
  const lettering = styleLettering(getTheme(message.themeId).lettering, banner.style);
  return {
    text,
    ...(subtitle && { subtitle }),
    // Without the theme's own picture, or with only the middle of it, the words look the same but have the whole width.
    lettering: image || backdrop?.colors || tall ? { ...lettering, from: undefined } : lettering,
    ...(picture && { portrait: picture }),
    ...(picture && frame && { frame }),
    ...(layout && { layout }),
    ...(hasBackdrop && { backdrop }),
    ...(tall && { tall }),
  };
}

/** What somebody who can't see the banner gets to hear. */
export const bannerAltText = ({ text, subtitle = "" }: Pick<BannerElement, "text" | "subtitle">): string =>
  [text.trim(), subtitle.trim()].filter(Boolean).join(". ");

export function themesByCategory(themes: readonly ThemeDefinition[] = THEMES): [string, ThemeDefinition[]][] {
  const groups = new Map<string, ThemeDefinition[]>();
  for (const item of themes) groups.set(item.category, [...(groups.get(item.category) ?? []), item]);
  return [...groups];
}
