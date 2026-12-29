import Link from "next/link";
import { type DiscordModule, discordServerPath } from "@/lib/discord/pages";
import { cn } from "@/lib/utils";
import { ModuleCard, type ModulePart } from "./module-card";
import { Notice } from "./notice";

export interface ServerModule {
  module: DiscordModule;
  parts: ModulePart[];
}

/** What the bot does in the server. The jobs with parts on one side and the single ones on the other, which makes both about as high. */
export function ServerModules({ guildId, modules }: { guildId: string; modules: ServerModule[] }) {
  const sides = [modules.filter(({ parts }) => parts.length > 1), modules.filter(({ parts }) => parts.length <= 1)];
  return (
    // By the width of this column, not of the screen: the sidebar takes its part of that.
    <section aria-labelledby="modules" className="@container space-y-4">
      <h2 id="modules" className="text-lg font-semibold" data-record="true">
        What the bot does
      </h2>
      <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
        {sides.map((side, index) => (
          <div key={index} className={cn("flex flex-col gap-4 *:grow", index === 1 && "*:justify-center")}>
            {side.map(({ module, parts }) => (
              <ModuleCard key={module.segment} guildId={guildId} module={module} parts={parts} />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

/** The parts with a problem, on top of the page: their cards are below the numbers. */
export function NeedsAttention({ guildId, modules }: { guildId: string; modules: ServerModule[] }) {
  const wrong = modules.flatMap(({ parts }) => parts).filter(({ problems }) => problems.length > 0);
  if (wrong.length === 0) return null;
  return (
    <Notice>
      <p>
        <span data-record="true">{wrong.length === 1 ? "This needs your attention: " : "These need your attention: "}</span>
        {wrong.map(({ page, label }, index) => (
          <span key={page}>
            {index > 0 && ", "}
            <Link href={discordServerPath(guildId, page)} className="font-medium underline underline-offset-4" data-record="true">
              {label}
            </Link>
          </span>
        ))}
      </p>
    </Notice>
  );
}
