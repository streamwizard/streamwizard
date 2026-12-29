"use client";

import { WORKFLOW_TEMPLATES } from "@repo/workflows/templates/templates";
import { createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { CreateButton } from "@/components/workflows/list/create-button";
import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/**
 * Ready-made workflows. A click makes one and opens it in the builder.
 * Cards for a streamer who has none yet: then picking one is what the page
 * is for. Otherwise quiet rows next to the streamer's own workflows.
 */
export function RecipeList({ look }: { look: "card" | "row" }) {
  const { creating, create } = useCreateWorkflow();

  return (
    <ul className={look === "card" ? "grid gap-4 sm:grid-cols-2 xl:grid-cols-3" : "-mx-3 grid sm:grid-cols-2 xl:grid-cols-1"}>
      {WORKFLOW_TEMPLATES.map((template) => (
        <li key={template.slug}>
          <CreateButton
            icon={template.icon}
            title={template.name}
            text={template.description}
            look={look}
            busy={creating === template.slug}
            disabled={creating !== null}
            onClick={() => create(template.slug, () => createWorkflowFromTemplate(template.slug, browserTimeZone()))}
          />
        </li>
      ))}
    </ul>
  );
}
