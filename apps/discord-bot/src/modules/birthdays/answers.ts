import { escapeMarkdown, MessageFlags, type ChatInputCommandInteraction } from "discord.js";
import { breakMentions } from "@repo/discord-api/mentions";
import { supabase } from "@repo/supabase";
import { deleteBirthday, getBirthday, listNextBirthdays } from "@repo/supabase/queries/discord/servers/birthdays";
import { expireReply } from "@/lib/ephemeral";
import { getServerAccess } from "@/modules/servers/access";
import { findPresent } from "./celebrants";
import { dateInWords, dayInZone, readDate } from "./dates";
import { hasBirthdayList } from "./form";

// What /birthday answers. Only the member sees it, and nothing in it pings.

type Asked = ChatInputCommandInteraction<"cached">;

const NEXT = 5;

async function answer(interaction: Asked, find: () => Promise<string>): Promise<void> {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  await interaction.editReply({ content: await find(), allowedMentions: { parse: [] } });
  expireReply(interaction);
}

export const removeBirthday = (interaction: Asked): Promise<void> =>
  answer(interaction, async () =>
    (await deleteBirthday(supabase, interaction.guildId, interaction.user.id))
      ? "Done. We don't have your birthday in this server any more."
      : "There is nothing to remove: we don't have your birthday in this server.",
  );

export const showBirthday = (interaction: Asked): Promise<void> =>
  answer(interaction, async () => {
    const [birthday, hasList] = await Promise.all([getBirthday(supabase, interaction.guildId, interaction.user.id), hasBirthdayList(interaction.guildId)]);
    if (!birthday) return "We don't have your birthday in this server. Add it with `/birthday set`.";
    const date = `Your birthday here is ${dateInWords(birthday)}.`;
    return hasList && !birthday.listed ? `${date} You aren't in the list of \`/birthday next\`. Save it again with \`/birthday set\` to be in it.` : date;
  });

export const nextBirthdays = (interaction: Asked): Promise<void> =>
  answer(interaction, async () => {
    const { guild, guildId } = interaction;
    const access = await getServerAccess(guildId);
    if (access.kind !== "active" || !access.server.settings.birthday_list) return "This server doesn't show the next birthdays.";

    const today = readDate(dayInZone(access.server.settings.birthday_time_zone)(new Date()));
    // A few more, for who left just now.
    const birthdays = await listNextBirthdays(supabase, guildId, today, NEXT * 2);
    const present = new Map(
      (
        await findPresent(
          guild,
          birthdays.map((birthday) => birthday.discord_user_id),
        )
      ).here.map((member) => [member.id, member.displayName]),
    );
    const lines = birthdays.flatMap((birthday) => {
      const name = present.get(birthday.discord_user_id);
      if (name === undefined) return [];
      const isToday = birthday.month === today.month && birthday.day === today.day;
      return `• **${isToday ? "Today" : dateInWords(birthday)}**: ${breakMentions(escapeMarkdown(name))}`;
    });
    if (lines.length === 0) return "Nobody is on the list yet. Add yours with `/birthday set`.";
    return ["The next birthdays:", ...lines.slice(0, NEXT)].join("\n");
  });
