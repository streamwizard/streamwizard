"use client";

import { type BannerStyle, type BannerWords, SUBTITLE_SIZE, TEXT_SIZE } from "@repo/discord-message";
import { Suspense, lazy } from "react";
import { Percent } from "../panels/panel-parts";

const BiggestSize = lazy(() => import("../banner-lettering").then((module) => ({ default: module.BiggestSize })));

interface TextSizeProps {
  style: BannerStyle | undefined;
  words: BannerWords;
  pick: (patch: BannerStyle) => void;
}

/** How big both lines are. */
export function TextSize({ style, words, pick }: TextSizeProps) {
  return (
    <>
      <Percent label={words.subtitle ? "Size of the big text" : "Size"} value={style?.size ?? 100} {...TEXT_SIZE} onChange={(size) => pick({ size })} />
      {(style?.size ?? 100) > 100 && (
        <Suspense fallback={null}>
          <BiggestSize words={words} />
        </Suspense>
      )}
      {words.subtitle && (
        <Percent label="Size of the smaller text" value={style?.subtitleSize ?? 100} {...SUBTITLE_SIZE} onChange={(subtitleSize) => pick({ subtitleSize })} />
      )}
    </>
  );
}
