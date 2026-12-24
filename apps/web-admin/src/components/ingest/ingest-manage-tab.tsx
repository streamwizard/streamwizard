import { IngestNodesSection } from "@/components/ingest/ingest-nodes-section";
import { listIngestNodesAction } from "@/actions/nodes/ingest";
import { listNodeKeyStatesAction } from "@/actions/nodes/keys";

export async function IngestManageTab() {
  const [{ data: managedNodes, error: manageError }, keys] = await Promise.all([listIngestNodesAction(), listNodeKeyStatesAction("ingest")]);
  return <IngestNodesSection initialNodes={managedNodes ?? []} initialKeyStates={keys.data} error={manageError} />;
}
