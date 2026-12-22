import { useId } from "react";
import { Plus, X } from "lucide-react";
import { Card, CardContent, NativeSelectOption } from "@repo/ui";
import { DIFFICULTIES, LIMITS, wholeNumber, type Difficulty } from "@/lib/cms/draft";
import { FormField, fieldState } from "../../form-field";
import { useFields } from "../checks/field-checks";
import { TooLong } from "../counter";
import { EditButton, Input, NativeSelect } from "../lockable";
import type { DetailsProps } from "./editor-sidebar";

interface GuideTabProps extends DetailsProps {
  /** How long the text takes to read. */
  minutes: number;
}

/** What only a guide has: difficulty, time and what to do first. */
export function GuideTab({ draft, set, minutes }: GuideTabProps) {
  const uid = useId();
  const field = useFields();
  return (
    <Card>
      <CardContent className="space-y-5">
        <FormField {...field("difficulty")} htmlFor={`${uid}-difficulty`}>
          <NativeSelect
            id={`${uid}-difficulty`}
            value={draft.difficulty ?? ""}
            onChange={(event) => set("difficulty", (event.target.value || null) as Difficulty | null)}
            className="w-full"
          >
            <NativeSelectOption value="">Not set</NativeSelectOption>
            {Object.entries(DIFFICULTIES).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          {...field("estimatedMinutes")}
          htmlFor={`${uid}-minutes`}
          hint={`Reading alone takes about ${minutes} min.`}
        >
          <Input
            id={`${uid}-minutes`}
            type="number"
            min={1}
            value={draft.estimatedMinutes ?? ""}
            className="w-28"
            onChange={(event) => set("estimatedMinutes", wholeNumber(event.target.value, LIMITS.estimatedMinutes))}
          />
        </FormField>
        <FormField {...field("prerequisites")} id={`${uid}-prerequisites`}>
          <ul className="space-y-2">
            {draft.prerequisites.map((item, index) => (
              <li key={index} className="flex gap-2">
                <Input
                  value={item}
                  {...fieldState(`${uid}-prerequisite-${index}`, item.length > LIMITS.prerequisite)}
                  aria-label={`Prerequisite ${index + 1}`}
                  onChange={(event) =>
                    set(
                      "prerequisites",
                      draft.prerequisites.map((p, i) => (i === index ? event.target.value : p)),
                    )
                  }
                />
                <EditButton
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0 md:size-9"
                  aria-label={`Remove prerequisite ${index + 1}`}
                  onClick={() =>
                    set(
                      "prerequisites",
                      draft.prerequisites.filter((_, i) => i !== index),
                    )
                  }
                >
                  <X />
                </EditButton>
              </li>
            ))}
          </ul>
          {draft.prerequisites.map((item, index) => (
            <TooLong
              key={index}
              id={`${uid}-prerequisite-${index}`}
              value={item}
              max={LIMITS.prerequisite}
            />
          ))}
          <EditButton
            type="button"
            variant="outline"
            size="sm"
            className="h-11 md:h-8"
            disabled={draft.prerequisites.length >= LIMITS.prerequisites}
            onClick={() => set("prerequisites", [...draft.prerequisites, ""])}
          >
            <Plus aria-hidden />
            Add prerequisite
          </EditButton>
        </FormField>
      </CardContent>
    </Card>
  );
}
