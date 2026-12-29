"use client";

import { listVariables, pickableVariables, variablesForField } from "@repo/workflows/definition/variables";
import { type ComponentProps, useCallback, useMemo } from "react";
import { TextWithValues } from "@/components/shared/fields/text-with-values";
import { rankValues } from "@/components/shared/fields/value-mention";
import { groupedValueOptions } from "@/lib/workflows/value-groups";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";

type TemplateFieldProps = Omit<ComponentProps<typeof TextWithValues>, "labels" | "matchesFor"> & {
  /** It can use the step's own values too (`FieldDef.ownValues`). */
  ownValues?: boolean;
};

/** Text with values from the event or earlier steps. */
export function TemplateField({ ownValues, ...props }: TemplateFieldProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const { values } = useBuilderOptions();
  const variables = useMemo(() => listVariables(definition, values), [definition, values]);
  const labels = useMemo(() => new Map(variables.map((v) => [v.path, v.label])), [variables]);
  // The list offers what this step can use: the trigger's values and those of the steps before it.
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const offered = useMemo(
    () => (selectedId ? variablesForField(definition, selectedId, { ownValues }, values) : variables),
    [definition, selectedId, variables, ownValues, values],
  );
  // Grouped by the step they come from, so the arrows follow the list.
  const matchesFor = useCallback((query: string) => groupedValueOptions(rankValues(pickableVariables(offered), query), definition), [offered, definition]);
  return <TextWithValues {...props} labels={labels} matchesFor={matchesFor} />;
}
