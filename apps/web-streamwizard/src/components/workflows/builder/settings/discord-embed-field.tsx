"use client";

import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Label, Switch } from "@repo/ui";
import { type DiscordEmbedConfig, DiscordEmbedSchema } from "@repo/workflows/catalog/discord";
import { variablesBefore } from "@repo/workflows/definition/variables";
import { ChevronDown, Plus, X } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { embedTextIssue, fieldTextIssue, readEmbed } from "./discord-embed-value";
import { MediaLinkField } from "./media-link-field";
import { TemplateField } from "./template-field";

type DiscordEmbedFieldProps = {
  id: string;
  value: unknown;
  onChange(value: DiscordEmbedConfig | null): void;
};

/** Discord's cap on fields in one embed. */
const MAX_FIELDS = 25;

function Row({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <Label id={`${id}-label`} htmlFor={id} className="text-xs" data-record="true">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** Under a text box: why its text can't be saved as it is. */
function TextIssue({ message }: { message: string | null }) {
  return message && <p className="text-xs text-red-600">{message}</p>;
}

/**
 * "Post to Discord": the embed as a form, top to bottom in the order Discord
 * shows it. Every text takes values (@); links must be https to be sent.
 */
export function DiscordEmbedField({ id, value, onChange }: DiscordEmbedFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const photos = useMemo(() => (selectedId ? variablesBefore(definition, selectedId).filter((variable) => variable.picture) : []), [definition, selectedId]);
  const embed = readEmbed(value);
  if (!embed) {
    return (
      <Button id={id} type="button" variant="outline" size="sm" onClick={() => onChange(DiscordEmbedSchema.parse({}))}>
        <Plus className="h-4 w-4" /> Add an embed
      </Button>
    );
  }

  const set = (patch: Partial<DiscordEmbedConfig>) => onChange({ ...embed, ...patch });
  const setField = (index: number, patch: Partial<DiscordEmbedConfig["fields"][number]>) =>
    set({ fields: embed.fields.map((field, i) => (i === index ? { ...field, ...patch } : field)) });
  const text = (key: "title" | "url" | "description" | "authorName" | "footer", label: string, placeholder?: string) => (
    <Row id={`${id}-${key}`} label={label}>
      <TemplateField id={`${id}-${key}`} value={embed[key]} placeholder={placeholder} onChange={(next) => set({ [key]: next })} />
      <TextIssue message={embedTextIssue(key, embed[key])} />
    </Row>
  );

  const picture = (key: "authorIconUrl" | "thumbnailUrl" | "imageUrl", label: string) => (
    <Row id={`${id}-${key}`} label={label}>
      <MediaLinkField kind="image" id={`${id}-${key}`} value={embed[key]} photos={photos} onChange={(next) => set({ [key]: next })} />
    </Row>
  );

  return (
    <div className="space-y-3 rounded-lg border p-3" style={{ borderLeftColor: embed.color, borderLeftWidth: 4 }}>
      <div className="flex items-center gap-2">
        <Label htmlFor={`${id}-color`} className="text-xs" data-record="true">
          Color
        </Label>
        <Input id={`${id}-color`} type="color" className="h-8 w-12 cursor-pointer p-1" value={embed.color} onChange={(e) => set({ color: e.target.value })} />
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground ml-auto" onClick={() => onChange(null)}>
          <X className="h-4 w-4" /> Remove embed
        </Button>
      </div>

      {text("title", "Title")}
      {text("url", "Title link", "https://…")}
      {text("description", "Text")}

      <div className="space-y-2">
        <p className="text-xs font-medium" data-record="true">
          Fields
        </p>
        {embed.fields.map((field, index) => (
          // Fields have no id of their own; their place in the list is who they are, as in Discord.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above.
          <div key={index} className="bg-muted/30 space-y-2 rounded-md border p-2">
            <TemplateField id={`${id}-field-${index}-name`} value={field.name} placeholder="Name" label={`Field ${index + 1}: name`} onChange={(name) => setField(index, { name })} />
            <TextIssue message={fieldTextIssue("name", field.name)} />
            <TemplateField id={`${id}-field-${index}-value`} value={field.value} placeholder="Value" label={`Field ${index + 1}: value`} onChange={(next) => setField(index, { value: next })} />
            <TextIssue message={fieldTextIssue("value", field.value)} />
            <div className="flex items-center gap-2">
              <Switch id={`${id}-field-${index}-inline`} checked={field.inline} onCheckedChange={(inline) => setField(index, { inline })} />
              <Label htmlFor={`${id}-field-${index}-inline`} className="text-xs" data-record="true">
                Next to the field before it
              </Label>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ml-auto h-7 w-7"
                aria-label="Remove field"
                onClick={() => set({ fields: embed.fields.filter((_, i) => i !== index) })}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={embed.fields.length >= MAX_FIELDS}
          onClick={() => set({ fields: [...embed.fields, { name: "", value: "", inline: false }] })}
        >
          <Plus className="h-4 w-4" /> Add a field
        </Button>
      </div>

      {/* Open when there is a photo to put in: that is what they came for. */}
      <Collapsible defaultOpen={photos.length > 0}>
        <CollapsibleTrigger className="text-muted-foreground flex items-center gap-1 text-xs">
          <ChevronDown className="h-4 w-4" /> Author and pictures
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-3 space-y-3">
          {text("authorName", "Author")}
          {picture("authorIconUrl", "Author icon")}
          {picture("thumbnailUrl", "Small picture (top right)")}
          {picture("imageUrl", "Big picture")}
        </CollapsibleContent>
      </Collapsible>

      {text("footer", "Footer")}
      <div className="flex items-center gap-2">
        <Switch id={`${id}-timestamp`} checked={embed.timestamp} onCheckedChange={(timestamp) => set({ timestamp })} />
        <Label htmlFor={`${id}-timestamp`} className="text-xs" data-record="true">
          Show the time it was posted
        </Label>
      </div>
    </div>
  );
}
