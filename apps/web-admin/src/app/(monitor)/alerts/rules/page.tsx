import { supabaseAdmin } from "@repo/supabase/next/admin";
import { getAlertRuleConfigs } from "@repo/supabase/queries/alerts/rule-config";
import { getRuleCatalog } from "@repo/alerting/rules";
import { PageHeader } from "@/components/shared/page/page-header";
import { RulesEditor, type RuleView } from "@/components/alerts/rules-editor";

export const dynamic = "force-dynamic";

type EnvName = "prod" | "staging" | "dev";

export default async function AlertRulesPage() {
  // No catch: an editor filled with the code defaults would save them over the real overrides.
  const configs = await getAlertRuleConfigs(supabaseAdmin);
  const configById = new Map(configs.map((c) => [c.rule_id, c]));

  const rules: RuleView[] = getRuleCatalog().map((entry) => {
    const cfg = configById.get(entry.id);
    return {
      id: entry.id,
      title: entry.title,
      group: entry.group,
      defaultForTicks: entry.defaultForTicks,
      defaultEnvs: entry.defaultEnvs,
      defaultEnabled: entry.defaultEnabled,
      warn: entry.warn,
      crit: entry.crit,
      config: cfg
        ? {
            enabled: cfg.enabled,
            warn: cfg.warn,
            crit: cfg.crit,
            forTicks: cfg.for_ticks,
            envs: cfg.envs as EnvName[] | null,
          }
        : null,
    };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Alert rules"
        description="Overrides of the code defaults. Empty fields fall back to the default shown. The engine applies changes on its next tick, within 60 seconds."
      />
      <RulesEditor rules={rules} />
    </div>
  );
}
