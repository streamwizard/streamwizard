"use client";

import { useState } from "react";
import { LayoutTemplate } from "lucide-react";
import { type BuiltMessage, type VariableDefinition, fillSamples } from "@repo/discord-message";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "../ui/dialog";
import { DISCORD } from "./discord-styles";
import { MessagePart } from "./message-part";
import type { BuilderTemplate, BuilderTheme, PictureChoice } from "./types";

interface TemplateDialogProps {
  templates: readonly BuilderTemplate[];
  themes: BuilderTheme[];
  variables: VariableDefinition[];
  pictures: readonly PictureChoice[];
  disabled?: boolean;
  onPick: (message: BuiltMessage) => void;
}

const NO_CHOICES = {};
const nothing = () => {};

/** The finished message, only to look at. */
function MessageView({ message, themes, variables, pictures }: { message: BuiltMessage } & Pick<TemplateDialogProps, "themes" | "variables" | "pictures">) {
  const theme = themes.find(({ id }) => id === message.themeId) ?? themes[0];
  const filled = fillSamples(message, variables);
  return (
    <div
      inert
      data-preview
      className="group/builder flex-1 space-y-2 p-4 text-[15px] [zoom:0.8]"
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

/** Finished messages to start from, each as it looks in Discord. */
export function TemplateDialog({ templates, themes, variables, pictures, disabled, onPick }: TemplateDialogProps) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-11 md:h-8" disabled={disabled}>
          <LayoutTemplate />
          Templates
        </Button>
      </DialogTrigger>
      <DialogContent className="flex h-dvh max-w-none flex-col gap-4 rounded-none border-0 p-0 sm:h-[85dvh] sm:max-w-4xl sm:rounded-lg sm:border">
        <DialogHeader className="px-4 pt-4 pr-12 text-left sm:px-6 sm:pt-6">
          <DialogTitle>Templates</DialogTitle>
          <DialogDescription>Pick one and make it yours. It replaces the message you have now, and you can undo that.</DialogDescription>
        </DialogHeader>
        {/* The list keeps its own height in here, or a low window would squeeze the cards. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4 sm:px-6 sm:pb-6">
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {templates.map(({ id, label, description, message }) => (
              <li
                key={id}
                className="relative flex flex-col overflow-hidden rounded-lg border transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 hover:border-primary/60"
              >
                <MessageView message={message} themes={themes} variables={variables} pictures={pictures} />
                <div className="border-t p-3">
                  <button
                    type="button"
                    className="text-left text-sm font-medium outline-none after:absolute after:inset-0"
                    onClick={() => {
                      onPick(message);
                      setOpen(false);
                    }}
                  >
                    {label}
                  </button>
                  <p className="text-xs text-muted-foreground">{description}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
