"use client";

import { type ComponentProps, type ReactNode, useState } from "react";
import { type BuiltMessage, type ElementPreset, parseBuiltMessage, type VariableDefinition } from "@repo/discord-message";
import { MessageBuilder, MessageView } from "@repo/ui/message-builder";
import { getBuilderThemes } from "@repo/ui/message-builder-themes";
import { DISCORD_BOT } from "@/components/discord/parts/components-preview";
import { AssetPickerDialog } from "@/components/shared/media/asset-picker-dialog";
import { checkPicture } from "@/lib/discord/messages/pictures";
import { MESSAGE_PARTS } from "@/lib/discord/messages/starting-points";
import type { AssetKind } from "@/lib/media/asset-mime";
import { uploadAsset } from "@/lib/media/upload-asset";

/** The bot can't write on a picture that moves, so those stay out. */
const THEMES = getBuilderThemes().filter(({ animated }) => !animated);

const PICTURES: AssetKind[] = ["image"];

interface PictureRequest {
  /** Makes an upload the size and shape it is shown in. Throws the sentence to show when it can't be used. */
  prepare(file: File): Promise<File>;
  /** Gets the address of the picture, or null when they changed their mind. Only the first answer counts. */
  done(url: string | null): void;
}

export interface DesignBuilderProps {
  /** Whether they can use their own pictures here. */
  uploads: boolean;
  value: BuiltMessage;
  onChange(message: BuiltMessage): void;
  variables: VariableDefinition[];
  buttonChoices: ComponentProps<typeof MessageBuilder>["buttonChoices"];
  presets?: ElementPreset[];
  /** Whose picture can be on it, for a message about somebody. */
  pictures?: ComponentProps<typeof MessageBuilder>["pictures"];
  maxElements?: number;
  /** What makes the bot post this, for a message that goes out more than once. */
  cause?: string;
  /** Finished messages they can start from. */
  templates?: ComponentProps<typeof MessageBuilder>["templates"];
  /** Shown under the message. */
  notes?: ReactNode;
  /** Shows a button that puts the first draft back. */
  onReset?(): void;
  disabled: boolean;
}

/** The finished message as Discord shows it, only to look at. */
export const DesignPreview = (props: Omit<ComponentProps<typeof MessageView>, "themes">) => <MessageView {...props} themes={THEMES} />;

/** The message builder as every message of a streamer gets it: our themes, and pictures from their media library. */
export function DesignBuilder({ uploads, onChange, presets = MESSAGE_PARTS, ...builder }: DesignBuilderProps) {
  /** The part of the message that asked for a picture. */
  const [request, setRequest] = useState<PictureRequest | null>(null);

  return (
    <>
      <MessageBuilder
        {...builder}
        // In the order it is stored in, or a saved message still looks changed.
        onChange={(next) => onChange(parseBuiltMessage(next) ?? next)}
        presets={presets}
        themes={THEMES}
        onUploadImage={uploads ? async (file) => (await uploadAsset(file)).url : undefined}
        onPickImage={uploads ? (prepare) => new Promise((done) => setRequest({ prepare, done })) : undefined}
        bot={DISCORD_BOT}
      />
      <AssetPickerDialog
        open={request !== null}
        onOpenChange={(open) => {
          if (open) return;
          request?.done(null);
          setRequest(null);
        }}
        title="Choose a picture"
        kindFilter={PICTURES}
        prepare={request?.prepare}
        check={checkPicture}
        onSelect={(picture) => request?.done(picture.url)}
      />
    </>
  );
}
