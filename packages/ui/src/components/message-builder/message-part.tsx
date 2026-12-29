"use client";

import { type BuiltMessage, type MessageElement, type VariableDefinition, updateElement } from "@repo/discord-message";
import { BannerElement, type BannerEditing } from "./banner-element";
import { ButtonsElement } from "./buttons-element";
import { EmbedElement } from "./embed-element";
import { FoldoutElement } from "./foldout-element";
import { RoleMenuElement } from "./role-menu-element";
import type { BuilderTheme, ButtonChoices, PickImage, PictureChoice } from "./types";

interface MessagePartProps {
  element: MessageElement;
  /** The message it is part of. */
  message: BuiltMessage;
  theme: BuilderTheme | undefined;
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  buttonChoices: ButtonChoices;
  /** Where the settings of a banner are. Left out where nothing can be changed. */
  bannerEditing?: BannerEditing;
  /** Opens the settings of a button next to the message, see ButtonsElement. */
  onEditButton?: (buttonId: string) => boolean;
  /** The settings of a role dropdown, for where there is no room next to the message. */
  menuPanel?: React.ReactNode;
  /** The field of a text block that somebody clicked. */
  fieldId?: string | null;
  onPickField?: (id: string | null) => void;
  onUploadImage?: (file: File) => Promise<string>;
  onPickImage?: PickImage;
  disabled?: boolean;
  /** Called with the whole next message. */
  onChange: (next: BuiltMessage) => void;
}

const nothing = () => {};
const NOT_EDITING: BannerEditing = { onEdit: () => {}, panel: null };

/** One part of a message as Discord shows it, with what is needed to change it. */
export function MessagePart({ element, message, theme, variables, pictures, buttonChoices, bannerEditing = NOT_EDITING, onEditButton, menuPanel, fieldId = null, onPickField = nothing, onUploadImage, onPickImage, disabled, onChange }: MessagePartProps) {
  const shared = { variables, disabled, onChange: (patch: Parameters<typeof updateElement>[2]) => onChange(updateElement(message, element.id, patch)) };
  switch (element.type) {
    case "banner":
      return (
        <BannerElement
          {...shared}
          banner={element}
          themeId={message.themeId}
          imageUrl={element.image?.url ?? theme?.imageUrl}
          pictures={pictures}
          onUploadImage={onUploadImage}
          editing={bannerEditing}
        />
      );
    case "buttons":
      return <ButtonsElement {...shared} row={element} choices={buttonChoices} onEdit={onEditButton} />;
    case "roles":
      return <RoleMenuElement menu={element} variables={variables} panel={menuPanel} />;
    case "foldout":
      return <FoldoutElement {...shared} foldout={element} />;
    case "embed":
      return <EmbedElement {...shared} embed={element} pictures={pictures} fieldId={fieldId} onPickField={onPickField} onUploadImage={onUploadImage} onPickImage={onPickImage} />;
  }
}
