"use client";

import { type Ref, useId, useRef } from "react";
import { type BannerElement, type BannerStyle, type BannerWords, isMovingBanner, letterColor, type VariableDefinition } from "@repo/discord-message";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Switch } from "../../ui/switch";
import { ColorDot } from "../color-dot";
import { fromHex } from "../discord-styles";
import { VariableMenu } from "../variable-menu";
import { Note } from "../panels/panel-parts";
import { TextStyle } from "./text-style";
import type { BannerPatch } from "./use-banner-upload";

interface LineProps {
  ref?: Ref<HTMLInputElement>;
  label: string;
  value: string;
  variables: VariableDefinition[];
  onChange: (value: string) => void;
  /** The color of this line, next to it. */
  color?: React.ReactNode;
}

const SWATCH = "size-11 shrink-0 rounded-md border shadow-xs outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring md:size-9";

function Line({ ref, label, value, variables, onChange, color }: LineProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const insert = (placeholder: string) => {
    const input = box.current?.querySelector("input");
    const from = input?.selectionStart ?? value.length;
    onChange(value.slice(0, from) + placeholder + value.slice(input?.selectionEnd ?? from));
    // Once the menu gave the focus back.
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(from + placeholder.length, from + placeholder.length);
    });
  };
  return (
    <div ref={box} className="space-y-1.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <VariableMenu variables={variables} onPick={insert} showLabel />
      </div>
      <div className="flex gap-2">
        <Input id={id} ref={ref} value={value} maxLength={400} className="h-11 md:h-9" onChange={(e) => onChange(e.target.value)} />
        {color}
      </div>
    </div>
  );
}

interface TextTabProps {
  /** The first text box. */
  ref: Ref<HTMLInputElement>;
  banner: BannerElement;
  themeId: string;
  /** The words as they are drawn, or null when there are none on it. */
  words: BannerWords | null;
  variables: VariableDefinition[];
  onChange: (patch: BannerPatch) => void;
  onCopy: (() => void) | undefined;
}

/** What a banner says, and how those words look. */
export function TextTab({ ref, banner, themeId, words, variables, onChange, onCopy }: TextTabProps) {
  const switchId = useId();
  const moves = isMovingBanner(banner, { themeId });
  const { style } = banner;
  const pick = (patch: BannerStyle) => onChange({ style: { ...style, ...patch } });
  // Without words on the banner there is nothing to color.
  const lettering = words?.text ? words.lettering : undefined;
  return (
    <>
      <Line
        ref={ref}
        label="Big text"
        value={banner.text}
        variables={variables}
        onChange={(text) => onChange({ text })}
        color={lettering && <ColorDot label="Color of the big text" color={fromHex(letterColor(lettering))} className={SWATCH} onChange={(color) => pick({ color })} />}
      />
      <Line
        label="Smaller text"
        value={banner.subtitle ?? ""}
        variables={variables}
        onChange={(subtitle) => onChange({ subtitle: subtitle || undefined })}
        color={
          lettering &&
          banner.subtitle && (
            <ColorDot
              label="Color of the smaller text"
              color={fromHex(letterColor({ ...lettering, layers: lettering.subtitle?.layers ?? lettering.layers }))}
              className={SWATCH}
              onChange={(subtitleColor) => pick({ subtitleColor })}
              reset={style?.subtitleColor === undefined ? undefined : { label: "Same as the big text", onReset: () => pick({ subtitleColor: undefined }) }}
            />
          )
        }
      />
      {moves ? (
        <Note>This background moves, so nothing can be written on it. Pick a still one first.</Note>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={switchId}>Show the text on the banner</Label>
          <Switch id={switchId} checked={Boolean(banner.drawText)} onCheckedChange={(drawText) => onChange({ drawText })} />
        </div>
      )}
      {words?.text && <TextStyle style={style} words={words} onChange={(style) => onChange({ style })} onCopy={onCopy} />}
    </>
  );
}
