"use client";

import { addFieldRow, type EmbedElement, type RowSize } from "@repo/discord-message";
import { ColorOf, Group, Note, Panel } from "./panel-parts";
import { newRow, withAuthor } from "../embed-parts";
import { PictureSlot } from "../picture-slot";
import { RowSizes, sizesToAdd } from "../row-size";
import { RowPanel } from "./row-panel";
import type { PickImage, PictureChoice } from "../types";

interface EmbedPanelProps {
  embed: EmbedElement;
  place?: string;
  pictures: readonly PictureChoice[];
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
  /** The text in a row that somebody clicked. The panel is about its row then. */
  fieldId: string | null;
  onPickField: (id: string | null) => void;
  disabled?: boolean;
  onChange: (patch: Partial<Omit<EmbedElement, "id" | "type">>) => void;
}

/** What can be changed about a text block, or about one row in it, apart from the words. */
export function EmbedPanel({ embed, place, pictures, onUploadImage, onPickImage, fieldId, onPickField, disabled, onChange }: EmbedPanelProps) {
  const { author, picture, image, footerPicture, fields } = embed;
  const slot = { choices: pictures, onUpload: onUploadImage, onPick: onPickImage, disabled };
  const canHavePictures = pictures.length > 0 || onUploadImage !== undefined || Boolean(author?.picture || picture || image || footerPicture);

  const add = (size: RowSize) => {
    const added = newRow(size);
    onChange({ fields: addFieldRow(fields, added) });
    onPickField(added[0]!.id);
  };

  if (fieldId && fields.some(({ id }) => id === fieldId))
    return <RowPanel fieldId={fieldId} fields={fields} disabled={disabled} onChange={(next) => onChange({ fields: next })} onBack={() => onPickField(null)} />;
  return (
    <Panel title="Text block" place={place} disabled={disabled}>
      <Note>Click the words in the message to change them.</Note>
      <div className="flex min-h-9 items-center justify-between gap-2 text-sm text-muted-foreground">
        Line on the left
        <ColorOf what="Color of the line" color={embed.color} onChange={(color) => onChange({ color })} />
      </div>
      {canHavePictures && (
        <Group label="Pictures" className="flex-col gap-0">
          <PictureSlot {...slot} kind="corner" row="In the corner" label="the picture in the corner" value={picture} onChange={(next) => onChange({ picture: next })} />
          <PictureSlot {...slot} kind="large" row="Large, under the text" label="the large picture" value={image} onChange={(next) => onChange({ image: next })} />
          <PictureSlot {...slot} kind="icon" row="Next to the author" label="the author's picture" value={author?.picture} onChange={(next) => onChange(withAuthor(embed, { picture: next }))} />
          <PictureSlot {...slot} kind="icon" row="Next to the footer" label="the footer's picture" value={footerPicture} onChange={(next) => onChange({ footerPicture: next })} />
        </Group>
      )}
      <Group label="Add a row of text">
        <RowSizes sizes={sizesToAdd(fields)} onSize={add} />
      </Group>
      {fields.length > 0 && <Note>Click a row in the message to change or move it.</Note>}
    </Panel>
  );
}
