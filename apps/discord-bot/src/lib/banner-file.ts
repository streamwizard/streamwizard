import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { renderAsync } from "@resvg/resvg-js";
import {
  BANNER_RECOMMENDED_SIZE,
  DEFAULT_THEME_ID,
  DISCORD_LIMITS,
  getTheme,
  MAX_BANNER_PIXELS,
  readImageSize,
  sniffBannerImageType,
  type BannerImageSource,
  type BannerWords,
} from "@repo/discord-message";
import { drawBanner } from "@repo/discord-message/lettering";

// The file of a banner: the picture as it is, or with something drawn on it.

export interface BannerFile {
  /** A path or an address, which discord.js reads itself, or the finished picture. */
  attachment: string | Buffer;
  extension: string;
}

const IMAGE_EXTENSION = /\.(png|jpe?g|gif)$/i;
const FETCH_TIMEOUT_MS = 10_000;
/** Twice the size Discord shows it in, so it is sharp on a phone. */
const DRAWN_WIDTH = BANNER_RECOMMENDED_SIZE.width * 2;

/** Where the picture is: a file next to our own code, or an upload. */
export function bannerAddress(source: BannerImageSource): string {
  if (source.kind === "upload") return source.url;
  return fileURLToPath(import.meta.resolve(`@repo/discord-message/assets/themes/${source.theme.file}`));
}

async function download(url: string): Promise<Buffer> {
  // Only uploads the caller checked and pictures Discord gave us an address for. A redirect would leave that behind.
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The banner image answered ${response.status}`);
  if (Number(response.headers.get("content-length") ?? 0) > DISCORD_LIMITS.imageBytes) throw new Error("The banner image is too big");
  return Buffer.from(await response.arrayBuffer());
}

/** The picture for an SVG. Its size is checked first: unpacking is what costs memory. */
function toDataUrl(bytes: Buffer): string {
  const type = sniffBannerImageType(bytes);
  const size = readImageSize(bytes);
  if (!type || !size) throw new Error("The banner image can't be read");
  if (size.width * size.height > MAX_BANNER_PIXELS) throw new Error("The banner image has too many pixels");
  return `data:${type};base64,${bytes.toString("base64")}`;
}

/** Somebody's picture on it. A banner without it is better than no message, so one that can't be had is left out. */
const loadPortrait = (url: string): Promise<string | undefined> =>
  download(url)
    .then(toDataUrl)
    .catch(() => undefined);

/** Whether it can go out as the file it is. */
const isUntouched = (words: BannerWords, portrait: string | undefined): boolean => !words.text && !portrait && !words.backdrop && !words.tall;

async function draw(words: BannerWords, picture: string | undefined, portrait: string | undefined): Promise<BannerFile> {
  const image = await renderAsync(drawBanner({ ...words, picture, portrait }), {
    fitTo: { mode: "width", value: DRAWN_WIDTH },
    font: { loadSystemFonts: false },
  });
  return { attachment: image.asPng(), extension: "png" };
}

const NO_WORDS: BannerWords = { text: "", lettering: getTheme(DEFAULT_THEME_ID).lettering };
/** So far from the shape of a banner that somebody would see it. */
const isOtherShape = ({ width, height }: { width: number; height: number }): boolean =>
  Math.abs(width / height / (BANNER_RECOMMENDED_SIZE.width / BANNER_RECOMMENDED_SIZE.height) - 1) > 0.03;

/**
 * An upload with nothing on it, cut to the shape of a banner as the builder
 * shows it. A picture out of the media library can have any shape. Null when it
 * has the right one, or can't be read: then it goes out as it is.
 */
async function cutUpload(url: string): Promise<BannerFile | null> {
  try {
    const bytes = await download(url);
    const size = readImageSize(bytes);
    return size && isOtherShape(size) ? await draw(NO_WORDS, toDataUrl(bytes), undefined) : null;
  } catch {
    return null;
  }
}

const isAddress = (address: string): boolean => /^https?:/i.test(address);

/** `address` is null for a banner without a picture: its backdrop has the colours then. */
export async function loadBanner(address: string | null, words: BannerWords | null, portraitUrl?: string): Promise<BannerFile> {
  const portrait = words && portraitUrl ? await loadPortrait(portraitUrl) : undefined;
  if (address !== null && (!words || isUntouched(words, portrait))) {
    const extension = IMAGE_EXTENSION.exec(address.split("?")[0] ?? "")?.[1]?.toLowerCase() ?? "png";
    // Cutting a gif would stop it.
    const cut = isAddress(address) && extension !== "gif" ? await cutUpload(address) : null;
    return cut ?? { attachment: address, extension };
  }
  if (!words) throw new Error("A banner without a picture has nothing to draw");
  const picture = address === null ? undefined : toDataUrl(isAddress(address) ? await download(address) : await readFile(address));
  return draw(words, picture, portrait);
}
