import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { type DiscordClipRule, listClipRules, listPostedClips, type PostedClip } from "@repo/supabase/queries/discord/servers/clips";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import { getTwitchUsernames, getUserPreferencesByUserId } from "@repo/supabase/queries/users/user";
import type { PickerOption } from "@repo/ui/components/discord/options";
import { type PreviewChannel, previewChannel } from "@/lib/discord/clips/examples";
import { type ClipRuleOnPage, draftOfRule } from "@/lib/discord/clips/rule-form";
import { problemTexts } from "@/lib/discord/problems";
import { listFolderOptions } from "./folders";

export interface ClipsOnPage {
  rules: ClipRuleOnPage[];
  folders: PickerOption[];
  posted: PostedClip[];
  /** Off: new clips only reach StreamWizard, and so Discord, after a sync by hand. */
  syncsClips: boolean;
  /** For the made-up posts in the previews. */
  channel: PreviewChannel;
}

/** The page says these itself, right where they can be solved. */
const SAID_BY_THE_PAGE = ["folder_gone", "clip_sync_off"];

/** What the clips page shows about the rules of a server of this account. */
export async function loadClips({ guild_id: guildId, user_id: userId }: { guild_id: string; user_id: string }): Promise<ClipsOnPage> {
  const [rules, folders, posted, preferences, problems, twitchNames] = await Promise.all([
    listClipRules(supabaseAdmin, guildId),
    listFolderOptions(userId),
    listPostedClips(supabaseAdmin, guildId),
    getUserPreferencesByUserId(supabaseAdmin, userId),
    listProblems(supabaseAdmin, guildId),
    getTwitchUsernames(supabaseAdmin, [userId]),
  ]);
  const problemsOf = (rule: DiscordClipRule) =>
    problemTexts(
      problems.filter(({ subject_id, code }) => subject_id === rule.id && !SAID_BY_THE_PAGE.includes(code)),
      "clips",
    );
  return {
    rules: rules.map((rule) => ({ id: rule.id, saved: draftOfRule(rule), postsFrom: rule.post_from, problems: problemsOf(rule) })),
    folders,
    posted,
    syncsClips: preferences?.sync_clips_on_end ?? false,
    channel: previewChannel(twitchNames.get(userId)),
  };
}
