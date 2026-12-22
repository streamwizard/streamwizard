/**
 * End-to-end check of the pipeline against a local stack only.
 *
 *   bun run send-test-event -- --user <supabase user id> --broadcaster <twitch id> [--workflow <id>]
 *     saves a "raid → do nothing" workflow (or reuses one), queues a sample
 *     raid and waits for the run to finish.
 *   ... --chat <!command>
 *     saves "<!command> in chat → the bot replies", queues nothing and waits
 *     up to 5 minutes for someone to type the command in the real chat.
 *   ... --redemption
 *     saves "any channel point redemption → the bot thanks them" and waits
 *     up to 5 minutes for a real redemption.
 */
import { parseArgs } from "node:util";
import { Queue } from "bullmq";
import { type Json, supabase } from "@repo/supabase";
import { getLatestWorkflowRunSince, getWorkflowRunWithSteps } from "@repo/supabase/queries/workflows/runs";
import { saveWorkflowVersion } from "@repo/supabase/queries/workflows/workflows";
import { twitchRaid } from "@repo/workflows/catalog/twitch";
import { validateDefinition } from "@repo/workflows/definition/validate";
import { type EventJob, eventJobId, QUEUES, RUN_ID_NAMESPACE } from "@repo/workflows/queues";
import { z } from "zod";
import { env } from "@/lib/env";
import { bullConnection } from "@/lib/redis";

const args = z
  .object({
    user: z.guid(),
    broadcaster: z.string().regex(/^\d{1,20}$/),
    workflow: z.guid().optional(),
    chat: z
      .string()
      .regex(/^![A-Za-z0-9_]{1,30}$/)
      .optional(),
    redemption: z.boolean().optional(),
  })
  .parse(
    parseArgs({
      options: {
        user: { type: "string" },
        broadcaster: { type: "string" },
        workflow: { type: "string" },
        chat: { type: "string" },
        redemption: { type: "boolean" },
      },
    }).values,
  );

const mode = args.chat ? "chat" : args.redemption ? "redemption" : "raid";

const reply = (message: string) => ({ id: "reply", type: "twitch.send_chat", config: { message, sendAs: "bot" } });
const DEFINITIONS = {
  raid: {
    name: "Pipeline test (raid → do nothing)",
    nodes: [
      { id: "trigger", type: "twitch.raid", config: {} },
      { id: "noop", type: "flow.noop", config: {} },
    ],
    edgeTo: "noop",
  },
  chat: {
    name: `Pipeline test (${args.chat} → bot reply)`,
    nodes: [
      { id: "trigger", type: "twitch.chat_message", config: { command: args.chat } },
      reply("Workflow test: hi {{ event.user.name }}, your command reached the workflow engine."),
    ],
    edgeTo: "reply",
  },
  redemption: {
    name: "Pipeline test (redemption → bot thanks)",
    nodes: [
      { id: "trigger", type: "twitch.redemption", config: {} },
      reply("Workflow test: thanks {{ event.user.name }} for redeeming {{ event.reward.title }}."),
    ],
    edgeTo: "reply",
  },
} as const;
const chosen = DEFINITIONS[mode];

const definition = {
  schemaVersion: 1,
  nodes: chosen.nodes,
  edges: [{ from: "trigger", to: chosen.edgeTo, kind: "next" }],
};
const checked = validateDefinition(definition, { maxSteps: 20 });
if (!checked.ok || !checked.trigger || !checked.definition) throw new Error(`test definition invalid: ${JSON.stringify(checked.issues)}`);

const triggerConfig = (checked.definition.nodes.find((n) => n.id === "trigger")?.config ?? {}) as Json;
const { workflowId } = await saveWorkflowVersion(supabase, {
  workflowId: args.workflow ?? null,
  userId: args.user,
  name: chosen.name,
  enabled: true,
  definition: checked.definition as Json,
  schemaVersion: 1,
  trigger: { provider: "twitch", eventType: checked.trigger.event, triggerType: checked.trigger.type, config: triggerConfig },
  listensTo: [],
  expectedVersion: null,
  overlayItemIds: [],
});
console.log(`[test-event] workflow ${workflowId}`);

async function printRun(runId: string): Promise<boolean> {
  const run = await getWorkflowRunWithSteps(supabase, runId);
  if (!run || run.status === "running") return false;
  console.log(JSON.stringify(run, null, 2));
  process.exit(run.status === "succeeded" ? 0 : 1);
}

if (mode === "raid") {
  const event = { ...twitchRaid.sample, id: `test-${crypto.randomUUID()}`, broadcasterId: args.broadcaster, occurredAt: new Date().toISOString() };
  const job: EventJob = { event, userId: args.user, chainDepth: 0, test: false };
  const queue = new Queue(QUEUES.events, { connection: bullConnection(env.REDIS_URL) });
  await queue.add("event", job, { jobId: eventJobId(event) });
  await queue.close();

  const runId = Bun.randomUUIDv5(`${workflowId}:${eventJobId(event)}`, RUN_ID_NAMESPACE);
  console.log(`[test-event] queued ${eventJobId(event)}, waiting for run ${runId}`);
  // The engine caches trigger lists for 30 s, so a brand-new workflow can take that long to be seen.
  for (let i = 0; i < 60; i++) {
    await printRun(runId);
    await Bun.sleep(1000);
  }
  console.error("[test-event] no finished run after 60 s (is the engine running? new workflows can take 30 s to be picked up)");
  process.exit(1);
}

const since = new Date().toISOString();
console.log(
  mode === "chat"
    ? `[test-event] wait 30 s, then type ${args.chat} in your Twitch chat. Waiting up to 5 minutes...`
    : "[test-event] wait 30 s, then redeem any channel point reward on your channel. Waiting up to 5 minutes...",
);
for (let i = 0; i < 300; i++) {
  const latest = await getLatestWorkflowRunSince(supabase, workflowId, since);
  if (latest) await printRun(latest.id);
  await Bun.sleep(1000);
}
console.error("[test-event] no run after 5 minutes (is the bot running with REDIS_URL, and did the event reach it?)");
process.exit(1);
