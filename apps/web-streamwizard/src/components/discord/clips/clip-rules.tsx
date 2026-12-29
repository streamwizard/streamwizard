"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@repo/ui";
import type { PickerOption } from "@repo/ui/components/discord/options";
import type { PreviewChannel } from "@/lib/discord/clips/examples";
import type { ClipRuleOnPage } from "@/lib/discord/clips/rule-form";
import { ClipRuleForm } from "./clip-rule-form";

interface ClipRulesProps {
  guildId: string;
  rules: ClipRuleOnPage[];
  /** How many the plan allows. */
  allowed: number;
  enabled: boolean;
  folders: PickerOption[];
  channel: PreviewChannel;
}

function fullText(used: number, allowed: number): string {
  if (used > allowed) return `You have ${used} rules, and your plan has room for ${allowed}. You can still change these, but not add another one.`;
  if (allowed === 1) return "Your plan has room for one rule. Change this one, or delete it to start over.";
  return `Your plan has room for ${allowed} rules, and you use all of them.`;
}

/** Every rule as its own form. Without one, the form of the first is there right away. */
export function ClipRules({ guildId, rules, allowed, enabled, folders, channel }: ClipRulesProps) {
  const [adding, setAdding] = useState(false);
  const shared = { guildId, enabled, folders, channel };
  if (rules.length === 0) return <ClipRuleForm {...shared} rule={null} isOnly />;

  const full = rules.length >= allowed;
  return (
    <div className="space-y-4">
      <div className="divide-y *:py-5 *:first:pt-0 *:last:pb-0">
        {rules.map((rule) => (
          <ClipRuleForm key={rule.id} {...shared} rule={rule} isOnly={rules.length === 1} />
        ))}
        {adding && !full && <ClipRuleForm {...shared} rule={null} isOnly={false} onClose={() => setAdding(false)} />}
      </div>
      {full ? (
        <p className="text-muted-foreground text-sm" data-record="true">
          {fullText(rules.length, allowed)}
        </p>
      ) : (
        !adding && (
          <Button type="button" variant="outline" className="h-11 md:h-9" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="h-4 w-4" />
            Add a rule
          </Button>
        )
      )}
    </div>
  );
}
