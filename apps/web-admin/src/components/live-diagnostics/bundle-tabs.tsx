"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CircleCheck } from "lucide-react";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { Spinner } from "@repo/ui/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/ui/tabs";
import { getServerLogsAction } from "@/actions/live-diagnostics/server-logs";
import { BundleFileRow } from "@/components/live-diagnostics/bundle-file-row";
import { FilterChip } from "@/components/live-diagnostics/filter-chip";
import { Moment } from "@/components/live-diagnostics/moment";
import { IngestCharts, ObsOutputCharts } from "@/components/live-diagnostics/server-side-charts";
import { LogLines, ObsLogList, SessionList } from "@/components/live-diagnostics/server-side-lists";
import { TimelineRow } from "@/components/live-diagnostics/timeline";
import { guardRequest } from "@/lib/actions/guard-request";
import { formatBytes } from "@/lib/format";
import type { ServerSideCore } from "@/lib/live-diagnostics/bundle-view";
import { defaultSession, paddedDomain, sessionWindows, type ChartMarks } from "@/lib/live-diagnostics/chart-gaps";
import type { ServerLogsData } from "@/lib/live-diagnostics/server-side";
import type { SummaryItem } from "@/lib/live-diagnostics/summary";
import type { TimelineItem } from "@/lib/live-diagnostics/timeline";

// The bundle page below its header. Phone files show at once, Summary, Timeline
// and Charts stream in from the server (slots), Server logs load when that tab is
// first opened. Tabs that hold state (filters, an open file, a search) stay
// mounted when hidden.

const COULD_NOT_LOAD = "Couldn't load this part.";
const PHONE_TIMES = "Times in this file are the phone's local time.";
/** Phone files whose lines start with the phone's local time. */
const PHONE_TIME_KINDS = new Set(["event-log", "app-log", "exit-reasons", "crash"]);
const NEWEST_PROBLEMS = 5;

const Note = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {note && <Note>{note}</Note>}
      </div>
      {children}
    </section>
  );
}

function SummaryCard({ items }: { items: SummaryItem[] }) {
  if (items.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">What happened</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((item) => (
            <li key={item.key} className="flex items-center gap-2 text-sm">
              {item.problem ? (
                <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
              ) : (
                <CircleCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className={item.problem ? "font-medium text-destructive" : "text-muted-foreground"}>
                {item.problem && <span className="sr-only">Problem: </span>}
                {item.text}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function RangeNote({ data }: { data: ServerSideCore }) {
  return (
    <Note>
      Server data from <Moment ms={data.range.fromMs} /> to <Moment ms={data.range.toMs} />
      {data.range.capped ? ": 12 hours, the most this page reads. The bundle goes back further." : ", with 10 minutes on each side."}
      {data.range.clamped && " The phone's file times fall outside the week before it sent this bundle (a wrong clock?), so the range is kept to that week."}
    </Note>
  );
}

/** The app knows only the end of some files. */
function FileTimes({ file: { from_ms, to_ms } }: { file: LiveDiagnosticsFile }) {
  if (from_ms === null && to_ms === null) return "no time range";
  return (
    <>
      {from_ms === null ? "until " : <Moment ms={from_ms} />}
      {from_ms !== null && to_ms !== null && " to "}
      {to_ms !== null && <Moment ms={to_ms} />}
    </>
  );
}

function PhoneFiles({ diagnosticsRef, files }: { diagnosticsRef: string; files: LiveDiagnosticsFile[] }) {
  if (files.length === 0) return <Note>This bundle has no files.</Note>;
  return (
    <ul className="divide-y rounded-md border">
      {files.map((file) => (
        <BundleFileRow
          key={file.name}
          diagnosticsRef={diagnosticsRef}
          name={file.name}
          viewer={PHONE_TIME_KINDS.has(file.kind) ? { note: PHONE_TIMES, heatToggle: file.kind === "event-log" } : undefined}
        >
          <span className="min-w-0">
            <span className="block font-mono text-sm break-all">{file.name}</span>
            <span className="block text-xs text-muted-foreground">
              {file.kind}, {formatBytes(file.size_bytes)},{" "}
              <FileTimes file={file} />
            </span>
          </span>
        </BundleFileRow>
      ))}
    </ul>
  );
}

type TabValue = "summary" | "timeline" | "charts" | "files" | "logs";
const TabContext = createContext<{ tab: TabValue; setTab: (tab: TabValue) => void }>({ tab: "summary", setTab: () => {} });

export function BundleSummary({
  server,
  summary,
  timeline,
  unreadPhoneFiles,
  notSent,
}: {
  /** null: the server side could not be loaded at all. */
  server: ServerSideCore | null;
  summary: SummaryItem[];
  timeline: TimelineItem[];
  unreadPhoneFiles: string[];
  notSent: string[];
}) {
  const { setTab } = useContext(TabContext);
  const problems = timeline.filter((i) => i.problem).slice(-NEWEST_PROBLEMS).reverse();
  const readAll = server !== null && server.failedEventSources.length + unreadPhoneFiles.length + notSent.length === 0;
  return (
    <div className="space-y-6">
      {!server && (
        <Alert variant="destructive">
          <AlertTriangle aria-hidden />
          <AlertTitle>Couldn&apos;t load what the servers stored</AlertTitle>
          <AlertDescription>Reload the page to try again. The phone files still work.</AlertDescription>
        </Alert>
      )}
      <SummaryCard items={summary} />
      {server && server.failedEventSources.length > 0 && <Note>Couldn&apos;t load: {server.failedEventSources.join(", ")}. Counts leave them out.</Note>}
      {unreadPhoneFiles.length > 0 && <Note>Couldn&apos;t read the phone&apos;s {unreadPhoneFiles.join(" and ")}. Counts leave it out.</Note>}
      {notSent.length > 0 && <Note>Not in this bundle: the phone&apos;s {notSent.join(" and ")}. Counts leave it out.</Note>}

      <Section title="Newest problems" note={problems.length ? "The last few. The timeline has all of them." : undefined}>
        {problems.length === 0 ? (
          <Note>{readAll ? "No problems found." : "No problems in what could be read."}</Note>
        ) : (
          <>
            <ul className="divide-y rounded-md border">
              {problems.map((item, i) => (
                <TimelineRow key={`${item.timeMs}-${i}`} item={item} />
              ))}
            </ul>
            <Button variant="outline" className="h-11 md:h-9" onClick={() => setTab("timeline")}>
              Open the timeline
            </Button>
          </>
        )}
      </Section>

      {server && (
        <Section title="Live sessions">
          <RangeNote data={server} />
          {server.sessions ? <SessionList sessions={server.sessions} /> : <Note>{COULD_NOT_LOAD}</Note>}
        </Section>
      )}
    </div>
  );
}

export function BundleCharts({ server, marks }: { server: ServerSideCore | null; marks: ChartMarks | null }) {
  const windows = useMemo(() => (server && marks ? sessionWindows(server.sessions ?? [], marks, marks.domain[1]) : []), [server, marks]);
  const [session, setSession] = useState(() => defaultSession(windows));
  if (!server || !marks) return <Note>{COULD_NOT_LOAD}</Note>;
  const chosen = windows.find((w) => w.id === session);
  const shown: ChartMarks = chosen ? { ...marks, domain: paddedDomain(chosen.fromMs, chosen.toMs) } : marks;
  return (
    <div className="space-y-4">
      <Note>
        Shaded with a solid edge: feed down. Dashed edge: feed degraded. Thin dotted lines: scene switches, thicker dashed ones went wrong (hover for
        which one). A line stops where there was no data.
      </Note>
      {windows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Session to chart">
          <FilterChip label="All" pressed={session === "all"} onPressedChange={() => setSession("all")} />
          {windows.map((w) => (
            <FilterChip
              key={w.id}
              pressed={session === w.id}
              onPressedChange={() => setSession(w.id)}
              icon={w.problem ? <AlertTriangle aria-hidden /> : undefined}
              label={
                <>
                  <Moment ms={w.fromMs} format="clock" /> to <Moment ms={w.toMs} format="clock" />
                  {w.problem && <span className="sr-only">, has problems</span>}
                </>
              }
            />
          ))}
        </div>
      )}
      <Section title="Ingest">
        {server.ingest ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <IngestCharts rows={server.ingest} marks={shown} />
          </div>
        ) : (
          <Note>{COULD_NOT_LOAD}</Note>
        )}
      </Section>
      <Section title="Cloud OBS">
        {server.obsOutput ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <ObsOutputCharts rows={server.obsOutput} marks={shown} />
          </div>
        ) : (
          <Note>{COULD_NOT_LOAD}</Note>
        )}
      </Section>
    </div>
  );
}

/** Loki lines and the Cloud OBS log list: the slow sources, read when this tab is first opened. */
function ServerLogs({ diagnosticsRef, userId }: { diagnosticsRef: string; userId: string }) {
  const { tab } = useContext(TabContext);
  /** null while it loads. */
  const [result, setResult] = useState<{ data: ServerLogsData } | { error: string } | null>(null);
  const asked = useRef(false);
  const load = useCallback(async () => {
    setResult(null);
    const res = await guardRequest(() => getServerLogsAction(diagnosticsRef));
    setResult(res?.data ? { data: res.data } : { error: res?.error ?? "Couldn't load the server logs. Try again." });
  }, [diagnosticsRef]);
  useEffect(() => {
    if (tab !== "logs" || asked.current) return;
    asked.current = true;
    void load();
  }, [tab, load]);

  if (result && "error" in result) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Note>{result.error}</Note>
        <Button variant="secondary" className="h-11 md:h-8" onClick={load}>
          Try again
        </Button>
      </div>
    );
  }
  if (!result) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Loading the server logs
      </div>
    );
  }
  const { logs, obsLogs } = result.data;
  return (
    <div className="space-y-6">
      <Section title="Server logs" note="Lines of the services a stream goes through that name this user or their sessions.">
        {logs === "not_configured" ? (
          <Note>Not set up here: this needs LOKI_URL.</Note>
        ) : logs === null ? (
          <Note>{COULD_NOT_LOAD}</Note>
        ) : (
          <LogLines diagnosticsRef={diagnosticsRef} lines={logs} userId={userId} />
        )}
      </Section>
      <Section title="OBS logs" note="The user's Cloud OBS log files for this time.">
        {obsLogs === null ? (
          <Note>Couldn&apos;t reach the Cloud OBS node.</Note>
        ) : obsLogs === "no_instance" ? (
          <Note>This user has no Cloud OBS.</Note>
        ) : obsLogs === "not_available" ? (
          <Note>Not available: the node with this user&apos;s Cloud OBS doesn&apos;t share its log files.</Note>
        ) : (
          <ObsLogList diagnosticsRef={diagnosticsRef} files={obsLogs} />
        )}
      </Section>
    </div>
  );
}

const TABS: { value: TabValue; label: string }[] = [
  { value: "summary", label: "Summary" },
  { value: "timeline", label: "Timeline" },
  { value: "charts", label: "Charts" },
  { value: "files", label: "Phone files" },
  { value: "logs", label: "Server logs" },
];
/** Kept mounted while hidden: they hold filters, an open file or a search. */
const KEEP = "data-[state=inactive]:hidden";

export interface BundleTabsProps {
  diagnosticsRef: string;
  files: LiveDiagnosticsFile[];
  /** The bundle's user: the server logs say "this user" instead of the id. */
  userId: string;
  /** Streamed from the server. */
  summary: React.ReactNode;
  timeline: React.ReactNode;
  charts: React.ReactNode;
}

export function BundleTabs({ diagnosticsRef, files, userId, summary, timeline, charts }: BundleTabsProps) {
  const [tab, setTab] = useState<TabValue>("summary");
  return (
    <TabContext.Provider value={{ tab, setTab }}>
      <Tabs value={tab} onValueChange={(v) => setTab(v as TabValue)}>
        {/* Five tabs are wider than a phone: the row scrolls sideways, with a visible scrollbar. */}
        <div className="-mx-4 overflow-x-auto px-4 pb-1 [scrollbar-width:thin] md:mx-0 md:px-0">
          <TabsList className="h-11! md:h-9!">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value} className="px-3">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="summary" className="mt-4">
          {summary}
        </TabsContent>
        <TabsContent value="timeline" forceMount className={`mt-4 ${KEEP}`}>
          {timeline}
        </TabsContent>
        <TabsContent value="charts" className="mt-4">
          {charts}
        </TabsContent>
        <TabsContent value="files" forceMount className={`mt-4 space-y-2 ${KEEP}`}>
          <Note>What the app sent. View shows the text here, Download saves the file.</Note>
          <PhoneFiles diagnosticsRef={diagnosticsRef} files={files} />
        </TabsContent>
        <TabsContent value="logs" forceMount className={`mt-4 ${KEEP}`}>
          <ServerLogs diagnosticsRef={diagnosticsRef} userId={userId} />
        </TabsContent>
      </Tabs>
    </TabContext.Provider>
  );
}
