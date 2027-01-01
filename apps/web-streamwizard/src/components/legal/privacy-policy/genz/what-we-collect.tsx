import { GenZAccountData, GenZAppContent, GenZComments, GenZPublicClips, GenZSharedWorkflows, GenZWorkflowHistory } from "./collect-content";
import { GenZGpsLocation, GenZIrlStreams, GenZPhoneDiagnostics } from "./collect-irl";
import { GenZModerationLog, GenZServerActivity, GenZStreamerServers, GenZSupportTickets, GenZViewerConnections } from "./collect-discord";
import { GenZAnalyticsData, GenZEmailsWeSend, GenZErrorData, GenZServerLogs } from "./collect-technical";

export function GenZWhatWeCollect() {
  return (
    <section>
      <h2 className="text-2xl font-semibold mt-10 mb-4">
        2. what data we&apos;re holding 💾
      </h2>

      <GenZAccountData />
      <GenZAppContent />
      <GenZPublicClips />
      <GenZSharedWorkflows />
      <GenZWorkflowHistory />
      <GenZComments />
      <GenZGpsLocation />
      <GenZIrlStreams />
      <GenZPhoneDiagnostics />
      <GenZSupportTickets />
      <GenZModerationLog />
      <GenZServerActivity />
      <GenZStreamerServers />
      <GenZViewerConnections />
      <GenZAnalyticsData />
      <GenZEmailsWeSend />
      <GenZErrorData />
      <GenZServerLogs />
    </section>
  );
}
