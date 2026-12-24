import { Suspense } from "react";
import Link from "next/link";
import { reportError } from "@repo/sentry";
import type { LiveDiagnosticsFile, LiveDiagnosticsListRow } from "@repo/supabase/queries/live/diagnostics";
import { liveDiagnosticsPath } from "@repo/supabase/queries/live/diagnostics-files";
import { Spinner } from "@repo/ui/components/ui/spinner";
import { BundleCharts, BundleSummary, BundleTabs } from "@/components/live-diagnostics/bundle-tabs";
import { CopyButton } from "@/components/live-diagnostics/short-id";
import { Timeline } from "@/components/live-diagnostics/timeline";
import { LocalTime } from "@/components/shared/local-time";
import type { AdminContext } from "@/lib/auth/admin-context";
import { composeBundle, listedFiles, type BundleView } from "@/lib/live-diagnostics/bundle-view";
import { loadServerSide } from "@/lib/live-diagnostics/server-side";
import { readBundleText } from "@/lib/live-diagnostics/view-text";

// One Live diagnostics bundle: the header straight away, the rest (what our
// servers stored, the phone's event log and exit reasons) loaded once.

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2 lg:col-span-3" : undefined}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      {/* Not break-words: a grid column never gets narrower than its longest word with that. */}
      <dd className="text-sm wrap-anywhere">{children}</dd>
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
          <LocalTime iso={row.created_at} />
        </Field>
        <Field label="App and phone">
          {row.app_version}, {row.device}, Android {row.android}
        </Field>
        <Field label="Location">{row.includes_location ? "Included" : "Not included"}</Field>
        <Field label="Expires">
          <LocalTime iso={row.expires_at} />
        </Field>
        <Field label="Note" wide>
          {row.note ? <span className="whitespace-pre-wrap">{row.note}</span> : <span className="text-muted-foreground">None</span>}
        </Field>
      </dl>
    </div>
  );
}

/** Reads everything below the header once; the tabs' slots wait on the same promise. */
async function loadBundleView(ctx: AdminContext, row: LiveDiagnosticsListRow, files: LiveDiagnosticsFile[]): Promise<BundleView> {
  const file = (kind: string) => files.find((f) => f.kind === kind) ?? null;
  const unread: string[] = [];
  const read = async (f: LiveDiagnosticsFile | null, what: string) => {
    if (!f) return null;
    try {
      const text = await readBundleText(ctx.adminClient, liveDiagnosticsPath(row.user_id, row.ref, f.name));
      if (text === null) unread.push(what);
      return text;
    } catch (error) {
      reportError(error, "live-diagnostics.phone-file");
      unread.push(what);
      return null;
    }
  };

  const [server, eventLogText, exitText] = await Promise.all([
    loadServerSide(ctx, { ...row, files }).catch((error) => {
      reportError(error, "live-diagnostics.server-side");
      return null;
    }),
    read(file("event-log"), "event log"),
    read(file("exit-reasons"), "exit reasons"),
  ]);
  return composeBundle({ files, createdAt: row.created_at, server, eventLogText, exitText, unreadPhoneFiles: unread });
}

const Loading = () => (
  <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
    <Spinner /> Loading what the phone and the servers stored
  </div>
);

async function SummarySlot({ view }: { view: Promise<BundleView> }) {
  const v = await view;
  return <BundleSummary server={v.server} summary={v.summary} timeline={v.timeline} unreadPhoneFiles={v.unreadPhoneFiles} notSent={v.notSent} />;
}

async function TimelineSlot({ view }: { view: Promise<BundleView> }) {
  const v = await view;
  return <Timeline items={v.timeline} notes={v.timelineNotes} />;
}

async function ChartsSlot({ view }: { view: Promise<BundleView> }) {
  const v = await view;
  return <BundleCharts server={v.server} marks={v.marks} />;
}

/**
 * The tabs straight away: Phone files needs only the bundle row, Server logs
 * loads when it is opened. Summary, Timeline and Charts stream in when the
 * server side and the phone files are read.
 */
export function BundleDetails({ ctx, row }: { ctx: AdminContext; row: LiveDiagnosticsListRow }) {
  const files = listedFiles(row.files);
  const view = loadBundleView(ctx, row, files);
  const slot = (Slot: (props: { view: Promise<BundleView> }) => Promise<React.ReactNode>) => (
    <Suspense fallback={<Loading />}>
      <Slot view={view} />
    </Suspense>
  );
  return (
    <BundleTabs
      diagnosticsRef={row.ref}
      files={files}
      userId={row.user_id}
      summary={slot(SummarySlot)}
      timeline={slot(TimelineSlot)}
      charts={slot(ChartsSlot)}
    />
  );
}
