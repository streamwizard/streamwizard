import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Button } from "@repo/ui/components/ui/button";
import { Card } from "@repo/ui/components/ui/card";
import { type DiscordModule, discordServerPath } from "@/lib/discord/pages";
import { cn } from "@/lib/utils";
import type { FeatureRow } from "@/server/discord/servers/overview";
import { ProblemList } from "./parts/problem-list";

export interface ModulePart {
  /** Its page, under the one of the server. */
  page: string;
  label: string;
  /** How it is now, in a word or two. */
  state: string;
  /** It does something in the server now. */
  works: boolean;
  problems: string[];
}

/** A feature as one line on the overview. */
export function partOf({ page, label, enabled, missing, problems, missingPermissions }: FeatureRow): ModulePart {
  return {
    page,
    label,
    state: enabled ? "On" : missing ? "Not set up" : "Off",
    works: enabled,
    problems: [
      ...(enabled && missing ? [missing] : []),
      // Which one, and the button to add it, stand once on top of the page.
      ...(enabled && missingPermissions.length > 0 ? ["The bot misses a permission for this."] : []),
      ...problems,
    ],
  };
}

interface ModuleCardProps {
  guildId: string;
  module: DiscordModule;
  /** Empty for messages, which are never on or off. */
  parts: ModulePart[];
}

/** One job of the server on the overview: how each part of it is now, and the way there. */
export function ModuleCard({ guildId, module: { segment, label, icon: Icon, description }, parts }: ModuleCardProps) {
  const href = discordServerPath(guildId, segment);
  const [only, ...more] = parts;
  const hasParts = more.length > 0;
  const single = hasParts ? undefined : only;

  return (
    <Card className="gap-4 p-4">
      <div className="flex items-start gap-3">
        <Icon aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-sm font-medium" data-record="true">
            {hasParts ? (
              label
            ) : (
              <Link href={href} className="hover:underline">
                {label}
              </Link>
            )}
          </h2>
          <p className="text-muted-foreground text-sm" data-record="true">
            {description}
          </p>
          {single && <ProblemList problems={single.problems} />}
        </div>
        {!hasParts && (
          <div className="flex shrink-0 items-center gap-3">
            {single && single.state !== "Not set up" && <State part={single} />}
            <Button asChild variant="outline" size="sm" className="h-11 md:h-8">
              <Link href={href} data-record="true">
                {single && !single.works ? "Set up" : "Open"}
                <span className="sr-only"> {label}</span>
              </Link>
            </Button>
          </div>
        )}
      </div>
      {hasParts && (
        <ul className="divide-y border-t">
          {parts.map((part) => (
            <li key={part.page} className="py-1 last:pb-0">
              <Link
                href={discordServerPath(guildId, part.page)}
                className="hover:bg-accent/50 focus-visible:ring-ring/50 -mx-2 flex min-h-11 items-center gap-3 rounded-md px-2 text-sm outline-none focus-visible:ring-[3px] md:min-h-9"
              >
                <span className="min-w-0 flex-1" data-record="true">
                  {part.label}
                </span>
                <State part={part} />
                <ChevronRight aria-hidden className="text-muted-foreground size-4 shrink-0" />
              </Link>
              {part.problems.length > 0 && (
                <div className="pb-2">
                  <ProblemList problems={part.problems} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function State({ part: { state, works } }: { part: ModulePart }) {
  return (
    <span className={cn("shrink-0 text-sm", works ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")} data-record="true">
      {state}
    </span>
  );
}
