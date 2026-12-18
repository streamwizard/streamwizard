import Link from "next/link";
import { reportError } from "@repo/sentry";
import { liveDiagnosticsPath, type LiveDiagnosticsFile, type LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { BundleTabs } from "@/components/live-diagnostics/bundle-tabs";
import { LocalTime, TimeZoneNote } from "@/components/live-diagnostics/local-time";
import { CopyButton } from "@/components/live-diagnostics/short-id";
import { requireAdminContext } from "@/lib/auth/admin-context";
import { env } from "@/lib/env";
import { dataDomain } from "@/lib/live-diagnostics/chart-gaps";
import { countAppCrashes, parsePhoneEventLog } from "@/lib/live-diagnostics/phone-events";
import { loadServerSide } from "@/lib/live-diagnostics/server-side";
import { buildSummary, feedPeriods, switchMarks } from "@/lib/live-diagnostics/summary";
import { buildTimeline } from "@/lib/live-diagnostics/timeline";
import { readBundleText } from "@/lib/live-diagnostics/view-text";

// One Live diagnostics bundle (SWIRL-506): the header straight away, the rest
// (server side and the phone's event log and exit reasons) loaded once.

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2 lg:col-span-3" : undefined}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

export function BundleHeader({ row }: { row: LiveDiagnosticsListRow }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1">
        <h1 className="font-mono text-xl font-semibold">{row.ref}</h1>
        <CopyButton value={row.ref} label="reference" />
      </div>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="User">
          <Link href={`/users/${row.user_id}`} className="underline underline-offset-4 hover:text-foreground/80">
            {row.user?.name || "Unknown user"}
          </Link>
          {row.user?.email && <span className="block text-xs text-muted-foreground">{row.user.email}</span>}
        </Field>
        <Field label="Sent">
          <LocalTime iso={row.created_at} format="long" />
        </Field>
        <Field label="App and phone">
          {row.app_version}, {row.device}, Android {row.android}
        </Field>
        <Field label="Location">{row.includes_location ? "Included" : "Not included"}</Field>
        <Field label="Expires">
          <LocalTime iso={row.expires_at} format="long" />
        </Field>
        <Field label="Note" wide>
          {row.note ? <span className="whitespace-pre-wrap">{row.note}</span> : <span className="text-muted-foreground">None</span>}
        </Field>
      </dl>
      <TimeZoneNote />
    </div>
  );
}

export async function BundleDetails({ row }: { row: LiveDiagnosticsListRow }) {
  const ctx = await requireAdminContext();
  const file = (kind: string) => row.files.find((f) => f.kind === kind) ?? null;
  const eventLog = file("event-log");
  const exits = file("exit-reasons");
  const unread: string[] = [];
  const read = async (f: LiveDiagnosticsFile | null, what: string) => {
    if (!f) return null;
    try {
      const text = await readBundleText(ctx.adminClient, liveDiagnosticsPath(row.user_id, row.ref, f.name));
      if (text === null) unread.push(what);
      return text;
    } catch (error) {
      reportError(error, "live-diagnostics.bundle: phone file");
      unread.push(what);
      return null;
    }
  };

  const [server, eventLogText, exitText] = await Promise.all([
    loadServerSide(ctx, { user_id: row.user_id, created_at: row.created_at, files: row.files }, env.LOKI_URL).catch((error) => {
      reportError(error, "live-diagnostics.bundle: server side");
      return null;
    }),
    read(eventLog, "event log"),
    read(exits, "exit reasons"),
  ]);

  const phone = eventLogText && eventLog ? parsePhoneEventLog(eventLogText, eventLog.to_ms) : [];
  const events = server?.events ?? null;
  const feed = server ? feedPeriods(server.events, server.range.toMs) : [];
  const switches = server ? switchMarks(server.events) : [];
  const domain = server && dataDomain([server.ingest, server.obsOutput], { feed, switches }, [server.range.fromMs, server.range.toMs]);

  return (
    <BundleTabs
      diagnosticsRef={row.ref}
      files={row.files}
      // The tabs get the events as the timeline; no need to send them twice.
      server={server && { ...server, events: [] }}
      summary={buildSummary({ events, feed, phone, appCrashes: countAppCrashes(exitText, !!file("crash")) })}
      timeline={buildTimeline(events ?? [], phone)}
      marks={domain && { domain, feed, switches }}
      userId={row.user_id}
      unreadPhoneFiles={unread}
    />
  );
}
