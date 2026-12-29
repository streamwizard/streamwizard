"use client";

import { useMemo } from "react";
import { bannerAltText, type BannerWords as Words, type Lettering } from "@repo/discord-message";
import { drawBanner, drawLook, drawSample, isFull, isTextCapped, missingLetters, portraitSpot } from "@repo/discord-message/lettering";

// Everything that needs the shapes of the letters. They are a big file, so
// banner-picture.tsx only loads this once there are words to show.

/** The words of a banner over its picture, the way the bot draws them. */
export function BannerWords({ words, portraitUrl }: { words: Words; portraitUrl?: string }) {
  // As a picture of its own: the SVG's glow has an id, which would clash with the next banner's.
  // That is also why the round picture can't be in it: an SVG shown as a picture loads nothing from elsewhere.
  const withPortrait = portraitUrl !== undefined;
  const src = useMemo(
    () => `data:image/svg+xml,${encodeURIComponent(drawBanner({ ...words, portrait: withPortrait || undefined }))}`,
    [words, withPortrait],
  );
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- drawn right here */}
      <img src={src} alt={bannerAltText(words)} draggable={false} className="absolute inset-0 size-full" />
      {withPortrait && <Portrait url={portraitUrl} words={words} />}
    </>
  );
}

/** Only the picture: the line around it and its shadow are drawn with the words. */
function Portrait({ url, words }: { url: string; words: Words }) {
  const { left, top, size, ring, corner } = useMemo(() => portraitSpot(words), [words]);
  const percent = (part: number) => `${part * 100}%`;
  return (
    <span
      className="absolute aspect-square"
      style={{ left: percent(left), top: percent(top), width: percent(size), padding: percent(ring) }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Discord avatar */}
      <img src={url} alt="" draggable={false} className="size-full object-cover" style={{ borderRadius: percent(corner) }} />
    </span>
  );
}

/** A word in one of the fonts, in the colour of the text around it. */
export function FontSample({ font, text }: { font: Lettering["font"]; text: string }) {
  const { path, viewBox } = useMemo(() => drawSample(text, font), [text, font]);
  return (
    <svg aria-hidden viewBox={viewBox} fill="currentColor" className="h-3.5 max-w-full">
      <path d={path} />
    </svg>
  );
}

/** A word in a whole look. */
export function LookSample({ text, lettering }: { text: string; lettering: Lettering }) {
  const src = `data:image/svg+xml,${encodeURIComponent(drawLook(text, lettering))}`;
  // eslint-disable-next-line @next/next/no-img-element -- drawn right here
  return <img src={src} alt="" className="max-h-9 max-w-full" />;
}

/** Says which letters the banner goes without. */
export function MissingLetters({ text, subtitle = "", lettering }: Words) {
  const missing = useMemo(() => missingLetters(text + subtitle, lettering), [text, subtitle, lettering]);
  if (missing.length === 0) return null;
  return <>{missing.slice(0, 5).join(" ")} can&apos;t be drawn on a banner, so the picture leaves it out.</>;
}

/** Says why a bigger size changes nothing. */
export function BiggestSize({ words }: { words: Words }) {
  const capped = useMemo(() => isTextCapped(words, Boolean(words.portrait)), [words]);
  return capped && <p className="-mt-2 text-xs text-muted-foreground">It doesn&apos;t fit any bigger. Use fewer words, or a narrow font like Tall.</p>;
}

/** Says why moving things along the direction changes nothing. */
export function NothingToMove({ words }: { words: Words }) {
  const full = useMemo(() => isFull(words, Boolean(words.portrait)), [words]);
  return full && <p className="-mt-2 text-sm text-muted-foreground">There&apos;s no room left to move things this way. Make the text smaller first.</p>;
}
