"use client";

import { cn } from "@repo/ui";
import type { TemplateCard } from "@repo/workflows/templates/template";
import type { ReactNode } from "react";
import { CreateButton } from "@/components/shared/workflows/create-button";
import { TemplateChannelDialog } from "@/components/shared/workflows/template-channel-dialog";
import { usePickTemplate } from "@/hooks/workflows/use-pick-template";

export type TemplateGroup = {
  templates: readonly TemplateCard[];
  /** Above the templates: a heading, or what they still need. */
  head?: ReactNode;
  /** They can be seen but not used yet. */
  off?: boolean;
};

type TemplateListsProps = {
  groups: readonly TemplateGroup[];
  /** Cards where picking one is what the page is for, else quiet rows. */
  look: "card" | "row";
  /** The Discord server it is for, when the page is about one. */
  serverId?: string;
};

/** Ready-made workflows. A click makes one and opens it in the builder; one that posts in Discord asks for a channel first. */
export function TemplateLists({ groups, look, serverId }: TemplateListsProps) {
  const { creating, pick, channelDialog } = usePickTemplate(serverId);

  return (
    <div className="space-y-6">
      {groups.map(({ templates, head, off = false }, i) => (
        <div key={i} className="space-y-3">
          {head}
          <ul className={cn("grid sm:grid-cols-2", look === "card" ? "gap-4 xl:grid-cols-3" : "-mx-3 xl:grid-cols-1")}>
            {templates.map((template) => (
              <li key={template.slug}>
                <CreateButton
                  icon={template.icon}
                  title={template.name}
                  text={template.description}
                  look={look}
                  busy={creating === template.slug}
                  disabled={off || creating !== null}
                  onClick={() => pick(template)}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <TemplateChannelDialog {...channelDialog} />
    </div>
  );
}
