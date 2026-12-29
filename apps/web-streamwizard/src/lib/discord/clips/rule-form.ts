import type { DiscordClipRule } from "@repo/supabase/queries/discord/servers/clips";
import type { z } from "zod";
import { clipRuleSchema } from "@/schemas/discord/clips";

/** What the form of a rule holds: a channel that isn't picked yet, and views as they are typed. */
export interface ClipRuleDraft {
  channelId: string | null;
  scope: "all" | "folder";
  folderId: string | null;
  minViews: string;
  text: string;
  /** Publishes them, when the channel is an announcement channel. */
  sendToFollowers: boolean;
}

/** A saved rule, as its form gets it. */
export interface ClipRuleOnPage {
  id: string;
  saved: ClipRuleDraft;
  /** Nothing from before this is posted. */
  postsFrom: string;
  problems: string[];
}

export const NEW_CLIP_RULE: ClipRuleDraft = { channelId: null, scope: "all", folderId: null, minViews: "0", text: "", sendToFollowers: false };

export const draftOfRule = (rule: DiscordClipRule): ClipRuleDraft => ({
  channelId: rule.channel_id,
  scope: rule.scope === "folder" ? "folder" : "all",
  folderId: rule.folder_id,
  minViews: String(rule.min_views),
  text: rule.text,
  sendToFollowers: rule.send_to_followers,
});

/** As the action takes it. An empty number of views is no minimum. */
export const ruleInput = (guildId: string, ruleId: string | null, draft: ClipRuleDraft): z.input<typeof clipRuleSchema> => ({
  guildId,
  ...(ruleId ? { ruleId } : {}),
  channelId: draft.channelId ?? "",
  scope: draft.scope,
  folderId: draft.scope === "folder" ? draft.folderId : null,
  minViews: Number(draft.minViews),
  text: draft.text,
  sendToFollowers: draft.sendToFollowers,
});

/** Other clips than before, so the rule starts again from the moment it is saved (updateClipRule). */
export const picksOtherClips = (draft: ClipRuleDraft, saved: ClipRuleDraft): boolean =>
  draft.scope !== saved.scope ||
  Number(draft.minViews) !== Number(saved.minViews) ||
  (draft.scope === "folder" && draft.folderId !== saved.folderId);
