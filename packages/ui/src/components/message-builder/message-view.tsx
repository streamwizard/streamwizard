"use client";

import { type BuiltMessage, type VariableDefinition, fillSamples } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { DISCORD } from "./discord-styles";
import { MessagePart } from "./message-part";
import type { BuilderTheme, PictureChoice } from "./types";

const NO_CHOICES = {};
const nothing = () => {};

export interface MessageViewProps {
  message: BuiltMessage;
  themes: readonly BuilderTheme[];
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  className?: string;
}

/** The finished message with every variable filled in, only to look at. */
export function MessageView({ message, themes, variables, pictures, className }: MessageViewProps) {
  const theme = themes.find(({ id }) => id === message.themeId) ?? themes[0];
  const filled = fillSamples(message, variables);
  return (
    <div
      inert
      data-preview
      className={cn("group/builder space-y-2 p-4 text-[15px] [zoom:0.8]", className)}
      style={{ backgroundColor: DISCORD.chat, color: DISCORD.text, fontFamily: DISCORD.font }}
    >
      {message.elements.map((element, i) => (
        <MessagePart
          key={element.id}
          // A banner fills in its own words.
          element={element.type === "banner" ? element : (filled.elements[i] ?? element)}
          message={message}
          theme={theme}
          variables={variables}
          pictures={pictures}
          buttonChoices={NO_CHOICES}
          disabled
          onChange={nothing}
        />
      ))}
    </div>
  );
}
