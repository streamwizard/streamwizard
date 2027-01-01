import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
} from "discord.js";
import { birthdayButtonCustomId } from "@repo/discord-message";
import { supabase } from "@repo/supabase";
import { getBirthday, saveBirthday, type DiscordBirthday } from "@repo/supabase/queries/discord/servers/birthdays";
import { expireReply } from "@/lib/ephemeral";
import { getServerAccess } from "@/modules/servers/access";
import { dateInWords, daysIn, MONTHS, readDay } from "./dates";

// The small form somebody fills in their own birthday with. The command and
// the button open the same one, so everybody reads who can see it before they
// save anything.

const FORM = "birthday:form";
/** The form that said there is a list. Only who saw that one is in it. */
const FORM_WITH_LIST = "birthday:form:list";
export const isBirthdayForm = (customId: string): boolean => customId === FORM || customId === FORM_WITH_LIST;

const MONTH = "month";
const DAY = "day";

const NOTICE =
  "Everybody in this server can see it on your birthday. We don't ask for the year. Remove it with `/birthday remove`.";
const LIST_NOTICE = "In this server everybody can also see whose birthday comes next, with `/birthday next`.";

export function birthdayForm(known: DiscordBirthday | null, hasList: boolean): ModalBuilder {
  const month = new StringSelectMenuBuilder()
    .setCustomId(MONTH)
    .setPlaceholder("Pick the month")
    .addOptions(MONTHS.map((label, index) => ({ label, value: String(index + 1), default: known?.month === index + 1 })));
  const day = new TextInputBuilder().setCustomId(DAY).setStyle(TextInputStyle.Short).setPlaceholder("For example 14").setMaxLength(5);
  if (known) day.setValue(String(known.day));
  return new ModalBuilder()
    .setCustomId(hasList ? FORM_WITH_LIST : FORM)
    .setTitle("Your birthday")
    .addLabelComponents(new LabelBuilder().setLabel("Month").setStringSelectMenuComponent(month), new LabelBuilder().setLabel("Day").setTextInputComponent(day))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(hasList ? `${NOTICE}\n\n${LIST_NOTICE}` : NOTICE));
}

/** Whether this server lets everybody ask for the next birthdays. */
export async function hasBirthdayList(guildId: string): Promise<boolean> {
  const access = await getServerAccess(guildId);
  return access.kind === "active" && access.server.settings.birthday_list;
}

export async function openBirthdayForm(interaction: ChatInputCommandInteraction<"cached"> | ButtonInteraction): Promise<void> {
  if (!interaction.guildId) return;
  const [known, hasList] = await Promise.all([getBirthday(supabase, interaction.guildId, interaction.user.id), hasBirthdayList(interaction.guildId)]);
  await interaction.showModal(birthdayForm(known, hasList));
}

const TRY_AGAIN = new ActionRowBuilder<ButtonBuilder>().addComponents(
  new ButtonBuilder().setCustomId(birthdayButtonCustomId("again")).setLabel("Try again").setStyle(ButtonStyle.Primary),
);

/** Always about whoever sends it: nobody fills in somebody else's. */
export async function saveBirthdayForm(interaction: ModalSubmitInteraction): Promise<void> {
  if (!interaction.guildId) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const month = Number(interaction.fields.getStringSelectValues(MONTH)[0]);
  const name = MONTHS[month - 1];
  const day = name ? readDay(interaction.fields.getTextInputValue(DAY), month) : null;
  if (day === null) {
    const content = name ? `That isn't a day in ${name}. Type a number from 1 to ${daysIn(month)}.` : "Pick the month too.";
    await interaction.editReply({ content, components: [TRY_AGAIN] });
  } else {
    await saveBirthday(supabase, interaction.guildId, interaction.user.id, { month, day, listed: interaction.customId === FORM_WITH_LIST });
    await interaction.editReply(`Saved: ${dateInWords({ month, day })}. Changed your mind? Use \`/birthday remove\`.`);
  }
  expireReply(interaction);
}
