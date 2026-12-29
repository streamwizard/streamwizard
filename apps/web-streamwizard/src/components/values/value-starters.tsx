"use client";

import { createWorkflowFromTemplate } from "@/actions/workflows/manage";
import { CreateButton } from "@/components/shared/workflows/create-button";
import { useCreateWorkflow } from "@/hooks/workflows/use-create-workflow";
import type { Starter } from "@/lib/values/starters";
import { browserTimeZone } from "@/lib/workflows/time-zone";

/** A value together with the workflow that fills it: a click makes both and opens the workflow. */
export function ValueStarters({ starters, look }: { starters: Starter[]; look: "card" | "row" }) {
  const { creating, create } = useCreateWorkflow();
  return (
    <ul className={look === "card" ? "grid gap-4 sm:grid-cols-2" : "-mx-3 grid"}>
      {starters.map(({ slug, name, description, icon }) => (
        <li key={slug}>
          <CreateButton
            icon={icon}
            title={name}
            text={description}
            look={look}
            busy={creating === slug}
            disabled={creating !== null}
            onClick={() => create(slug, () => createWorkflowFromTemplate(slug, browserTimeZone()))}
          />
        </li>
      ))}
    </ul>
  );
}
