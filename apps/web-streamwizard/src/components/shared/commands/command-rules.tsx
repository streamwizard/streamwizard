"use client";

import { builtinOf } from "@repo/commands/builtins";
import type { CommandsPageData } from "@/server/commands/load";
import { CommandOptions } from "./command-options";
import type { CommandForm } from "./use-command-form";
import { WhoSection } from "./who-section";

type CommandRulesProps = Pick<CommandsPageData, "bot" | "discord" | "granted"> & { form: CommandForm };

/** Who can use a command, and the options most of them do fine without. */
export function CommandRules({ form, bot, discord, granted }: CommandRulesProps) {
  const { id, draft, errors, values, option, setOption, update, change, addMade } = form;
  const twitchOnly = builtinOf(draft.builtin)?.twitchOnly === true;
  const hasDiscord = bot === "ready" && !twitchOnly;
  return (
    <>
      <WhoSection draft={draft} granted={granted} bot={bot} discord={discord} hasDiscord={hasDiscord} twitchOnly={twitchOnly} error={errors.platforms} onUpdate={update} />
      <CommandOptions
        id={id}
        draft={draft}
        errors={errors}
        values={values}
        hasDiscord={hasDiscord}
        opened={option}
        onOpen={setOption}
        onChange={change}
        onUpdate={update}
        onNewValue={addMade}
      />
    </>
  );
}
