import type { BannerStyle } from "@repo/discord-message";

/** What a look sets. How big the words are stays as it is. */
const LOOK_PARTS = ["font", "color", "colorEnd", "subtitleColor", "effect", "effectColor", "strength", "shadowSide", "spacing"] as const;
type LookStyle = Pick<BannerStyle, (typeof LOOK_PARTS)[number]>;

/** Whole styles to start from. The purple is StreamWizard's (docs/branding.md). */
export const LOOKS: { name: string; style: LookStyle }[] = [
  { name: "Clean", style: { font: "archivo", color: 0xffffff, effect: "shadow" } },
  { name: "Neon", style: { font: "orbitron", color: 0xffffff, subtitleColor: 0xffb3dc, effect: "glow", effectColor: 0xff2e97, strength: 130 } },
  { name: "Sticker", style: { font: "bangers", color: 0xffe14d, subtitleColor: 0xffffff, effect: "outline", effectColor: 0x111214, strength: 130 } },
  { name: "Blocks", style: { font: "russo", color: 0xffffff, effect: "depth", effectColor: 0x2a0f5c } },
  { name: "Gold", style: { font: "archivo", color: 0xfff3b8, colorEnd: 0xe59a1c, subtitleColor: 0xfff3b8, effect: "hard", effectColor: 0x4a2a00 } },
  { name: "Retro", style: { font: "righteous", color: 0xffd166, colorEnd: 0xff4f8b, subtitleColor: 0xffffff, effect: "depth", effectColor: 0x3a1050, strength: 70 } },
];

export const withLook = ({ size, subtitleSize }: BannerStyle = {}, look: LookStyle): BannerStyle => ({ size, subtitleSize, ...look });

export const hasLook = (style: BannerStyle | undefined, look: LookStyle): boolean => LOOK_PARTS.every((part) => style?.[part] === look[part]);
