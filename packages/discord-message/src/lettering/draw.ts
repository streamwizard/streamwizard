import { BANNER_RECOMMENDED_SIZE, bannerSize } from "../limits";
import { LETTERS, type Letters } from "./glyphs";
import { type BannerLayout, fullLayout, isColumn, spread } from "./layout";
import { colorHex, letterColor, type BannerBackdrop, type BannerFrame, type Lettering, type LetterLayer } from "./style";
import type { LetteringFont } from "./glyphs";

// Draws the words of a banner as shapes, in an SVG. The builder shows that SVG
// and the bot makes a picture of it, so Discord gets what the builder shows.

const { width: WIDTH, height: HEIGHT } = BANNER_RECOMMENDED_SIZE;

// The sizes below are for a normal banner. A tall one has them larger, and how
// much depends on whether the picture is above the words or next to them.
const USUAL = { words: 1, portrait: 1 };
const USUAL_STACKED = { words: 0.55, portrait: 0.58 };
const TALL = { words: 1.3, portrait: 1.5 };
const TALL_STACKED = { words: 0.85, portrait: 1.15 };

/** The words stay this far from the sides, as a part of the width. */
const MARGIN = 0.06;
/** Heights of a capital: one line, and each of two. */
const ONE_LINE = HEIGHT * 0.36;
const TWO_LINES = HEIGHT * 0.25;
/** One line that has to be smaller than this becomes two. */
const TOO_SMALL = HEIGHT * 0.22;
/** From one line to the next, in heights of a capital. */
const LINE_STEP = 1.45;
const SPACE_BETWEEN = 30;
/** The most that can be added to that. */
const MORE_SPACE = 240;
/** The line under the words, and what is between them, in heights of a capital. */
const SUBTITLE = 0.42;
const SUBTITLE_GAP = 0.42;
/** All the lines together are never higher than this, as a part of the height. A picture above or below them counts too. */
const TALLEST = 0.72;
const TALLEST_STACKED = 0.86;
/** What a picture above or below the words leaves for them, however far away it has to be. */
const LEAST_STACKED = 0.25;
/** The words stay this far from the top and the bottom when they go there, as a part of the height. */
const EDGE = 0.12;
/** Somebody's picture: how wide, how far from the words, and the line around it. */
const PORTRAIT = HEIGHT * 0.68;
const PORTRAIT_GAP = HEIGHT * 0.17;
const RING = HEIGHT * 0.03;
const RING_WIDTHS = { thin: 0.5, normal: 1, thick: 1.8 };
/** How round its corners are, as a part of its width. */
const CORNERS = { round: 0.5, rounded: 0.22, square: 0 };

/** How much of the room that is left goes in front. */
const BEFORE = { left: 0, center: 0.5, right: 1 };
const ACROSS = { start: 0, center: 0.5, end: 1 };

/** A line along the edge. Discord rounds the corners of a picture this much. */
const BORDER = { thin: 3, thick: 7 };
const DISCORD_CORNER = 8;
/** Where two colours start and end. */
const FLOWS = { diagonal: `x2="1" y2="1"`, across: `x2="1" y2="0"`, down: `x2="0" y2="1"` };

interface Line {
  letters: string[];
  /** In units of the font, `space` too: that is between two letters. */
  width: number;
  space: number;
}

const measure = (words: string, font: Letters, spacing = 0): Line => {
  const letters = [...words];
  const space = SPACE_BETWEEN + spacing * MORE_SPACE;
  const width = letters.reduce((sum, letter) => sum + (font.glyphs[letter]?.[0] ?? 0) + space, 0);
  return { letters, width: Math.max(0, width - space), space };
};

/** The two lines that are the most alike in width. Null for a single word. */
function splitInTwo(text: string, font: Letters, spacing?: number): Line[] | null {
  const words = text.split(" ");
  const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1), words.slice(i + 1)].map((part) => measure(part.join(" "), font, spacing)));
  const longest = (lines: Line[]) => Math.max(...lines.map(({ width }) => width));
  return splits.reduce<Line[] | null>((best, lines) => (!best || longest(lines) < longest(best) ? lines : best), null);
}

/** Letters have absolute commands only: M, L, H, V, Q, C and Z. */
function place(path: string, scale: number, x: number, y: number): string {
  return path.replace(/([MLHVQCZ])([^MLHVQCZ]*)/g, (_, command: string, numbers: string) => {
    const moved = (numbers.match(/-?\d+/g) ?? []).map((number, i) => {
      const isDown = command === "V" || (command !== "H" && i % 2 === 1);
      return (Number(number) * scale + (isDown ? y : x)).toFixed(1);
    });
    return command + moved.join(" ");
  });
}

/** Banners are written in capitals. A letter the font doesn't have, like an emoji, is left out. */
function readable(text: string, font: Letters): { words: string; missing: string[] } {
  const letters = [...text.toUpperCase().replace(/\s+/g, " ").trim()];
  const has = (letter: string) => Object.hasOwn(font.glyphs, letter);
  const words = letters.filter(has).join("").replace(/ +/g, " ").trim();
  // The invisible joiners of an emoji aren't something anybody typed.
  const missing = new Set(letters.filter((letter) => !has(letter) && !/[\p{M}\p{Cf}]/u.test(letter)));
  return { words, missing: [...missing] };
}

/** What of this text can't be on a banner. */
export const missingLetters = (text: string, { font }: Lettering): string[] => readable(text, LETTERS[font]).missing;

/** The shapes of one line. `left` and `top` are of its first capital. */
function drawLine({ letters, space }: Line, font: Letters, zoom: number, left: number, top: number): string {
  let x = left;
  return letters
    .map((letter) => {
      const [advance, shape] = font.glyphs[letter] ?? [0, ""];
      const placed = place(shape, zoom, x, top - font.capitals[0] * zoom);
      x += (advance + space) * zoom;
      return placed;
    })
    .join("");
}

/** One word in a font, cut off right around it. For a button that shows what the font looks like. */
export function drawSample(text: string, name: LetteringFont): { path: string; viewBox: string } {
  const font: Letters = LETTERS[name];
  const line = measure(readable(text, font).words, font);
  const [top, bottom] = font.capitals;
  return { path: drawLine(line, font, 1, 0, 0), viewBox: `0 0 ${line.width} ${bottom - top}` };
}

/** One word with everything around its letters, as an SVG. For a button that shows a whole look. */
export function drawLook(text: string, { font: name, layers, spacing }: Lettering): string {
  const font: Letters = LETTERS[name];
  const line = measure(readable(text, font).words, font, spacing);
  const capital = 100;
  const room = capital * 0.4;
  const zoom = capital / (font.capitals[1] - font.capitals[0]);
  const path = drawLine(line, font, zoom, room, room);
  const size = `${(line.width * zoom + room * 2).toFixed(1)} ${capital + room * 2}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size}">${layers.map((layer, i) => drawLayer(layer, i, path, capital)).join("")}</svg>`;
}

/** A square, in parts of the banner's own size. */
export interface Spot {
  left: number;
  top: number;
  size: number;
}

export interface BannerPicture {
  text: string;
  /** A smaller line under it. */
  subtitle?: string;
  lettering: Lettering;
  frame?: BannerFrame;
  layout?: BannerLayout;
  backdrop?: BannerBackdrop;
  tall?: boolean;
  /** The picture under everything, as a data: URL. Without it the SVG only has what is drawn on it. */
  picture?: string;
  /** Somebody's picture next to the words, as a data: URL. `true` only keeps its place free, see portraitSpot. */
  portrait?: string | true;
}

/** Where everything goes: the words and the picture are two things in one box, see layout.ts. */
function layOut(banner: BannerPicture, withPortrait: boolean) {
  const { text, subtitle = "", lettering, frame = {}, tall } = banner;
  const { from = MARGIN, size = 1, spacing } = lettering;
  const smaller = SUBTITLE * (lettering.subtitle?.size ?? 1);
  const { height: HIGH } = bannerSize(tall);
  const font: Letters = LETTERS[lettering.font];
  // A line of only emoji has nothing to draw, so the one under it takes its place.
  const [words = "", under = ""] = [text, subtitle].map((line) => readable(line, font).words).filter(Boolean);
  const unit = font.capitals[1] - font.capitals[0];
  const both = withPortrait && Boolean(words);
  const { direction, justify, align, gap, textAlign } = fullLayout(banner.layout, { tall, both });
  const stacked = isColumn(direction);
  const sharesHeight = stacked && both;
  const scale = tall ? (sharesHeight ? TALL_STACKED : TALL) : sharesHeight ? USUAL_STACKED : USUAL;

  const portrait = withPortrait ? (PORTRAIT * scale.portrait * (frame.size ?? 100)) / 100 : 0;
  const usualGap = both ? (PORTRAIT_GAP * gap) / 100 : 0;
  const apart = sharesHeight ? Math.min(tall ? usualGap : usualGap / 2, HIGH * (TALLEST_STACKED - LEAST_STACKED) - portrait) : usualGap;
  const wide = WIDTH * (1 - MARGIN - from);
  const room = stacked ? wide : wide - portrait - apart;
  const tallest = sharesHeight ? HIGH * TALLEST_STACKED - portrait - apart : HIGH * TALLEST;
  const widthFits = ({ width }: Line) => (room * unit) / Math.max(width, 1);

  /** In heights of a capital. */
  const heightOf = (lines: Line[]) => 1 + (lines.length - 1) * LINE_STEP + (under ? SUBTITLE_GAP + smaller : 0);
  const fit = (lines: Line[], most: number) => Math.min(most * scale.words * size, tallest / heightOf(lines), ...lines.map(widthFits));

  let lines = [measure(words, font, spacing)];
  let capital = fit(lines, ONE_LINE);
  const two = capital < TOO_SMALL * scale.words * size ? splitInTwo(words, font, spacing) : null;
  if (two && fit(two, TWO_LINES) > capital) {
    lines = two;
    capital = fit(two, TWO_LINES);
  }
  const small = measure(under, font, spacing);
  const smallCapital = under ? Math.min(capital * smaller, widthFits(small)) : 0;

  const wordsWidth = Math.max(...lines.map(({ width }) => (width * capital) / unit), (small.width * smallCapital) / unit);
  const linesHeight = capital * (1 + (lines.length - 1) * LINE_STEP);
  const wordsHeight = words ? linesHeight + (under ? capital * SUBTITLE_GAP + smallCapital : 0) : 0;

  const highest = stacked ? portrait + apart + wordsHeight : Math.max(portrait, wordsHeight);
  const edge = Math.min(HIGH * EDGE, (HIGH - highest) / 2);
  const box = { left: WIDTH * from, top: edge, width: wide, height: HIGH - edge * 2 };
  const total = portrait + (stacked ? wordsHeight : wordsWidth) + apart;
  const free = (stacked ? box.height : box.width) - total;
  /** Where something this long starts, along the direction and across it. */
  const along = (length: number, isFirst: boolean) => {
    const { start, gap } = spread(free, apart, justify);
    return isFirst ? start : start + total - apart - length + gap;
  };
  const across = (length: number) => ((stacked ? box.width : box.height) - length) * ACROSS[align];
  const spot = (width: number, height: number, isFirst: boolean) =>
    stacked ? { left: box.left + across(width), top: box.top + along(height, isFirst) } : { left: box.left + along(width, isFirst), top: box.top + across(height) };
  const pictureFirst = direction === "row" || direction === "column";
  const { left, top } = spot(wordsWidth, wordsHeight, !pictureFirst);

  const draw = (line: Line, height: number, y: number): string => {
    const zoom = height / unit;
    return drawLine(line, font, zoom, left + (wordsWidth - line.width * zoom) * BEFORE[textAlign], y);
  };
  const parts = [{ path: lines.map((line, row) => draw(line, capital, top + row * capital * LINE_STEP)).join(""), capital, isSubtitle: false }];
  if (under) parts.push({ path: draw(small, smallCapital, top + linesHeight + capital * SUBTITLE_GAP), capital: smallCapital, isSubtitle: true });
  return {
    parts: words ? parts : [],
    capped: capital < (lines.length === 1 ? ONE_LINE : TWO_LINES) * scale.words * size - 0.01,
    full: free < WIDTH * 0.03,
    portrait: { size: portrait, ...spot(portrait, portrait, pictureFirst) },
  };
}

/** Where somebody's picture is, for whoever puts it there. The line around it is inside of this and already drawn, `corner` is a part of the width. */
export function portraitSpot(banner: Omit<BannerPicture, "portrait">): Spot & { ring: number; corner: number } {
  const { portrait } = layOut(banner, true);
  return {
    left: portrait.left / WIDTH,
    top: portrait.top / bannerSize(banner.tall).height,
    size: portrait.size / WIDTH,
    ring: banner.frame?.line === false ? 0 : (RING * RING_WIDTHS[banner.frame?.lineWidth ?? "normal"]) / WIDTH,
    corner: CORNERS[banner.frame?.shape ?? "round"],
  };
}

/** Whether the words are smaller than their size asks for, because more doesn't fit. */
export const isTextCapped = (banner: Omit<BannerPicture, "portrait">, withPortrait: boolean): boolean => layOut(banner, withPortrait).capped;

/** Whether there is no room left to move things along the direction. */
export const isFull = (banner: Omit<BannerPicture, "portrait">, withPortrait: boolean): boolean => layOut(banner, withPortrait).full;

/** The line around somebody's picture and what is under it, with the picture itself when it is given. */
function drawPortrait(banner: BannerPicture): string {
  const { frame = {}, lettering, portrait: href } = banner;
  const { left, top, size, ring, corner } = portraitSpot(banner);
  const { height: HIGH } = bannerSize(banner.tall);
  const square = (inset: number, down = 0) => {
    const width = (size - inset * 2) * WIDTH;
    return `x="${((left + inset) * WIDTH).toFixed(1)}" y="${(top * HIGH + inset * WIDTH + down).toFixed(1)}" width="${width.toFixed(1)}" height="${width.toFixed(1)}" rx="${(width * corner).toFixed(1)}"`;
  };
  const wide = size * WIDTH;
  const glows = frame.effect === "glow";
  const color = frame.effectColor === undefined ? (glows ? letterColor(lettering) : "#000000") : colorHex(frame.effectColor);
  const under = frame.effect
    ? `${blurFilter("under", wide * (glows ? 0.09 : 0.05))}<rect ${square(0, glows ? 0 : wide * 0.05)} fill="${color}" filter="url(#under)"${glows ? "" : ` opacity="0.75"`}/>`
    : "";
  const line = ring ? `<rect ${square(0)} fill="${frame.color === undefined ? letterColor(lettering) : colorHex(frame.color)}"/>` : "";
  const image =
    typeof href === "string"
      ? `<clipPath id="portrait"><rect ${square(ring)}/></clipPath><image href="${href}" ${square(ring).replace(/ rx=.*/, "")} preserveAspectRatio="xMidYMid slice" clip-path="url(#portrait)"/>`
      : "";
  return under + line + image;
}

function drawBackdrop({ backdrop = {}, tall }: BannerPicture): string {
  const { colors, flow = "diagonal", dim, dimColor = 0, border } = backdrop;
  const HIGH = bannerSize(tall).height;
  const all = `width="${WIDTH}" height="${HIGH}"`;
  const [first, second = first] = (colors ?? []).map(colorHex);
  const stops = `<stop stop-color="${first}"/><stop offset="1" stop-color="${second}"/>`;
  const gradient = flow === "round" ? `<radialGradient id="backdrop" r="0.6">${stops}</radialGradient>` : `<linearGradient id="backdrop" ${FLOWS[flow]}>${stops}</linearGradient>`;
  const wide = border ? BORDER[border.width] : 0;
  return (
    (first ? `${gradient}<rect ${all} fill="url(#backdrop)"/>` : "") +
    (dim ? `<rect ${all} fill="${colorHex(dimColor)}" opacity="${dim / 100}"/>` : "") +
    (border
      ? `<rect x="${wide / 2}" y="${wide / 2}" width="${WIDTH - wide}" height="${HIGH - wide}" rx="${DISCORD_CORNER - wide / 2}" fill="none" stroke="${colorHex(border.color)}" stroke-width="${wide}"/>`
      : "")
  );
}

/** Its room is the whole picture: around the shape itself, a wide blur of something small would be cut off. */
const blurFilter = (id: string, deviation: number): string =>
  `<filter id="${id}" filterUnits="userSpaceOnUse" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${deviation.toFixed(2)}"/></filter>`;

function drawLayer({ color, colorEnd, shift = [0, 0], outline, blur, opacity }: LetterLayer, index: number, path: string, capital: number): string {
  const size = (part: number) => (part * capital).toFixed(2);
  const id = `blur${index}`;
  const filter = blur ? blurFilter(id, blur * capital) : "";
  const fade = colorEnd ? `<linearGradient id="fade${index}" x2="0" y2="1"><stop stop-color="${color}"/><stop offset="1" stop-color="${colorEnd}"/></linearGradient>` : "";
  const attributes = [
    `fill="${colorEnd ? `url(#fade${index})` : color}"`,
    ...(outline ? [`stroke="${color}"`, `stroke-width="${size(outline * 2)}"`, `stroke-linejoin="round"`] : []),
    ...(blur ? [`filter="url(#${id})"`] : []),
    ...(opacity === undefined ? [] : [`opacity="${opacity}"`]),
    ...(shift[0] || shift[1] ? [`transform="translate(${size(shift[0])} ${size(shift[1])})"`] : []),
  ];
  return `${filter}${fade}<path d="${path}" ${attributes.join(" ")}/>`;
}

/** A banner as an SVG. The text itself is never in it, only the shapes of its letters. */
export function drawBanner(banner: BannerPicture): string {
  const { lettering, picture, portrait, tall } = banner;
  const { height: HIGH } = bannerSize(tall);
  const { parts } = layOut(banner, Boolean(portrait));
  const under = picture ? `<image href="${picture}" width="${WIDTH}" height="${HIGH}" preserveAspectRatio="xMidYMid slice"/>` : "";
  const layersOf = (isSubtitle: boolean) => (isSubtitle && lettering.subtitle?.layers) || lettering.layers;
  const drawn = parts.flatMap(({ path, capital, isSubtitle }) => layersOf(isSubtitle).map((layer) => ({ layer, path, capital })));
  const layers = drawn.map(({ layer, path, capital }, i) => drawLayer(layer, i, path, capital));
  const somebody = portrait ? drawPortrait(banner) : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HIGH}" width="${WIDTH}" height="${HIGH}">${under}${drawBackdrop(banner)}${layers.join("")}${somebody}</svg>`;
}
