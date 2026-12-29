"use client";

import { useRef } from "react";
import { Circle, Square, Squircle } from "lucide-react";
import { type BannerElement, type BannerFrame, type BannerWords, FRAME_SIZE, isMovingBanner, letterColor } from "@repo/discord-message";
import { fromHex } from "../discord-styles";
import { FileInput } from "../file-input";
import { PictureList, pictureUrl } from "../picture-list";
import { preparePicture } from "../prepare-picture";
import type { PickImage, PictureChoice } from "../types";
import { usePictureUpload } from "../use-picture-upload";
import { Choice, ColorOf, Group, Note, Percent } from "../panels/panel-parts";
import type { BannerPatch } from "./use-banner-upload";

/** The longest side we keep: the largest it is drawn, twice as sharp. */
const MAX_SIDE = 512;

const SHAPES = [
  { value: "round", label: "Round", Icon: Circle },
  { value: "rounded", label: "Rounded", Icon: Squircle },
  { value: "square", label: "Square", Icon: Square },
] as const;

const LINES = [
  { value: undefined, label: "None" },
  { value: "thin", label: "Thin" },
  { value: "normal", label: "Normal" },
  { value: "thick", label: "Thick" },
] as const;

const EFFECTS = [
  { value: undefined, label: "None" },
  { value: "shadow", label: "Shadow" },
  { value: "glow", label: "Glow" },
] as const;

interface PictureTabProps {
  banner: BannerElement;
  themeId: string;
  words: BannerWords | null;
  choices: readonly PictureChoice[];
  onChange: (patch: BannerPatch) => void;
  /** Left out where there is no storage for uploads. */
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
}

/** Puts a picture next to the words of a banner: somebody's, the server's icon or one of their own, and picks how it looks there. */
export function PictureTab({ banner, themeId, words, choices, onChange, onUploadImage, onPickImage }: PictureTabProps) {
  const { picture, frame } = banner;
  const file = useRef<HTMLInputElement>(null);
  const { upload, choose, uploading, error } = usePictureUpload({
    store: onUploadImage,
    pick: onPickImage,
    prepare: (picked) => preparePicture(picked, MAX_SIDE),
    onStored: (url) => onChange({ picture: { url } }),
  });
  if (isMovingBanner(banner, { themeId })) return <Note>This background moves, so no picture can go on it. Pick a still one first.</Note>;

  const url = pictureUrl(picture, choices);
  const line = frame?.line === false ? undefined : (frame?.lineWidth ?? "normal");
  const textColor = words ? fromHex(letterColor(words.lettering)) : 0xffffff;
  const pick = (patch: BannerFrame) => onChange({ frame: { ...frame, ...patch } });

  return (
    <>
      <PictureList
        choices={choices}
        value={picture}
        onPick={(next) => onChange({ picture: next })}
        onOwn={onUploadImage && (choose ?? (() => file.current?.click()))}
        canChoose={Boolean(choose)}
        uploading={uploading}
        error={error}
      />
      <FileInput ref={file} onFile={(next) => void upload(next)} />
      {typeof picture === "object" && /\.gif$/i.test(picture.url) && <Note>A gif stands still on a banner.</Note>}
      {url && (
        <>
          <Group label="Shape" className="grid grid-cols-3">
            {SHAPES.map(({ value, label, Icon }) => (
              <Choice key={value} picked={value === (frame?.shape ?? "round")} className="px-1" onClick={() => pick({ shape: value })}>
                <Icon aria-hidden className="size-4 max-sm:hidden" /> {label}
              </Choice>
            ))}
          </Group>
          <Percent label="Size" value={frame?.size ?? 100} {...FRAME_SIZE} onChange={(size) => pick({ size })} />
          <Group
            label="Line around it"
            className="grid grid-cols-2 @sm/builder:grid-cols-4"
            aside={
              line && (
                <ColorOf
                  what="Color of the line"
                  color={frame?.color ?? textColor}
                  onChange={(color) => pick({ color })}
                  reset={frame?.color === undefined ? undefined : { label: "Same as the text", onReset: () => pick({ color: undefined }) }}
                />
              )
            }
          >
            {LINES.map(({ value, label }) => (
              <Choice key={label} picked={value === line} className="px-1" onClick={() => pick(value ? { line: true, lineWidth: value } : { line: false })}>
                {label}
              </Choice>
            ))}
          </Group>
          <Group
            label="Behind it"
            className="grid grid-cols-3"
            aside={
              frame?.effect && (
                <ColorOf what="Color behind the picture" color={frame.effectColor ?? (frame.effect === "glow" ? textColor : 0)} onChange={(effectColor) => pick({ effectColor })} />
              )
            }
          >
            {EFFECTS.map(({ value, label }) => (
              <Choice key={label} picked={value === frame?.effect} onClick={() => pick({ effect: value })}>
                {label}
              </Choice>
            ))}
          </Group>
        </>
      )}
    </>
  );
}
