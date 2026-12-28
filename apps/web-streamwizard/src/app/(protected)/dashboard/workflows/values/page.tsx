import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { selectViewerStateDefinitions } from "@repo/supabase/queries/users/viewer-states";
import { listWorkflowDefinitions } from "@repo/supabase/queries/workflows/manage";
import { type ChannelValueItem, ChannelValues } from "@/components/values/channel-values";
import { HowItWorks } from "@/components/values/how-it-works";
import { NewValueDialog } from "@/components/values/new-value-dialog";
import { RefreshOnReturn } from "@/components/values/refresh-on-return";
import { ValueStarters } from "@/components/values/value-starters";
import { type ViewerKeyItem, ViewerValues } from "@/components/values/viewer-values";
import { getPageAuthContext } from "@/lib/auth";
import { valueKind, viewerKind } from "@/lib/values/kind";
import { channelValues } from "@/lib/values/services";
import { VALUE_LIMITS } from "@/lib/values/new-value";
import { startersLeft } from "@/lib/values/starters";
import { valuesUsedIn } from "@/lib/values/used-in";

export const metadata: Metadata = { title: "Saved values" };

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export default async function ValuesPage() {
  const ctx = await getPageAuthContext();

  const service = channelValues(ctx.supabase);
  const [states, definitions, viewerKeys, workflows] = await Promise.all([
    service.getAll(ctx.user.id),
    service.getDefinitions(ctx.user.id),
    selectViewerStateDefinitions(ctx.supabase, ctx.user.id),
    listWorkflowDefinitions(ctx.supabase, ctx.user.id),
  ]);
  const usedIn = valuesUsedIn(workflows);
  const settings = new Map(definitions.map((d) => [d.key, d]));
  // sys.* values belong to StreamWizard (stream id, live or not): widgets read them, nobody edits them.
  const channel: ChannelValueItem[] = Object.entries(states)
    .filter(([key]) => !key.startsWith("sys."))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({
      key,
      value: asText(value),
      kind: valueKind(value),
      byWidget: value !== null && typeof value === "object",
      allowNegative: settings.get(key)?.allowNegative ?? true,
      resetPolicy: settings.get(key)?.resetPolicy ?? "never",
      usedIn: usedIn.channel.get(key) ?? [],
    }));
  const viewer: ViewerKeyItem[] = viewerKeys.map((k) => ({
    key: k.key,
    label: k.label,
    kind: viewerKind(k.value_type),
    allowNegative: k.allow_negative,
    resetPolicy: k.reset_policy,
    usedIn: usedIn.viewer.get(k.key) ?? [],
  }));
  const starters = startersLeft({ channel: new Set(channel.map((v) => v.key)), viewer: new Set(viewer.map((v) => v.key)) });
  const empty = channel.length === 0 && viewer.length === 0;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-8">
      <RefreshOnReturn />
      <div className="space-y-1">
        <Link href="/dashboard/workflows" className="text-muted-foreground inline-flex items-center gap-1.5 text-sm hover:underline">
          <ArrowLeft className="size-4" aria-hidden />
          Workflows
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">Saved values</h1>
            <p className="text-muted-foreground text-sm">Counters, points and notes that StreamWizard keeps for you, also after your stream.</p>
          </div>
          <NewValueDialog viewerFull={viewer.length >= VALUE_LIMITS.viewer} />
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-8 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-8">
          {empty && (
            <section className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">Start with a ready-made one</h2>
                <p className="text-muted-foreground text-sm">You get the value and the workflow that fills it. Nothing happens in chat until you switch it on.</p>
              </div>
              <ValueStarters starters={starters} look="card" />
            </section>
          )}
          {channel.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">For your channel</h2>
              <ChannelValues items={channel} />
            </section>
          )}
          {viewer.length > 0 && (
            <section className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">For each viewer</h2>
                <p className="text-muted-foreground text-sm">Every viewer has their own.</p>
              </div>
              <ViewerValues items={viewer} />
            </section>
          )}
        </div>
        <div className="space-y-8">
          <HowItWorks />
          {!empty && starters.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Add a ready-made one</h2>
              <ValueStarters starters={starters} look="row" />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
