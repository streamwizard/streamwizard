import type { ButtonStyle } from "@repo/discord-message";

// Discord's dark theme, hard-coded on purpose: the preview has to look like
// Discord whatever theme the dashboard around it is in.
export const DISCORD = {
  chat: "#313338",
  embed: "#2b2d31",
  text: "#dbdee1",
  heading: "#f2f3f5",
  muted: "#949ba4",
  link: "#00a8fc",
  blurple: "#5865f2",
  code: "#1e1f22",
  control: "#1e1f22",
  /** Borders and the lines between the parts of a fold-out. */
  line: "#3f4147",
  font: '"gg sans", "Noto Sans", "Helvetica Neue", Helvetica, Arial, sans-serif',
} as const;

/** Discord's button colours. Link buttons look like secondary ones with an arrow. */
export const STYLE_COLOR: Record<ButtonStyle, string> = { primary: "#5865f2", secondary: "#4e5058", success: "#248046", danger: "#da373c" };

export const toHex = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;
export const fromHex = (hex: string): number => Number.parseInt(hex.replace("#", ""), 16) || 0;
