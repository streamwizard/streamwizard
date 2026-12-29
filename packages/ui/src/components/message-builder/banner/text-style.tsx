"use client";

import { Suspense, lazy } from "react";
import { ArrowDown, ArrowDownLeft, ArrowDownRight, Plus, Undo2, X } from "lucide-react";
import {
  BANNER_FONTS,
  type BannerEffect,
  type BannerStyle,
  type BannerWords,
  EFFECT_STRENGTH,
  letterColor,
  readableEffectColor,
  styleLettering,
  TEXT_SPACING,
  USUAL_SHADOW_SIDE,
} from "@repo/discord-message";
import { Button } from "../../ui/button";
import { fromHex } from "../discord-styles";
import { hasLook, LOOKS, withLook } from "./looks";
import { Choice, ColorOf, CopyToAll, Group, MoreOptions, PanelFooter, Percent } from "../panels/panel-parts";
import { TextSize } from "./text-size";

const FontSample = lazy(() => import("../banner-lettering").then((module) => ({ default: module.FontSample })));
const LookSample = lazy(() => import("../banner-lettering").then((module) => ({ default: module.LookSample })));

const FONT_NAMES: Record<(typeof BANNER_FONTS)[number], string> = {
  archivo: "Bold",
  bebas: "Tall",
  russo: "Gaming",
  righteous: "Round",
  bangers: "Comic",
  orbitron: "Sci-fi",
  pixel: "Pixel",
};

const EFFECTS: { value: BannerEffect | undefined; label: string }[] = [
  { value: undefined, label: "Same as the theme" },
  { value: "none", label: "None" },
  { value: "shadow", label: "Soft shadow" },
  { value: "hard", label: "Hard shadow" },
  { value: "depth", label: "3D" },
  { value: "outline", label: "Outline" },
  { value: "glow", label: "Glow" },
];

const SHADOW_SIDES = [
  { value: "left", label: "Left", Icon: ArrowDownLeft },
  { value: "down", label: "Down", Icon: ArrowDown },
  { value: "right", label: "Right", Icon: ArrowDownRight },
] as const;

interface TextStyleProps {
  style: BannerStyle | undefined;
  /** The words as they are now, with the theme and what was picked. */
  words: BannerWords;
  onChange: (style: BannerStyle | undefined) => void;
  onCopy: (() => void) | undefined;
}

/** Picks how the words of a banner look: a whole look first, then every part of it. */
export function TextStyle({ style, words, onChange, onCopy }: TextStyleProps) {
  const { lettering } = words;
  const pick = (patch: BannerStyle) => onChange({ ...style, ...patch });
  const effect = style?.effect;
  const drawn = effect && effect !== "none" ? effect : undefined;
  const falls = drawn && drawn in USUAL_SHADOW_SIDE ? USUAL_SHADOW_SIDE[drawn as keyof typeof USUAL_SHADOW_SIDE] : undefined;

  return (
    <>
      <Group label="Ready-made looks" className="grid grid-cols-3">
        {LOOKS.map(({ name, style: look }) => (
          <Choice key={name} picked={hasLook(style, look)} aria-label={name} className="h-11 bg-neutral-800 px-1 hover:bg-neutral-700" onClick={() => onChange(withLook(style, look))}>
            <Suspense fallback={name}>
              <LookSample text={name} lettering={styleLettering({ ...lettering, spacing: undefined }, look)} />
            </Suspense>
          </Choice>
        ))}
      </Group>
      <Group label="Font" className="grid grid-cols-3">
        {BANNER_FONTS.map((font) => (
          <Choice key={font} picked={font === lettering.font} aria-label={FONT_NAMES[font]} onClick={() => pick({ font })}>
            <Suspense fallback={FONT_NAMES[font]}>
              <FontSample font={font} text={FONT_NAMES[font]} />
            </Suspense>
          </Choice>
        ))}
      </Group>
      <TextSize style={style} words={words} pick={pick} />
      <Group
        label="Shadow and effects"
        className="grid grid-cols-2"
        aside={
          drawn && (
            <ColorOf
              what="Effect color"
              color={style?.effectColor ?? fromHex(readableEffectColor(drawn, letterColor(lettering)))}
              onChange={(effectColor) => pick({ effectColor })}
              reset={style?.effectColor === undefined ? undefined : { label: "Pick it for me", onReset: () => pick({ effectColor: undefined }) }}
            />
          )
        }
      >
        {EFFECTS.map(({ value, label }) => (
          <Choice key={label} picked={value === effect} className="px-1 first:col-span-2" onClick={() => pick({ effect: value })}>
            {label}
          </Choice>
        ))}
      </Group>
      {drawn && <Percent label={drawn === "outline" ? "How thick" : "How strong"} value={style?.strength ?? 100} {...EFFECT_STRENGTH} onChange={(strength) => pick({ strength })} />}
      {falls && (
        <Group label="It falls to the" className="grid grid-cols-3">
          {SHADOW_SIDES.map(({ value, label, Icon }) => (
            <Choice key={value} picked={value === (style?.shadowSide ?? falls)} onClick={() => pick({ shadowSide: value })}>
              <Icon aria-hidden className="size-4" /> {label}
            </Choice>
          ))}
        </Group>
      )}
      <MoreOptions>
        <Group
          label="Second color in the letters"
          aside={style?.colorEnd !== undefined && <ColorOf what="Second text color" color={style.colorEnd} onChange={(colorEnd) => pick({ colorEnd })} />}
        >
          {style?.colorEnd === undefined ? (
            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => pick({ colorEnd: 0x9146ff })}>
              <Plus /> Add a second color
            </Button>
          ) : (
            <Button variant="outline" size="sm" className="h-11 md:h-8" onClick={() => pick({ colorEnd: undefined })}>
              <X /> Back to one color
            </Button>
          )}
        </Group>
        <Percent label="Space between the letters" value={style?.spacing ?? 0} {...TEXT_SPACING} onChange={(spacing) => pick({ spacing })} />
      </MoreOptions>
      <PanelFooter>
        <CopyToAll onCopy={onCopy} />
        {style && (
          <Button variant="ghost" size="sm" onClick={() => onChange(undefined)}>
            <Undo2 /> Back to the theme
          </Button>
        )}
      </PanelFooter>
    </>
  );
}
