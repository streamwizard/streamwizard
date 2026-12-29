"use client";

import { cn } from "@repo/ui";
import type { TemplateDiscord, WorkflowTemplate } from "@repo/workflows/templates/template";
import type { ReactNode } from "react";
import { useState } from "react";
import { createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { CreateButton } from "@/components/shared/workflows/create-button";
import { TemplateChannelDialog } from "@/components/shared/workflows/template-channel-dialog";
import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import { browserTimeZone } from "@/lib/workflows/time-zone";

export type TemplateGroup = {
  templates: readonly WorkflowTemplate[];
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

/** What was picked, and the server of the page it was picked on. */
export const templateDiscord = (picked: TemplateDiscord, serverId?: string): TemplateDiscord => (serverId ? { ...picked, serverId } : picked);

/** Ready-made workflows. A click makes one and opens it in the builder; one that posts in Discord asks for a channel first. */
export function TemplateLists({ groups, look, serverId }: TemplateListsProps) {
  const { creating, create } = useCreateWorkflow();
  const [asking, setAsking] = useState<WorkflowTemplate | null>(null);
  const make = ({ slug }: WorkflowTemplate, discord: TemplateDiscord) =>
    create(slug, () => createWorkflowFromTemplate(slug, browserTimeZone(), templateDiscord(discord, serverId)));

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
                  onClick={() => (template.needsDiscordChannel ? setAsking(template) : make(template, {}))}
                />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <TemplateChannelDialog
        template={asking}
        serverId={serverId}
        busy={creating !== null}
        onClose={() => setAsking(null)}
        onMake={(discord) => asking && make(asking, discord)}
      />
    </div>
  );
}
