/**
 * End-to-end check of the pipeline: saves a "raid → do nothing" workflow for a
 * user (or reuses one), puts a sample raid on the events queue, and waits for
 * the run to finish. Run against a local stack only.
 *
 *   bun run send-test-event -- --user <supabase user id> --broadcaster <twitch id> [--workflow <id>]
 */
import { parseArgs } from "node:util";
import { Queue } from "bullmq";
import { type Json, supabase } from "@repo/supabase";
import { getWorkflowRunWithSteps } from "@repo/supabase/queries/workflows/runs";
import { saveWorkflowVersion } from "@repo/supabase/queries/workflows/workflows";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { validateDefinition } from "@repo/workflows/definition/validate";
import { type EventJob, eventJobId, QUEUES, RUN_ID_NAMESPACE } from "@repo/workflows/queues";
import { z } from "zod";
import { env } from "@/lib/env";
import { bullConnection } from "@/lib/redis";

const args = z
  .object({ user: z.guid(), broadcaster: z.string().regex(/^\d{1,20}$/), workflow: z.guid().optional() })
  .parse(parseArgs({ options: { user: { type: "string" }, broadcaster: { type: "string" }, workflow: { type: "string" } } }).values);

const definition = {
  schemaVersion: 1,
  nodes: [
    { id: "trigger", type: "twitch.raid", config: {} },
    { id: "noop", type: "flow.noop", config: {} },
  ],
  edges: [{ from: "trigger", to: "noop", kind: "next" }],
};
const checked = validateDefinition(definition, { maxSteps: 20 });
if (!checked.ok || !checked.trigger) throw new Error(`test definition invalid: ${JSON.stringify(checked.issues)}`);

const { workflowId } = await saveWorkflowVersion(supabase, {
  workflowId: args.workflow ?? null,
  userId: args.user,
  name: "Pipeline test (raid → do nothing)",
  enabled: true,
  definition: checked.definition as Json,
  schemaVersion: 1,
  trigger: { provider: "twitch", eventType: checked.trigger.event, triggerType: checked.trigger.type, config: {} },
});
console.log(`[test-event] workflow ${workflowId}`);

const event = { ...twitchRaid.sample, id: `test-${crypto.randomUUID()}`, broadcasterId: args.broadcaster, occurredAt: new Date().toISOString() };
const job: EventJob = { event, userId: args.user, chainDepth: 0, test: false };
const queue = new Queue(QUEUES.events, { connection: bullConnection(env.REDIS_URL) });
await queue.add("event", job, { jobId: eventJobId(event) });
await queue.close();

const runId = Bun.randomUUIDv5(`${workflowId}:${eventJobId(event)}`, RUN_ID_NAMESPACE);
console.log(`[test-event] queued ${eventJobId(event)}, waiting for run ${runId}`);
// The engine caches trigger lists for 30 s, so a brand-new workflow can take that long to be seen.
for (let i = 0; i < 60; i++) {
  const run = await getWorkflowRunWithSteps(supabase, runId);
  if (run && run.status !== "running") {
    console.log(JSON.stringify(run, null, 2));
    process.exit(run.status === "succeeded" ? 0 : 1);
  }
  await Bun.sleep(1000);
}
console.error("[test-event] no finished run after 60 s (is the engine running? new workflows can take 30 s to be picked up)");
process.exit(1);
