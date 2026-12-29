"use client";

import { useRef } from "react";
import { addFieldRow, type EmbedElement as Embed, type EmbedField, type RowSize, type VariableDefinition } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { ColorDot } from "./color-dot";
import { DISCORD } from "./discord-styles";
import { EDIT_ONLY, EMPTY_PART, TOOLS } from "./element-shell";
import { EmbedFields } from "./embed-fields";
import { newRow, withAuthor } from "./embed-parts";
import { InlineText } from "./inline-text";
import { LinkMenu } from "./link-menu";
import { PictureSlot } from "./picture-slot";
import { AddRowMenu } from "./row-size";
import { TextTools, useTextTools } from "./text-tools";
import type { PickImage, PictureChoice } from "./types";

interface EmbedElementProps {
  embed: Embed;
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
  /** The text in a row that somebody clicked, and null for any other part. */
  fieldId: string | null;
  onPickField: (id: string | null) => void;
  disabled?: boolean;
  onChange: (patch: Partial<Omit<Embed, "id" | "type">>) => void;
}

/** Which text the caret was last in: a top-level part, or one side of a field. */
type Target = { part: "author" | "title" | "description" | "footer" } | { part: "field"; fieldId: string; side: "name" | "value" };

/** Discord only shows links in the text of the block and of a field, not in titles and headings. */
const linksGoTo = (target: Target): Target => {
  if (target.part === "description" || (target.part === "field" && target.side === "value")) return target;
  return target.part === "field" ? { ...target, side: "value" } : { part: "description" };
};

/** A text block laid out as in Discord, with a box for every part that is still empty. */
export function EmbedElement({ embed, variables, pictures, onUploadImage, onPickImage, fieldId, onPickField, disabled, onChange }: EmbedElementProps) {
  const setAuthor = (patch: Parameters<typeof withAuthor>[1]) => onChange(withAuthor(embed, patch));
  const setField = (fieldId: string, patch: Partial<Omit<EmbedField, "id">>) =>
    onChange({ fields: embed.fields.map((field) => (field.id === fieldId ? { ...field, ...patch } : field)) });

  const tools = useTextTools<Target>({
    read: (target) => {
      if (target.part === "field") return embed.fields.find((f) => f.id === target.fieldId)?.[target.side] ?? null;
      return target.part === "author" ? (embed.author?.name ?? "") : embed[target.part];
    },
    write: (target, value) => {
      if (target.part === "field") setField(target.fieldId, { [target.side]: value });
      else if (target.part === "author") setAuthor({ name: value });
      else onChange({ [target.part]: value });
    },
    linksGoTo,
    main: { part: "description" },
  });
  const { remember, openLink, openLinkIn, linkMenu, linkTarget } = tools;
  /** The menu for a link in a field opens at that field, from whichever button. */
  const linkFieldId = linkTarget?.part === "field" ? linkTarget.fieldId : null;
  const addRow = (size: RowSize) => {
    const added = newRow(size);
    onChange({ fields: addFieldRow(embed.fields, added) });
    onPickField(added[0]!.id);
  };
  const fieldsBox = useRef<HTMLDivElement>(null);
  /** Any other part of the text. Not between the fields, where a drag can end, and not in a menu, which is elsewhere on the page. */
  const leaveField = ({ target, currentTarget }: React.SyntheticEvent) => {
    if (currentTarget.contains(target as Node) && !fieldsBox.current?.contains(target as Node)) onPickField(null);
  };

  const text = { variables, disabled, emptyClassName: EMPTY_PART };
  const slot = { choices: pictures, onUpload: onUploadImage, onPick: onPickImage, disabled };
  const setColor = (color: number) => onChange({ color });

  return (
    <div className="relative max-w-[520px] rounded-[4px] py-3 pl-4 pr-4 text-sm" style={{ backgroundColor: DISCORD.embed, color: DISCORD.text }}>
      <ColorDot
        color={embed.color}
        onChange={setColor}
        disabled={disabled}
        label="Color of the line"
        className={cn(
          "absolute inset-y-0 left-0 w-1 rounded-l-[4px] transition-[width] enabled:hover:w-2 focus-visible:w-2 focus-visible:outline-2 focus-visible:outline-[#5865f2]",
          // Easier to hit than it is wide.
          "before:absolute before:inset-y-0 before:-left-1 before:w-4",
        )}
      />
      <div className={TOOLS}>
        <TextTools tools={linkFieldId ? { ...tools, linkMenu: { ...linkMenu, draft: null } } : tools} variables={variables} disabled={disabled} />
        <ColorDot color={embed.color} onChange={setColor} disabled={disabled} />
      </div>

      {/* The fields go under an empty box for a picture, and next to a picture, as in Discord. */}
      <div onClickCapture={leaveField} onFocusCapture={leaveField} className="grid grid-cols-[minmax(0,1fr)_auto] gap-y-2">
        <div className="space-y-2">
          <div className={cn("flex items-center gap-2", !embed.author && EDIT_ONLY)}>
            <PictureSlot {...slot} kind="icon" label="the author's picture" value={embed.author?.picture} onChange={(picture) => setAuthor({ picture })} />
            <InlineText
              {...text}
              value={embed.author?.name ?? ""}
              onChange={(name) => setAuthor({ name })}
              onCaret={remember({ part: "author" })}
              placeholder="Author"
              aria-label="Embed author"
              plain
              className="min-w-0 flex-1 font-semibold leading-[1.375] text-[#f2f3f5]"
            />
          </div>
          <InlineText
            {...text}
            value={embed.title}
            onChange={(title) => onChange({ title })}
            onCaret={remember({ part: "title" })}
            placeholder="Title"
            aria-label="Embed title"
            className="text-base font-semibold leading-[1.375] text-[#f2f3f5]"
          />
          <InlineText
            {...text}
            value={embed.description}
            onChange={(description) => onChange({ description })}
            onCaret={remember({ part: "description" })}
            placeholder="Write something here"
            aria-label="Embed text"
            onLinkShortcut={openLink}
            multiline
            className="leading-[1.375]"
          />
        </div>
        <PictureSlot
          {...slot}
          kind="corner"
          label="the picture in the corner"
          value={embed.picture}
          onChange={(picture) => onChange({ picture })}
          className={cn("ml-4 self-start", embed.picture && "row-span-2")}
        />

        <div ref={fieldsBox} className={cn("col-start-1 space-y-2 empty:hidden", !embed.picture && "col-span-2")}>
          {embed.fields.length > 0 && (
            <EmbedFields
              fields={embed.fields}
              disabled={disabled}
              pickedId={fieldId}
              onPick={onPickField}
              onChange={(fields) => onChange({ fields })}
              linkMenu={({ id }, button) => (
                <LinkMenu
                  {...linkMenu}
                  draft={id === linkFieldId ? linkMenu.draft : null}
                  onOpen={() => openLinkIn({ has: (target) => target.part === "field" && target.fieldId === id, main: { part: "field", fieldId: id, side: "value" } })}
                >
                  {button}
                </LinkMenu>
              )}
            >
              {(field) => (
                <div className="space-y-1">
                  {/* Without a heading its line stays empty, as in Discord. The box for it shows once the text is clicked. */}
                  <div className="min-h-[1.375em]">
                    <InlineText
                      {...text}
                      emptyClassName={cn(EMPTY_PART, field.id !== fieldId && "opacity-0 hover:opacity-100")}
                      value={field.name}
                      onChange={(name) => setField(field.id, { name })}
                      onCaret={remember({ part: "field", fieldId: field.id, side: "name" })}
                      placeholder="Heading (optional)"
                      aria-label="Heading in a row"
                      className="font-semibold leading-[1.375] text-[#f2f3f5]"
                    />
                  </div>
                  <InlineText
                    {...text}
                    value={field.value}
                    onChange={(value) => setField(field.id, { value })}
                    onCaret={remember({ part: "field", fieldId: field.id, side: "value" })}
                    placeholder="Text"
                    aria-label="Text in a row"
                    // A new row starts in its first text.
                    startEditing={field.id === fieldId && !field.name && !field.value}
                    onLinkShortcut={openLink}
                    multiline
                    className="leading-[1.375]"
                  />
                </div>
              )}
            </EmbedFields>
          )}
          <AddRowMenu fields={embed.fields} disabled={disabled} onAdd={addRow} className={EDIT_ONLY} />
        </div>
      </div>

      <PictureSlot {...slot} kind="large" label="the large picture" value={embed.image} onChange={(image) => onChange({ image })} className="mt-3" />
      <div className={cn("mt-2 flex items-center gap-2", !embed.footer && !embed.footerPicture && EDIT_ONLY)}>
        <PictureSlot {...slot} kind="icon" label="the footer's picture" value={embed.footerPicture} onChange={(footerPicture) => onChange({ footerPicture })} />
        <InlineText
          {...text}
          value={embed.footer}
          onChange={(footer) => onChange({ footer })}
          onCaret={remember({ part: "footer" })}
          placeholder="Footer"
          aria-label="Embed footer"
          plain
          className="min-w-0 flex-1 text-xs leading-4 text-[#dbdee1]"
        />
      </div>
    </div>
  );
}
