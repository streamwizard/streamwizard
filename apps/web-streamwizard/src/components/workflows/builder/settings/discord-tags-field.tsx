"use client";

import { Button, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { X } from "lucide-react";
import { Suspense } from "react";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { Notice, WithLists } from "./discord-pickers";

interface TagsFieldProps {
  id: string;
  value: unknown;
  max: number;
  /** The panel already says what's wrong with it. */
  hasIssue: boolean;
  onChange(value: string[]): void;
}

const readIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []);

type PickerProps = Omit<TagsFieldProps, "value"> & { picked: string[]; forumId: string; servers: DiscordServerChoices[] };

function TagPicker({ id, picked, forumId, max, hasIssue, onChange, servers }: PickerProps) {
  const forum = servers.flatMap((server) => server.forums).find((candidate) => candidate.id === forumId);
  // The forum's own field says what is wrong with the forum.
  if (!forum) return <NoTags picked={picked} />;
  const chosen = forum.tags.filter((tag) => picked.includes(tag.id));
  const gone = picked.filter((tagId) => !forum.tags.some((tag) => tag.id === tagId));
  const moderated = chosen.filter((tag) => tag.moderated).map((tag) => tag.name);
  if (forum.tags.length === 0 && gone.length === 0) return <Notice>This forum has no tags.</Notice>;
  return (
    <div className="space-y-2">
      <ToggleGroup id={id} type="multiple" variant="outline" spacing={2} className="flex-wrap" value={picked} onValueChange={onChange} aria-labelledby={`${id}-label`}>
        {forum.tags.map((tag) => (
          <ToggleGroupItem key={tag.id} value={tag.id} className="border-border data-[state=on]:border-primary px-2.5" disabled={picked.length >= max && !picked.includes(tag.id)}>
            {tag.name}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {gone.map((tagId) => (
        <Button key={tagId} type="button" variant="outline" size="sm" className="text-red-600" onClick={() => onChange(picked.filter((other) => other !== tagId))}>
          Take away the deleted tag <X className="h-4 w-4" />
        </Button>
      ))}
      {gone.length > 0 && !hasIssue && <Notice wrong>{gone.length === 1 ? "A tag you picked was deleted in Discord." : `${gone.length} tags you picked were deleted in Discord.`}</Notice>}
      {forum.needsTag && chosen.length === 0 && !hasIssue && <Notice>Every post in this forum needs a tag.</Notice>}
      {picked.length >= max && <Notice>{`A post has ${max} tags at most.`}</Notice>}
      {moderated.length > 0 && <Notice>{`Only moderators can use ${moderated.join(" and ")}, so the bot needs Manage Threads (Manage Posts) in this forum.`}</Notice>}
    </div>
  );
}

function NoTags({ picked }: { picked: string[] }) {
  return <Notice>{picked.length > 0 ? "We can't show this forum's tags right now. What you picked is still set." : "We can't show this forum's tags right now."}</Notice>;
}

/** Tags for a forum post, from the forum picked in the same step. */
export function DiscordTagsField({ value, ...props }: TagsFieldProps) {
  const forumId = useWorkflowBuilderStore((s) => s.definition.nodes.find((node) => node.id === s.selectedId)?.config.channelId);
  const { servers } = useBuilderOptions().discord;
  const picked = readIds(value);
  if (typeof forumId !== "string" || forumId === "") return <Notice>Pick a forum first. Its tags show here.</Notice>;
  if (!servers?.length) return <NoTags picked={picked} />;
  return (
    <Suspense fallback={<Notice>Asking Discord for the tags…</Notice>}>
      <WithLists>{(lists) => <TagPicker {...props} picked={picked} forumId={forumId} servers={lists} />}</WithLists>
    </Suspense>
  );
}
