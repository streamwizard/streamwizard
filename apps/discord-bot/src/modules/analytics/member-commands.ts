import { type ChatInputCommandInteraction, EmbedBuilder, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { supabase } from "@repo/supabase";
import type { LeaderboardMetric } from "@repo/supabase/queries/discord/activity";
import { getMemberRank, listTopMembers, type MemberNumbers } from "@repo/supabase/queries/discord/servers/member-numbers";
import { formatDuration, formatMetricValue, formatNumber, MEDALS, METRIC_CHOICES, METRIC_LABEL } from "@/lib/activity/activity-format";
import { expireReply } from "@/lib/ephemeral";
import type { StreamerServerAccess } from "@/modules/servers/access";

// /rank and /leaderboard in a streamer's server. Somebody sees their own numbers
// there and nobody else's; the list is for everybody when the streamer wants that.

const PERIODS = [
  { name: "Last 7 days", value: "7d", days: 7 },
  { name: "Last 30 days", value: "30d", days: 30 },
  { name: "Last 90 days", value: "90d", days: 90 },
] as const;
const DAY_MS = 86_400_000;
const COLOR = 0x5865f2;
const PLACES = 10;

const command = (name: string, description: string) => new SlashCommandBuilder().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
const PERIOD_CHOICES = PERIODS.map(({ name, value }) => ({ name, value }));
const TIMEFRAME = { name: "timeframe", description: "How far back (30 days when you leave it out)" };

export const ownRankCommand = command("rank", "See how active you are here. Only you see the answer.").addStringOption((option) =>
  option.setName(TIMEFRAME.name).setDescription(TIMEFRAME.description).addChoices(...PERIOD_CHOICES),
);

export const serverLeaderboardCommand = command("leaderboard", "See the most active members")
  .addStringOption((option) => option.setName("metric").setDescription("What to rank by (messages when you leave it out)").addChoices(...METRIC_CHOICES))
  .addStringOption((option) => option.setName(TIMEFRAME.name).setDescription(TIMEFRAME.description).addChoices(...PERIOD_CHOICES));

/** The days somebody asks about, today included, on the clock of the server. */
function askedDays(interaction: ChatInputCommandInteraction, { server }: StreamerServerAccess) {
  const picked = interaction.options.getString(TIMEFRAME.name);
  const { name, days } = PERIODS.find(({ value }) => value === picked) ?? PERIODS[1];
  // The Canadian way to write a date is the one the database takes.
  const to = new Intl.DateTimeFormat("en-CA", { timeZone: server.settings.analytics_time_zone }).format(new Date());
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return { from, to, label: name.toLowerCase() };
}

const place = (rank: number, value: number): string => (value > 0 ? ` (#${formatNumber(rank)} here)` : "");

export async function showOwnRank(interaction: ChatInputCommandInteraction<"cached">, access: StreamerServerAccess): Promise<void> {
  const { label, ...range } = askedDays(interaction, access);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const mine = await getMemberRank(supabase, interaction.guildId, interaction.user.id, range);
  if (!mine) {
    await interaction.editReply(`Nothing was counted for you in the ${label}. If you ran \`/privacy delete\`, nothing is counted until you run \`/privacy resume\`.`);
  } else {
    const embed = new EmbedBuilder()
      .setTitle("How active you are here")
      .setDescription(`In the ${label}. Run \`/privacy info\` to see what is saved, and how to delete it.`)
      .setColor(COLOR)
      .addFields(
        { name: "💬 Messages", value: formatNumber(mine.messages) + place(mine.messages_rank, mine.messages), inline: true },
        { name: "🎙️ Voice", value: formatDuration(mine.voice_seconds) + place(mine.voice_rank, mine.voice_seconds), inline: true },
        { name: "👍 Reactions given", value: formatNumber(mine.reactions), inline: true },
        { name: "📅 Active days", value: formatNumber(mine.active_days), inline: true },
      );
    await interaction.editReply({ embeds: [embed] });
  }
  expireReply(interaction);
}

const VALUE_OF: Record<LeaderboardMetric, (member: MemberNumbers) => number> = {
  messages: ({ messages }) => messages,
  voice: ({ voice_seconds }) => voice_seconds,
  reactions: ({ reactions }) => reactions,
};

export async function showServerLeaderboard(interaction: ChatInputCommandInteraction<"cached">, access: StreamerServerAccess): Promise<void> {
  const metric = METRIC_CHOICES.find(({ value }) => value === interaction.options.getString("metric"))?.value ?? "messages";
  const valueOf = VALUE_OF[metric];
  const { label, ...range } = askedDays(interaction, access);
  await interaction.deferReply();
  const members = await listTopMembers(supabase, interaction.guildId, range, PLACES);
  const top = members.filter((member) => valueOf(member) > 0).sort((a, b) => valueOf(b) - valueOf(a)).slice(0, PLACES);
  if (top.length === 0) {
    await interaction.editReply(`No ${METRIC_LABEL[metric]} counted in the ${label} yet.`);
    return;
  }
  const lines = top.map((member, index) => `${MEDALS[index] ?? `**${index + 1}.**`} <@${member.user_id}>: ${formatMetricValue(metric, valueOf(member))}`);
  const embed = new EmbedBuilder()
    .setTitle(`Most active members: ${METRIC_LABEL[metric]}`)
    .setDescription(`${label}\n\n${lines.join("\n")}`)
    .setColor(COLOR)
    .setFooter({ text: "Don't want to be on this list? Run /privacy delete" });
  await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
}
