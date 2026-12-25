import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import { listTicketPanels } from "@repo/supabase/queries/discord/servers/ticket-panels";
import { parseTicketMessages } from "@repo/discord-message";
import { listTicketCategories, listTicketFormFields, type TicketCategory } from "@repo/supabase/queries/tickets/config";
import { hasWorkingHours, parseWorkingHours } from "@repo/supabase/queries/tickets/hours";
import { countOpenTickets, type DiscordTicketSettings, getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { problemTexts } from "@/lib/discord/problems";
import { fromStoredHours } from "@/lib/discord/tickets/hours";
import { CLOSE_MODES, nearest, QUIET_CHOICES, SLOW_MODE_CHOICES, WAIT_CHOICES } from "@/lib/discord/tickets/limits";
import { openingText } from "@/lib/discord/tickets/opening";
import { type PanelText, panelText, readDesign } from "@/lib/discord/tickets/panel";
import type { TicketClosingForm, TicketHoursForm, TicketPanelForm, TicketSettingsForm, TicketSubjectForm } from "@/schemas/discord/tickets";
import { toQuestions } from "./questions";

export interface PanelRow {
  id: string;
  saved: Omit<TicketPanelForm, "channelId"> & { channelId: string | null };
  /** A message of it is in Discord, as far as we know. */
  posted: boolean;
  problems: string[];
}

export interface SubjectRow {
  id: string;
  saved: TicketSubjectForm;
  /** A panel offers it, so people can pick it. */
  onPanel: boolean;
  problems: string[];
}

/** Null: nothing was filled in yet, so it can start on the clock of whoever fills it in. */
export type SavedHours = Omit<TicketHoursForm, "timeZone"> & { timeZone: string | null };

/** What a server has once it is set up, a form each. */
export interface SettingsForms {
  settings: TicketSettingsForm;
  closing: TicketClosingForm;
  hours: SavedHours;
}

export interface TicketsPageData {
  enabled: boolean;
  /** Null until the first set-up is done: then there is nothing else to show. */
  forms: SettingsForms | null;
  /** What a set-up that broke off already saved. */
  started: { staffRoleId: string | null; discordCategoryId: string | null };
  panels: PanelRow[];
  subjects: SubjectRow[];
  openTickets: number;
  /** About tickets as a whole. */
  problems: string[];
  /** The bot misses a permission where the ticket channels go. */
  missesPermission: boolean;
}

const quietHours = (hours: number | null) => (hours === null ? null : nearest(QUIET_CHOICES, hours));

function closingForm(saved: DiscordTicketSettings): TicketClosingForm {
  const { workingHoursNotice: _, ...texts } = parseTicketMessages(saved.messages);
  return {
    closeMode: CLOSE_MODES.find(({ value }) => value === saved.close_mode)?.value ?? "staff_only",
    questionHours: nearest(QUIET_CHOICES, saved.close_request_hours),
    remindAfterHours: quietHours(saved.stale_after_hours),
    closeAfterHours: quietHours(saved.auto_close_after_hours),
    closeWhenMemberLeaves: saved.close_on_member_leave,
    sendCopy: saved.dm_on_close,
    texts,
  };
}

function hoursForm(saved: DiscordTicketSettings): SavedHours {
  const hours = parseWorkingHours(saved.working_hours);
  const enabled = hasWorkingHours(hours);
  return {
    enabled,
    timeZone: enabled ? hours.timezone : null,
    days: fromStoredHours(hours),
    notice: parseTicketMessages(saved.messages).workingHoursNotice,
  };
}

function settingsForms(saved: DiscordTicketSettings | null): SettingsForms | null {
  if (!saved?.staff_role_id || !saved.category_id) return null;
  return {
    settings: {
      staffRoleId: saved.staff_role_id,
      discordCategoryId: saved.category_id,
      maxOpenPerMember: saved.max_open_per_user,
      blockedRoleIds: saved.blocked_role_ids,
      hideTaken: saved.claim_hides_from_other_staff,
    },
    closing: closingForm(saved),
    hours: hoursForm(saved),
  };
}

const optionsOf = (subject: TicketCategory): Omit<TicketSubjectForm, "questions"> => ({
  name: subject.name,
  description: subject.description,
  emoji: subject.emoji ?? "",
  enabled: subject.enabled,
  askRating: subject.feedback_enabled,
  requiredRoleIds: subject.required_role_ids,
  waitSeconds: nearest(WAIT_CHOICES, subject.cooldown_seconds),
  maxOpenPerMember: subject.member_limit,
  maxOpenTogether: subject.total_limit,
  staffRoleIds: subject.staff_role_ids,
  pingRoleIds: subject.ping_role_ids,
  canTake: subject.claiming_enabled,
  opening: openingText(subject.opening_message),
  discordCategoryId: subject.discord_category_id,
  channelName: subject.channel_name_template,
  slowModeSeconds: nearest(SLOW_MODE_CHOICES, subject.slowmode_seconds),
});

const toFormText = ({ buttonEmoji, ...text }: PanelText) => ({ ...text, buttonEmoji: buttonEmoji ?? "" });

export async function loadTicketsPage(guildId: string): Promise<TicketsPageData> {
  const [settings, panels, categories, forms, allProblems, openTickets] = await Promise.all([
    getTicketSettings(supabaseAdmin, guildId),
    listTicketPanels(supabaseAdmin, guildId),
    listTicketCategories(supabaseAdmin, guildId),
    listTicketFormFields(supabaseAdmin, guildId),
    listProblems(supabaseAdmin, guildId),
    countOpenTickets(supabaseAdmin, guildId),
  ]);
  const subjects = categories.filter(({ archived_at }) => !archived_at);
  const problems = allProblems.filter(({ feature }) => feature === "tickets");
  const about = (id: string) => problemTexts(problems.filter(({ subject_id }) => subject_id === id), "tickets");

  return {
    enabled: settings?.enabled ?? false,
    forms: settingsForms(settings),
    started: { staffRoleId: settings?.staff_role_id ?? null, discordCategoryId: settings?.category_id ?? null },
    panels: panels.map(({ id, name, panel, category_ids: offered, channel_id: channelId }) => ({
      id,
      saved: {
        name,
        ...toFormText(panelText(readDesign(panel))),
        // One that was deleted since isn't offered any more.
        subjectIds: subjects.filter((subject) => offered.includes(subject.id)).map((subject) => subject.id),
        channelId,
      },
      posted: channelId !== null,
      problems: about(id),
    })),
    subjects: subjects.map((subject) => ({
      id: subject.id,
      saved: { ...optionsOf(subject), questions: toQuestions(forms.get(subject.id) ?? []) },
      onPanel: panels.some(({ category_ids: offered }) => offered.includes(subject.id)),
      problems: about(subject.id),
    })),
    openTickets,
    problems: about(""),
    missesPermission: problems.some(({ code }) => code === "missing_permission"),
  };
}
