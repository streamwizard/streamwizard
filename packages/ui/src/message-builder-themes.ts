import { THEMES } from "@repo/discord-message";
import type { BuilderTheme } from "./components/message-builder";
import classic from "@repo/discord-message/assets/themes/classic.jpg";
import streamwizard from "@repo/discord-message/assets/themes/streamwizard.jpg";
import classicBlurple from "@repo/discord-message/assets/themes/classic-blurple.jpg";
import classicMidnight from "@repo/discord-message/assets/themes/classic-midnight.jpg";
import animeSakura from "@repo/discord-message/assets/themes/anime-sakura.jpg";
import animeSunset from "@repo/discord-message/assets/themes/anime-sunset.jpg";
import animeClouds from "@repo/discord-message/assets/themes/anime-clouds.jpg";
import animeSpeedlines from "@repo/discord-message/assets/themes/anime-speedlines.gif";
import gamingArcade from "@repo/discord-message/assets/themes/gaming-arcade.jpg";
import gamingPixels from "@repo/discord-message/assets/themes/gaming-pixels.jpg";
import gamingEmber from "@repo/discord-message/assets/themes/gaming-ember.jpg";
import gamingNeonGrid from "@repo/discord-message/assets/themes/gaming-neon-grid.gif";
import lofiDusk from "@repo/discord-message/assets/themes/lofi-dusk.jpg";
import lofiHills from "@repo/discord-message/assets/themes/lofi-hills.jpg";
import lofiPaper from "@repo/discord-message/assets/themes/lofi-paper.jpg";
import lofiRain from "@repo/discord-message/assets/themes/lofi-rain.gif";
import glitchRgb from "@repo/discord-message/assets/themes/glitch-rgb.jpg";
import glitchScanlines from "@repo/discord-message/assets/themes/glitch-scanlines.jpg";
import glitchSignal from "@repo/discord-message/assets/themes/glitch-signal.gif";
import spaceNebula from "@repo/discord-message/assets/themes/space-nebula.jpg";
import spacePlanet from "@repo/discord-message/assets/themes/space-planet.jpg";
import spaceStars from "@repo/discord-message/assets/themes/space-stars.gif";
import minimalSlate from "@repo/discord-message/assets/themes/minimal-slate.jpg";
import minimalCream from "@repo/discord-message/assets/themes/minimal-cream.jpg";

// The theme files live in @repo/discord-message, where the bot reads them from
// disk. Importing them here has Next bundle the same files for the preview.
// A theme added to the catalog needs a line here too; the page throws if one
// is missing rather than showing a blank banner.
const IMAGES: Record<string, { src: string }> = {
  classic,
  streamwizard,
  "classic-blurple": classicBlurple,
  "classic-midnight": classicMidnight,
  "anime-sakura": animeSakura,
  "anime-sunset": animeSunset,
  "anime-clouds": animeClouds,
  "anime-speedlines": animeSpeedlines,
  "gaming-arcade": gamingArcade,
  "gaming-pixels": gamingPixels,
  "gaming-ember": gamingEmber,
  "gaming-neon-grid": gamingNeonGrid,
  "lofi-dusk": lofiDusk,
  "lofi-hills": lofiHills,
  "lofi-paper": lofiPaper,
  "lofi-rain": lofiRain,
  "glitch-rgb": glitchRgb,
  "glitch-scanlines": glitchScanlines,
  "glitch-signal": glitchSignal,
  "space-nebula": spaceNebula,
  "space-planet": spacePlanet,
  "space-stars": spaceStars,
  "minimal-slate": minimalSlate,
  "minimal-cream": minimalCream,
};

/** The catalog with the address of each picture, for the builder. */
export function getBuilderThemes(): BuilderTheme[] {
  return THEMES.map((theme) => {
    const image = IMAGES[theme.id];
    if (!image) throw new Error(`Theme "${theme.id}" has no image in message-builder-themes.ts`);
    return { ...theme, imageUrl: image.src };
  });
}
