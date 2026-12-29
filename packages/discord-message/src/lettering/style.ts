import type { LetteringFont } from "./glyphs";

/** The words, once, in one colour. Every size counts in heights of a capital, so it grows with the words. */
export interface LetterLayer {
  color: string;
  /** Runs into this one, from the top to the bottom. */
  colorEnd?: string;
  /** Moves this layer: down and to the right. */
  shift?: readonly [right: number, down: number];
  /** A line around the letters, on top of their own colour. */
  outline?: number;
  /** How far it fades out. For a glow or a soft shadow. */
  blur?: number;
  opacity?: number;
}

/** How a theme writes the words on its banners. Only data, so a list of themes doesn't bring the letters along. */
export interface Lettering {
  font: LetteringFont;
  /** From the bottom to the top. */
  layers: readonly LetterLayer[];
  /** Where the words may start, as a part of the width. For a picture with something on its left side. */
  from?: number;
  /** 1 is the usual size. Words that don't fit get smaller whatever this is. */
  size?: number;
  /** Extra room between the letters, from 0 to 1. */
  spacing?: number;
  /** For the line under the words. It has the same layers when left out, and 1 is its usual size. */
  subtitle?: { layers?: readonly LetterLayer[]; size?: number };
}

/** The fonts a streamer can pick, by what they look like. */
export const BANNER_FONTS = ["archivo", "bebas", "russo", "righteous", "bangers", "orbitron", "pixel"] as const satisfies readonly LetteringFont[];

/** What is around the letters. "shadow" is soft, "hard" has a sharp edge, and "depth" makes blocks of them. */
export const BANNER_EFFECTS = ["none", "shadow", "hard", "depth", "outline", "glow"] as const;
export type BannerEffect = (typeof BANNER_EFFECTS)[number];

/** Which way a shadow falls. It always goes down as well. */
export const SHADOW_SIDES = ["left", "down", "right"] as const;
export type ShadowSide = (typeof SHADOW_SIDES)[number];

/** How strong an effect can be made, in percent of the usual. */
export const EFFECT_STRENGTH = { min: 50, max: 200 } as const;

/** How big the words can be made, in percent of what they are by themselves. */
export const TEXT_SIZE = { min: 50, max: 150 } as const;
export const SUBTITLE_SIZE = { min: 50, max: 200 } as const;
/** Extra room between the letters, in percent of the most there can be. */
export const TEXT_SPACING = { min: 0, max: 100 } as const;

/** The outline of somebody's picture on a banner. */
export const FRAME_SHAPES = ["round", "rounded", "square"] as const;
export const FRAME_LINES = ["thin", "normal", "thick"] as const;
export const FRAME_EFFECTS = ["shadow", "glow"] as const;
export const FRAME_SIZE = { min: 60, max: 120 } as const;

/** How somebody's picture looks on a banner. Without anything: round, with a line around it. Where it is, is in BannerLayout. */
export interface BannerFrame {
  shape?: (typeof FRAME_SHAPES)[number];
  /** In percent of the usual size. */
  size?: number;
  line?: boolean;
  /** How thick that line is. */
  lineWidth?: (typeof FRAME_LINES)[number];
  /** 0xRRGGBB, of the line. The colour of the words when left out. */
  color?: number;
  effect?: (typeof FRAME_EFFECTS)[number];
  /** 0xRRGGBB. */
  effectColor?: number;
}

/** How dark a background can be made, in percent. Black would leave nothing of it. */
export const MAX_DIM = 80;

/** How two colours run into each other. */
export const BACKDROP_FLOWS = ["diagonal", "across", "down", "round"] as const;
export type BackdropFlow = (typeof BACKDROP_FLOWS)[number];

/** A line along the edge of a banner. */
export const BORDER_WIDTHS = ["thin", "thick"] as const;

/** What is behind the words. */
export interface BannerBackdrop {
  /** 0xRRGGBB: one colour, or two that run into each other. They take the place of the picture. */
  colors?: number[];
  /** From corner to corner when left out. */
  flow?: BackdropFlow;
  /** How much of `dimColor` goes over it, in percent. */
  dim?: number;
  /** 0xRRGGBB. Black when left out. */
  dimColor?: number;
  border?: { color: number; width: (typeof BORDER_WIDTHS)[number] };
}

/** What somebody picked for one banner. What isn't picked follows the theme. */
export interface BannerStyle {
  font?: LetteringFont;
  /** 0xRRGGBB. */
  color?: number;
  /** The words run from `color` at the top into this one. */
  colorEnd?: number;
  /** Of the line under the words. The same as the words when left out. */
  subtitleColor?: number;
  effect?: BannerEffect;
  /** One that can be read with the words when left out. These three do nothing for the effect of a theme. */
  effectColor?: number;
  /** In percent, see EFFECT_STRENGTH. */
  strength?: number;
  shadowSide?: ShadowSide;
  /** In percent, see TEXT_SIZE. */
  size?: number;
  subtitleSize?: number;
  spacing?: number;
}

const softShadow = (color: string, opacity = 0.7): LetterLayer => ({ color, blur: 0.14, shift: [0, 0.08], opacity });

const TO_THE_SIDE: Record<ShadowSide, number> = { left: -1, down: 0, right: 1 };
/** Of a shadow nobody picked a side for. */
export const USUAL_SHADOW_SIDE = { shadow: "down", hard: "right", depth: "right" } as const satisfies Partial<Record<BannerEffect, ShadowSide>>;
/** So many layers that their edges look like one. */
const DEPTH_LAYERS = 8;

/** The layers under the letters, for every effect. The themes are made of the same ones. */
export const EFFECTS = {
  softShadow,
  shadow: (color: string, strong = 1, side: ShadowSide = USUAL_SHADOW_SIDE.shadow): LetterLayer[] => {
    const right = TO_THE_SIDE[side] * strong;
    return [
      { color, blur: 0.14 * strong, shift: [right * 0.08, 0.08 * strong], opacity: 0.85 },
      { color, shift: [right * 0.07, 0.07 * strong] },
    ];
  },
  hard: (color: string, strong = 1, side: ShadowSide = USUAL_SHADOW_SIDE.hard): LetterLayer[] => [{ color, shift: [TO_THE_SIDE[side] * 0.09 * strong, 0.09 * strong] }],
  depth: (color: string, strong = 1, side: ShadowSide = USUAL_SHADOW_SIDE.depth): LetterLayer[] =>
    Array.from({ length: DEPTH_LAYERS }, (_, i) => {
      const far = (DEPTH_LAYERS - i) * 0.025 * strong;
      return { color, shift: [TO_THE_SIDE[side] * far, far] };
    }),
  outline: (color: string, strong = 1): LetterLayer[] => [{ color, outline: 0.1 * strong, shift: [0.05, 0.08] }, { color, outline: 0.09 * strong }],
  glow: (color: string, strong = 1): LetterLayer[] => [{ color, blur: 0.35 * strong }, { color, blur: 0.12 * strong }],
};

export const colorHex = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

function isDark(color: string): boolean {
  const [red = 0, green = 0, blue = 0] = (color.slice(1).match(/../g) ?? []).map((part) => parseInt(part, 16));
  return red * 0.3 + green * 0.59 + blue * 0.11 < 110;
}

/** What an effect is drawn in by itself, so that letters of any colour can be read. Dark letters get white: they can't glow themselves. */
export function readableEffectColor(effect: BannerEffect, letters: string): string {
  if (isDark(letters)) return "#ffffff";
  return effect === "glow" ? letters : "#111214";
}

/** The colour of the letters themselves: the layer on top. */
export const letterColor = ({ layers }: Lettering): string => layers.at(-1)?.color ?? "#ffffff";

/** A theme's lettering with what was picked for this banner. */
export function styleLettering(theme: Lettering, style: BannerStyle = {}): Lettering {
  const { font, effect, effectColor, strength = 100, shadowSide, size, subtitleSize, spacing } = style;
  const layersIn = (letters: string, end?: string): LetterLayer[] => {
    const under = (): readonly LetterLayer[] => {
      if (effect === undefined) return theme.layers.slice(0, -1);
      if (effect === "none") return [];
      const color = effectColor === undefined ? readableEffectColor(effect, letters) : colorHex(effectColor);
      return EFFECTS[effect](color, strength / 100, shadowSide);
    };
    return [...under(), { ...theme.layers.at(-1), color: letters, colorEnd: end }];
  };
  const subtitle = {
    ...(style.subtitleColor !== undefined && { layers: layersIn(colorHex(style.subtitleColor)) }),
    ...(subtitleSize && { size: subtitleSize / 100 }),
  };
  return {
    ...theme,
    font: font ?? theme.font,
    layers: layersIn(style.color === undefined ? letterColor(theme) : colorHex(style.color), style.colorEnd === undefined ? undefined : colorHex(style.colorEnd)),
    ...(size && { size: size / 100 }),
    ...(spacing && { spacing: spacing / 100 }),
    ...(Object.keys(subtitle).length > 0 && { subtitle }),
  };
}
