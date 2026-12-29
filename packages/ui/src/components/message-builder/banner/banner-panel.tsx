"use client";

import { useEffect, useMemo, useRef } from "react";
import type { BannerElement, VariableDefinition } from "@repo/discord-message";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../ui/tabs";
import { BannerPicture } from "../banner-picture";
import { previewWords } from "../banner-preview";
import type { PickImage, PictureChoice } from "../types";
import { BackgroundTab } from "./background-tab";
import { LayoutTab } from "./layout-tab";
import { Panel } from "../panels/panel-parts";
import { PictureTab } from "./picture-tab";
import { TextTab } from "./text-tab";
import type { BannerPatch } from "./use-banner-upload";

export type BannerTab = "text" | "layout" | "picture" | "background";

interface BannerPanelProps {
  banner: BannerElement;
  themeId: string;
  /** What it is made on: the banner's own upload, else the picture of the theme. */
  imageUrl: string | undefined;
  /** Which of the banners this is, when there are more. */
  place?: string;
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  tab: BannerTab;
  onTab: (tab: BannerTab) => void;
  /** Goes up each time the text box should get the cursor. */
  focus: number;
  disabled?: boolean;
  onChange: (patch: BannerPatch) => void;
  /** Gives every banner this one's look in these. Undefined when they have it already. */
  copyLook: (looks: readonly ("style" | "layout" | "image" | "backdrop")[]) => (() => void) | undefined;
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
  /** Shows a button that closes it. */
  onDone?: () => void;
  className?: string;
}

/** Everything that can be changed about one banner. It stands next to the message, or right under the banner where there is no room. */
export function BannerPanel(props: BannerPanelProps) {
  const { banner, themeId, imageUrl, place, variables, pictures, tab, onTab, focus, disabled, onChange, copyLook, onUploadImage, onPickImage, onDone, className } = props;
  const text = useRef<HTMLInputElement>(null);
  const words = useMemo(() => previewWords(banner, themeId, variables), [banner, themeId, variables]);
  useEffect(() => {
    if (!focus) return;
    // Coming from another tab, the text box is only there a moment later. The copy that isn't in sight can't take the cursor.
    const frame = requestAnimationFrame(() => text.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [focus]);

  const tabs: { value: BannerTab; label: string }[] = [
    { value: "text", label: "Text" },
    { value: "layout", label: "Layout" },
    ...(pictures.length > 0 || onUploadImage || banner.picture ? [{ value: "picture" as const, label: "Picture" }] : []),
    { value: "background", label: "Background" },
  ];

  return (
    <Panel
      title="Banner"
      place={place}
      disabled={disabled}
      className={className}
      aside={
        onDone && (
          <Button size="sm" variant="outline" onClick={onDone}>
            Done
          </Button>
        )
      }
    >
      <Tabs value={tab} onValueChange={(next) => onTab(next as BannerTab)} className="gap-4 bg-inherit">
        {/* The banner itself scrolls away while its settings are changed. */}
        <div className="sticky top-0 z-10 -mx-1 space-y-2 bg-inherit px-1 pb-2">
          <div aria-hidden className={cn("mx-auto", banner.tall && "max-w-64")}>
            <BannerPicture imageUrl={banner.backdrop?.colors ? undefined : imageUrl} words={words} pictures={pictures} className="rounded-md" />
          </div>
          <TabsList className="w-full">
            {tabs.map(({ value, label }) => (
              <TabsTrigger key={value} value={value} className="px-1.5 text-xs @sm/builder:text-sm">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="text" className="space-y-4">
          <TextTab ref={text} banner={banner} themeId={themeId} words={words} variables={variables} onChange={onChange} onCopy={copyLook(["style"])} />
        </TabsContent>
        <TabsContent value="layout" className="space-y-4">
          <LayoutTab banner={banner} themeId={themeId} words={words} onChange={onChange} onCopy={copyLook(["layout"])} />
        </TabsContent>
        <TabsContent value="background" className="space-y-4">
          <BackgroundTab banner={banner} themeId={themeId} onChange={onChange} onCopy={copyLook(["image", "backdrop"])} onUploadImage={onUploadImage} onPickImage={onPickImage} />
        </TabsContent>
        <TabsContent value="picture" className="space-y-4">
          <PictureTab banner={banner} themeId={themeId} words={words} choices={pictures} onChange={onChange} onUploadImage={onUploadImage} onPickImage={onPickImage} />
        </TabsContent>
      </Tabs>
    </Panel>
  );
}
