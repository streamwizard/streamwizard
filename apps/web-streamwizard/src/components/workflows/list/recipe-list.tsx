import { DISCORD_TEMPLATES } from "@repo/workflows/templates/discord-templates";
import { templateCards } from "@repo/workflows/templates/template";
import { STREAM_TEMPLATES } from "@repo/workflows/templates/templates";
import Link from "next/link";
import { TemplateLists } from "@/components/shared/workflows/template-lists";
import { DISCORD_HOME } from "@/lib/discord/pages";
import type { CommandsPageData } from "@/server/commands/load";

/** "add": it may use the Discord bot but has no server with it. "none": no invite for the bot yet. */
type BotState = CommandsPageData["bot"];

function DiscordHead({ bot }: { bot: BotState }) {
  return (
    <div className="space-y-1">
      <h3 className="font-medium">Discord</h3>
      {bot !== "ready" && (
        <p className="text-muted-foreground text-sm" data-record="true">
          {bot === "none" ? (
            "These need the Discord bot, which is invite only for now."
          ) : (
            <>
              <Link href={DISCORD_HOME} className="text-foreground underline underline-offset-4">
                Add the bot first
              </Link>
              , then you can use these.
            </>
          )}
        </p>
      )}
    </div>
  );
}

/** The template gallery. Cards for a streamer who has no workflow yet, otherwise quiet rows next to their own. */
export function RecipeList({ look, bot }: { look: "card" | "row"; bot: BotState }) {
  return (
    <TemplateLists
      look={look}
      groups={[{ templates: templateCards(STREAM_TEMPLATES) }, { templates: templateCards(DISCORD_TEMPLATES), head: <DiscordHead bot={bot} />, off: bot !== "ready" }]}
    />
  );
}
