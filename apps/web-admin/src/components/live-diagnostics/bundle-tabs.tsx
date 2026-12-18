"use client";

import { useState } from "react";
import { AlertTriangle, CircleCheck } from "lucide-react";
import type { LiveDiagnosticsFile } from "@repo/supabase/queries/live/diagnostics";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@repo/ui/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/ui/tabs";
import { BundleFileRow } from "@/components/live-diagnostics/download-file-button";
import { LocalTime } from "@/components/live-diagnostics/local-time";
import { IngestCharts, ObsOutputCharts, type ChartMarks } from "@/components/live-diagnostics/server-side-charts";
import { LogLines, ObsLogList, SessionList } from "@/components/live-diagnostics/server-side-lists";
import { Timeline, TimelineRow } from "@/components/live-diagnostics/timeline";
import type { ServerSideData } from "@/lib/live-diagnostics/server-side";
import type { SummaryItem } from "@/lib/live-diagnostics/summary";
import type { TimelineItem } from "@/lib/live-diagnostics/timeline";
import { formatBytes } from "@/lib/users/users";

// The bundle page below its header (SWIRL-506): everything is loaded once on
// the server, the tabs only switch what is shown.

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

function RangeNote({ data }: { data: ServerSideData }) {
  return (
    <Note>
      Server data from <LocalTime ms={data.range.fromMs} /> to <LocalTime ms={data.range.toMs} />
      {data.range.capped ? ": the newest 12 hours of what the bundle covers." : ", with 10 minutes on each side."}
      {data.range.clamped && " The phone's file times fall outside the week before it sent this bundle (a wrong clock?), so the range is kept to that week."}
    </Note>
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
              {file.from_ms && file.to_ms ? (
                <>
                  <LocalTime ms={file.from_ms} /> to <LocalTime ms={file.to_ms} />
                </>
              ) : (
                "no time range"
              )}
            </span>
          </span>
        </BundleFileRow>
      ))}
    </ul>
  );
}

export interface BundleTabsProps {
  diagnosticsRef: string;
  files: LiveDiagnosticsFile[];
  /** null: the server side could not be loaded at all. */
  server: ServerSideData | null;
  summary: SummaryItem[];
  timeline: TimelineItem[];
  marks: ChartMarks | null;
  /** Phone files that are in the bundle but could not be read for the summary. */
  unreadPhoneFiles: string[];
  /** The bundle's user: the server logs say "this user" instead of the id. */
  userId: string;
}

export function BundleTabs({ diagnosticsRef, files, server, summary, timeline, marks, unreadPhoneFiles, userId }: BundleTabsProps) {
  const [tab, setTab] = useState("summary");
  const problems = timeline.filter((i) => i.problem).slice(-NEWEST_PROBLEMS).reverse();

  return (
    <Tabs value={tab} onValueChange={setTab}>
      {/* Five tabs are wider than a phone: the row scrolls sideways inside itself. */}
      <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
        <TabsList className="h-11! md:h-9!">
          <TabsTrigger value="summary" className="px-3">
            Summary
          </TabsTrigger>
          <TabsTrigger value="timeline" className="px-3">
            Timeline
          </TabsTrigger>
          <TabsTrigger value="charts" className="px-3">
            Charts
          </TabsTrigger>
          <TabsTrigger value="files" className="px-3">
            Phone files
          </TabsTrigger>
          <TabsTrigger value="logs" className="px-3">
            Server logs
          </TabsTrigger>
        </TabsList>
      </div>

      <TabsContent value="summary" className="mt-4 space-y-6">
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

        <Section title="Newest problems" note={problems.length ? "The last few. The timeline has all of them." : undefined}>
          {problems.length === 0 ? (
            <Note>No problems found.</Note>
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
      </TabsContent>

      <TabsContent value="timeline" className="mt-4 space-y-2">
        <Timeline items={timeline} />
      </TabsContent>

      <TabsContent value="charts" className="mt-4 space-y-4">
        {!server || !marks ? (
          <Note>{COULD_NOT_LOAD}</Note>
        ) : (
          <>
            <Note>
              One time axis for every chart. Shaded with a solid edge: feed down. Dashed edge: feed degraded. Thin dotted lines: scene switches
              (hover for which one). A line stops where there was no data.
            </Note>
            <Section title="Ingest">
              {server.ingest ? (
                <div className="grid gap-4 lg:grid-cols-2">
                  <IngestCharts rows={server.ingest} marks={marks} />
                </div>
              ) : (
                <Note>{COULD_NOT_LOAD}</Note>
              )}
            </Section>
            <Section title="Cloud OBS">
              {server.obsOutput ? (
                <div className="grid gap-4 lg:grid-cols-2">
                  <ObsOutputCharts rows={server.obsOutput} marks={marks} />
                </div>
              ) : (
                <Note>{COULD_NOT_LOAD}</Note>
              )}
            </Section>
          </>
        )}
      </TabsContent>

      <TabsContent value="files" className="mt-4 space-y-2">
        <Note>What the app sent. View shows the text here, Download saves the file.</Note>
        <PhoneFiles diagnosticsRef={diagnosticsRef} files={files} />
      </TabsContent>

      <TabsContent value="logs" className="mt-4 space-y-6">
        {!server ? (
          <Note>{COULD_NOT_LOAD}</Note>
        ) : (
          <>
            <Section title="Server logs" note="Lines of the Live services that name this user or their sessions.">
              {server.logs === "not_configured" ? (
                <Note>Logs not configured.</Note>
              ) : server.logs === null ? (
                <Note>{COULD_NOT_LOAD}</Note>
              ) : (
                <LogLines diagnosticsRef={diagnosticsRef} lines={server.logs} userId={userId} />
              )}
            </Section>
            <Section title="OBS logs" note="The user's Cloud OBS log files for this time.">
              {server.obsLogs === null ? (
                <Note>Couldn&apos;t reach the Cloud OBS node.</Note>
              ) : server.obsLogs === "no_instance" ? (
                <Note>This user has no Cloud OBS.</Note>
              ) : (
                <ObsLogList diagnosticsRef={diagnosticsRef} files={server.obsLogs} />
              )}
            </Section>
          </>
        )}
      </TabsContent>
    </Tabs>
  );
}
