import type { Metadata } from "next";
import Link from "next/link";
import { selectViewerStateDefinitions } from "@repo/supabase/queries/users/viewer-states";
import { type ChannelValueItem, ChannelValues } from "@/components/values/channel-values";
import { ViewerValues } from "@/components/values/viewer-values";
import { getPageAuthContext } from "@/lib/auth";
import { valueKind, viewerKind } from "@/lib/values/kind";
import { channelValues } from "@/lib/values/services";

export const metadata: Metadata = { title: "Saved values" };

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export default async function ValuesPage() {
  const ctx = await getPageAuthContext();

  const service = channelValues(ctx.supabase);
  const [states, definitions, viewerKeys] = await Promise.all([
    service.getAll(ctx.user.id),
    service.getDefinitions(ctx.user.id),
    selectViewerStateDefinitions(ctx.supabase, ctx.user.id),
  ]);
  const settings = new Map(definitions.map((d) => [d.key, d]));
  // sys.* values belong to StreamWizard (stream id, live or not): widgets read them, nobody edits them.
  const channel: ChannelValueItem[] = Object.entries(states)
    .filter(([key]) => !key.startsWith("sys."))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({
      key,
      value: asText(value),
      kind: valueKind(value),
      allowNegative: settings.get(key)?.allowNegative ?? true,
      resetPolicy: settings.get(key)?.resetPolicy ?? "never",
    }));

  return (
    <div className="w-full max-w-3xl space-y-8">
      <div className="space-y-1">
        <p className="text-sm">
          <Link href="/dashboard/workflows" className="text-muted-foreground hover:underline">
            Workflows
          </Link>
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Saved values</h1>
        <p className="text-muted-foreground text-sm">
          Things StreamWizard remembers for you, even after your stream ends. Your workflows change them, your widgets show them.
        </p>
      </div>

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 className="font-medium">For your channel</h2>
          <p className="text-muted-foreground text-sm">
            One for your whole channel, like a death counter or a goal.
          </p>
        </div>
        <ChannelValues items={channel} />
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h2 className="font-medium">For each viewer</h2>
          <p className="text-muted-foreground text-sm">
            Every viewer has their own, like points. Click a name to see who has what.
          </p>
        </div>
        <ViewerValues
          items={viewerKeys.map((k) => ({
            key: k.key,
            label: k.label,
            kind: viewerKind(k.value_type),
            allowNegative: k.allow_negative,
            resetPolicy: k.reset_policy,
          }))}
        />
      </section>
    </div>
  );
}
