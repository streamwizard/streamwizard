"use client";

import { useRef } from "react";
import { ImageUp, Loader2, Plus, Undo2, X } from "lucide-react";
import { type BannerBackdrop, type BannerElement, bannerSize, colorHex, isMovingBanner, MAX_DIM } from "@repo/discord-message";
import { Button } from "../../ui/button";
import { ColorDot } from "../color-dot";
import { FileInput } from "../file-input";
import type { PickImage } from "../types";
import { pictureLabel } from "../use-picture-upload";
import { Choice, ColorOf, CopyToAll, Group, PanelFooter, Percent } from "../panels/panel-parts";
import { type BannerPatch, useBannerUpload } from "./use-banner-upload";

// Pairs that white letters can be read on. The first is StreamWizard purple (docs/branding.md).
const GRADIENTS: { name: string; colors: [number, number] }[] = [
  { name: "Purple", colors: [0x9146ff, 0x2a0f5c] },
  { name: "Blue", colors: [0x3b82f6, 0x1e1b6b] },
  { name: "Ocean", colors: [0x0e9aa7, 0x0b3954] },
  { name: "Forest", colors: [0x2f9e5b, 0x0b3d2e] },
  { name: "Sunset", colors: [0xf0653a, 0x8a1c5c] },
  { name: "Pink", colors: [0xe0489a, 0x6d28d9] },
  { name: "Red", colors: [0xdc3545, 0x4a0d18] },
  { name: "Night", colors: [0x3a3f4b, 0x0b0c10] },
];

const FLOWS = [
  { value: "diagonal", label: "Diagonal" },
  { value: "across", label: "Across" },
  { value: "down", label: "Down" },
  { value: "round", label: "Round" },
] as const;

const BORDERS = [
  { value: undefined, label: "None" },
  { value: "thin", label: "Thin" },
  { value: "thick", label: "Thick" },
] as const;

const css = (colors: readonly number[]) => `linear-gradient(135deg, ${colorHex(colors[0] ?? 0)}, ${colorHex(colors[1] ?? colors[0] ?? 0)})`;

interface BackgroundTabProps {
  banner: BannerElement;
  themeId: string;
  onChange: (patch: BannerPatch) => void;
  /** Left out where there is no storage for uploads. */
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
  onCopy: (() => void) | undefined;
}

/** What is behind the words: the theme, a picture of their own, or colours. */
export function BackgroundTab({ banner, themeId, onChange, onUploadImage, onPickImage, onCopy }: BackgroundTabProps) {
  const { image, backdrop, tall } = banner;
  const file = useRef<HTMLInputElement>(null);
  // Nothing can be drawn on a picture that moves.
  const moves = isMovingBanner(banner, { themeId });
  const { upload, choose, uploading, error } = useBannerUpload({ banner, themeId, onChange, onUploadImage, onPickImage });
  const { colors, border } = backdrop ?? {};
  const { width, height } = bannerSize(tall && !moves);
  const pick = (patch: BannerBackdrop) => onChange({ backdrop: { ...backdrop, ...patch } });

  return (
    <>
      <Group label="Your own picture">
        {onUploadImage ? (
          <>
            <Button variant="outline" size="sm" disabled={uploading} onClick={choose ?? (() => file.current?.click())}>
              {uploading ? <Loader2 className="animate-spin" /> : <ImageUp />} {pictureLabel(Boolean(image), Boolean(choose))}
            </Button>
            <p className="w-full text-xs text-muted-foreground">
              {width}x{height} fits best. Png, jpg or gif.
            </p>
            {error && (
              <p className="w-full text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            <FileInput ref={file} onFile={(picked) => void upload(picked)} />
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Image uploads aren&apos;t set up here.</p>
        )}
      </Group>
      <Group label="Colors" className="grid grid-cols-8">
        {GRADIENTS.map(({ name, colors: pair }) => (
          <button
            key={name}
            type="button"
            aria-label={name}
            title={name}
            aria-pressed={colors?.join() === pair.join()}
            onClick={() => pick({ colors: pair })}
            className="h-8 rounded-md border outline-offset-2 transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:outline-2 aria-pressed:outline-primary"
            style={{ backgroundImage: css(pair) }}
          />
        ))}
      </Group>
      {colors && (
        <Group label="Your own colors" className="items-center">
          {colors.map((color, i) => (
            <ColorDot key={i} label={i === 0 ? "First color" : "Second color"} color={color} onChange={(next) => pick({ colors: colors.map((old, at) => (at === i ? next : old)) })} />
          ))}
          {colors.length === 1 ? (
            <Button variant="ghost" size="sm" onClick={() => pick({ colors: [...colors, 0x111214] })}>
              <Plus /> Second color
            </Button>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => pick({ colors: colors.slice(0, 1) })}>
              <X /> One color
            </Button>
          )}
        </Group>
      )}
      {colors && colors.length > 1 && (
        <Group label="How they run" className="grid grid-cols-2 @sm/builder:grid-cols-4">
          {FLOWS.map(({ value, label }) => (
            <Choice key={value} picked={value === (backdrop?.flow ?? "diagonal")} className="px-1" onClick={() => pick({ flow: value })}>
              {label}
            </Choice>
          ))}
        </Group>
      )}
      {!moves && (
        <>
          <Percent
            label={backdrop?.dimColor ? "Color over it" : "Make it darker"}
            aside={<ColorOf what="Color over the background" color={backdrop?.dimColor ?? 0} onChange={(dimColor) => pick({ dimColor, dim: backdrop?.dim || 30 })} />}
            value={backdrop?.dim ?? 0}
            min={0}
            max={MAX_DIM}
            onChange={(dim) => pick({ dim })}
          />
          <Group
            label="Border"
            className="grid grid-cols-3"
            aside={border && <ColorOf what="Border color" color={border.color} onChange={(color) => pick({ border: { ...border, color } })} />}
          >
            {BORDERS.map(({ value, label }) => (
              <Choice key={label} picked={value === border?.width} onClick={() => pick({ border: value && { color: border?.color ?? 0xffffff, width: value } })}>
                {label}
              </Choice>
            ))}
          </Group>
        </>
      )}
      <PanelFooter>
        <CopyToAll onCopy={onCopy} />
        {(image || backdrop) && (
          <Button variant="ghost" size="sm" onClick={() => onChange({ image: null, backdrop: undefined })}>
            <Undo2 /> Back to the theme
          </Button>
        )}
      </PanelFooter>
    </>
  );
}
