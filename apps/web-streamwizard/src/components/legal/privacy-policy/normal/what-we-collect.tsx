import { AccountData, AppContent, Comments, PublicClips, SharedWorkflows, WorkflowHistory } from "./collect-content";
import { GpsLocation, IrlStreams, PhoneDiagnostics } from "./collect-irl";
import { ModerationLog, ServerActivity, StreamerServers, SupportTickets, ViewerConnections } from "./collect-discord";
import { AnalyticsData, EmailsWeSend, ErrorData, ServerLogs } from "./collect-technical";

export function WhatWeCollect() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        2. What Data We Collect
      </h2>

      <AccountData />
      <AppContent />
      <PublicClips />
      <SharedWorkflows />
      <WorkflowHistory />
      <Comments />
      <GpsLocation />
      <IrlStreams />
      <PhoneDiagnostics />
      <SupportTickets />
      <ModerationLog />
      <ServerActivity />
      <StreamerServers />
      <ViewerConnections />
      <AnalyticsData />
      <EmailsWeSend />
      <ErrorData />
      <ServerLogs />
    </section>
  );
}
