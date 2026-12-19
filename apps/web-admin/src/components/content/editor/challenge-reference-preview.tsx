"use client";

import { Fragment } from "react";
import { ChevronRight } from "lucide-react";
import type { ChallengeCommand, ChallengeSetting } from "@repo/cms";
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";
import { settingGroups } from "@/lib/cms/challenge";

// What the README import put on the draft, read-only: the commands as the
// public page lists them, the settings grouped like `/challenge set` groups them.

/** README text with its `inline code` drawn as code. */
function InlineCode({ text }: { text: string }) {
  return text.split("`").map((part, index) =>
    index % 2 === 1 ? (
      <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
        {part}
      </code>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function ChallengeReferencePreview({
  commands,
  settings,
}: {
  commands: ChallengeCommand[];
  settings: ChallengeSetting[];
}) {
  return (
    <div className="space-y-4">
      {commands.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Commands <span className="tabular-nums">({commands.length})</span>
          </h4>
          <ul className="divide-y rounded-md border text-sm">
            {commands.map((item) => (
              <li key={item.command} className="space-y-0.5 px-3 py-2">
                <code className="font-mono text-xs font-medium">{item.command}</code>
                {item.description && (
                  <p className="text-muted-foreground">
                    <InlineCode text={item.description} />
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {settings.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Settings <span className="tabular-nums">({settings.length})</span>
          </h4>
          <div className="divide-y rounded-md border">
            {settingGroups(settings).map((group) => (
              <Collapsible key={group.category}>
                <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/50">
                  <ChevronRight
                    className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
                    aria-hidden
                  />
                  <span className="font-mono text-xs font-medium">{group.category}</span>
                  <Badge variant="secondary" className="ml-auto tabular-nums">
                    {group.settings.length}
                  </Badge>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <dl className="space-y-3 border-t bg-muted/20 px-3 py-3 text-sm">
                    {group.settings.map((setting) => (
                      <div key={setting.name} className="space-y-0.5">
                        <dt className="flex flex-wrap items-baseline gap-x-2">
                          <code className="font-mono text-xs font-medium">{setting.name}</code>
                          {setting.default && (
                            <span className="text-xs text-muted-foreground">
                              Default <InlineCode text={setting.default} />
                            </span>
                          )}
                        </dt>
                        {setting.description && (
                          <dd className="text-muted-foreground">
                            <InlineCode text={setting.description} />
                          </dd>
                        )}
                        {setting.config_key && (
                          <dd className="font-mono text-xs text-muted-foreground">config.yml: {setting.config_key}</dd>
                        )}
                      </div>
                    ))}
                  </dl>
                </CollapsibleContent>
              </Collapsible>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
