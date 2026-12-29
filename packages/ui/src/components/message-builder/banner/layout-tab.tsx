"use client";

import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignHorizontalSpaceAround,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  AlignVerticalSpaceAround,
  AlignVerticalSpaceBetween,
  type LucideIcon,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  Undo2,
} from "lucide-react";
import {
  type BannerElement,
  type BannerLayout,
  type BannerWords,
  fullLayout,
  isColumn,
  isMovingBanner,
  LAYOUT_ALIGN,
  LAYOUT_GAP,
  type LayoutAlign,
  type LayoutDirection,
  type LayoutJustify,
  type TextAlign,
  turnLayout,
} from "@repo/discord-message";
import { Fragment, Suspense, lazy } from "react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Choice, CopyToAll, Group, Note, PanelFooter, Percent } from "../panels/panel-parts";
import type { BannerPatch } from "./use-banner-upload";

const NothingToMove = lazy(() => import("../banner-lettering").then((module) => ({ default: module.NothingToMove })));

const DIRECTIONS: { value: LayoutDirection; label: string; className: string }[] = [
  { value: "row", label: "Left", className: "flex-row" },
  { value: "row-reverse", label: "Right", className: "flex-row-reverse" },
  { value: "column", label: "On top", className: "flex-col" },
  { value: "column-reverse", label: "Below", className: "flex-col-reverse" },
];

const SIDES = {
  across: { start: "Left", center: "Center", end: "Right" },
  down: { start: "Top", center: "Middle", end: "Bottom" },
} as const satisfies Record<string, Record<LayoutAlign, string>>;

const JUSTIFY_ICONS: Record<keyof typeof SIDES, Record<LayoutJustify, LucideIcon>> = {
  across: {
    start: AlignHorizontalJustifyStart,
    center: AlignHorizontalJustifyCenter,
    end: AlignHorizontalJustifyEnd,
    between: AlignHorizontalSpaceBetween,
    around: AlignHorizontalSpaceAround,
  },
  down: {
    start: AlignVerticalJustifyStart,
    center: AlignVerticalJustifyCenter,
    end: AlignVerticalJustifyEnd,
    between: AlignVerticalSpaceBetween,
    around: AlignVerticalSpaceAround,
  },
};

const ALIGN_ICONS: Record<keyof typeof SIDES, Record<LayoutAlign, LucideIcon>> = {
  across: { start: AlignStartVertical, center: AlignCenterVertical, end: AlignEndVertical },
  down: { start: AlignStartHorizontal, center: AlignCenterHorizontal, end: AlignEndHorizontal },
};

const SPACES = [
  { value: "between", label: "At the edges" },
  { value: "around", label: "Spread out" },
] as const;

const TEXT_SIDES: { value: TextAlign; label: string; Icon: LucideIcon }[] = [
  { value: "left", label: "Left", Icon: TextAlignStart },
  { value: "center", label: "Center", Icon: TextAlignCenter },
  { value: "right", label: "Right", Icon: TextAlignEnd },
];

const MOVES = { across: "Move left or right", down: "Move up or down" };

interface LayoutTabProps {
  banner: BannerElement;
  themeId: string;
  /** What is drawn on it, or null when that is nothing. */
  words: BannerWords | null;
  onChange: (patch: BannerPatch) => void;
  onCopy: (() => void) | undefined;
}

/** Where the picture and the words are. It is a flexbox, but nobody has to know: the labels say what moves, never "justify" or "align". */
export function LayoutTab({ banner, themeId, words, onChange, onCopy }: LayoutTabProps) {
  const { layout, tall } = banner;
  if (isMovingBanner(banner, { themeId })) return <Note>This background moves, so nothing can go on it. Pick a still one first.</Note>;

  const both = Boolean(words?.text && words.portrait);
  const { direction, justify, align, gap, textAlign } = fullLayout(layout, { tall, both });
  const [main, cross] = isColumn(direction) ? (["down", "across"] as const) : (["across", "down"] as const);
  const pick = (patch: BannerLayout) => onChange({ layout: { ...layout, ...patch } });
  const point = (to: LayoutDirection) => onChange({ layout: { ...turnLayout(layout ?? {}, direction, to), direction: to } });
  const setTall = (next: true | undefined) =>
    // The usual direction of a tall banner is another one.
    onChange({ tall: next, layout: layout && turnLayout(layout, direction, fullLayout(layout, { tall: next, both }).direction) });
  const hasLines = Boolean(words?.subtitle || words?.text.includes(" "));

  const moveAlong = words && (
    <Fragment key="along">
      <Group label={MOVES[main]} className="grid grid-cols-6">
        {LAYOUT_ALIGN.map((value) => {
          const Icon = JUSTIFY_ICONS[main][value];
          return (
            <Choice key={value} picked={value === justify} className="col-span-2 px-1" onClick={() => pick({ justify: value })}>
              <Icon aria-hidden className="size-4" /> {SIDES[main][value]}
            </Choice>
          );
        })}
        {both &&
          SPACES.map(({ value, label }) => {
            const Icon = JUSTIFY_ICONS[main][value];
            return (
              <Choice key={value} picked={value === justify} className="col-span-3 px-1" onClick={() => pick({ justify: value })}>
                <Icon aria-hidden className="size-4 max-sm:hidden" /> {label}
              </Choice>
            );
          })}
      </Group>
      <Suspense fallback={null}>
        <NothingToMove words={words} />
      </Suspense>
    </Fragment>
  );
  const moveAcross = (
    <Group key="across" label={MOVES[cross]} className="grid grid-cols-3">
      {LAYOUT_ALIGN.map((value) => {
        const Icon = ALIGN_ICONS[cross][value];
        return (
          <Choice key={value} picked={value === align} className="px-1" onClick={() => pick({ align: value })}>
            <Icon aria-hidden className="size-4" /> {SIDES[cross][value]}
          </Choice>
        );
      })}
    </Group>
  );

  return (
    <>
      {both && (
        <Group label="Where the picture goes" className="grid grid-cols-2">
          {DIRECTIONS.map(({ value, label, className }) => (
            <Choice key={value} picked={value === direction} className="gap-2 px-1" onClick={() => point(value)}>
              <span aria-hidden className={cn("flex w-7 shrink-0 items-center justify-center gap-0.5", className)}>
                <span className="size-2 rounded-full bg-current" />
                <span className="h-1 w-3.5 rounded-full bg-current" />
              </span>
              {label}
            </Choice>
          ))}
        </Group>
      )}
      {/* Left or right always comes first, whichever of the two the direction makes it. */}
      {words && (words.text || words.portrait) && (main === "across" ? [moveAlong, moveAcross] : [moveAcross, moveAlong])}
      {both && <Percent label="Space between picture and text" value={gap} {...LAYOUT_GAP} onChange={(next) => pick({ gap: next })} />}
      {hasLines && (
        <Group label="Line up the text" className="grid grid-cols-3">
          {TEXT_SIDES.map(({ value, label, Icon }) => (
            <Choice key={value} picked={value === textAlign} className="px-1" onClick={() => pick({ textAlign: value })}>
              <Icon aria-hidden className="size-4" /> {label}
            </Choice>
          ))}
        </Group>
      )}
      <Group label="Banner height" className="grid grid-cols-2">
        <Choice picked={!tall} onClick={() => setTall(undefined)}>
          Normal
        </Choice>
        <Choice picked={Boolean(tall)} onClick={() => setTall(true)}>
          Tall
        </Choice>
      </Group>
      <PanelFooter>
        <CopyToAll onCopy={onCopy} />
        {layout && (
          <Button variant="ghost" size="sm" onClick={() => onChange({ layout: undefined })}>
            <Undo2 /> Back to the usual layout
          </Button>
        )}
      </PanelFooter>
    </>
  );
}
