---
paths:
  - "packages/workflows/**"
  - "apps/workflow-engine/**"
  - "packages/supabase/src/queries/workflows/**"
  - "supabase/migrations/*workflow*"
---

# Workflows

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

Workflows let a streamer chain a trigger, conditions and actions ("on a raid over 10 viewers, wait 5 s, shout them out"). The pieces:

| Piece | Holds |
|-------|-------|
| `@repo/workflows` | The step catalog, definition schema and validator, neutral events, conditions, variables, queue contracts. No I/O. |
| `apps/workflow-engine` | BullMQ workers: intake, step executor, maintenance. One handler per catalog action. |
| `supabase/migrations/*_workflows.sql` | `workflows`, `workflow_revisions`, `workflow_triggers`, `workflow_runs`, `workflow_run_steps`, `workflow_waits`, `workflow_templates`, `workflow_resource_refs`, `workflow_plan_limits` |
| `@repo/supabase/queries/workflows/*` | Every read and write of those tables |

## Rules

- **The catalog is the one list of steps.** A step's config schema, outputs, summary and label live in `packages/workflows/src/catalog/`; the engine adds only the handler in `modules/steps/`. `registry.test.ts` fails when the two lists differ. The editor builds its forms from the same catalog.
- **`validateDefinition` is the only check on a definition**, on save (server action) and on run (engine). Never accept a definition another way, and never trust a stored one without it: older rows are read through `readDefinition`, which upgrades old `schemaVersion`s.
- **Saved versions are immutable.** A save writes a new `workflow_revisions` row (a trigger refuses updates) and moves `workflows.current_version`; runs store the version they started on and read only that revision. Use `saveWorkflowVersion`, which also rewrites `workflow_triggers`.
- **Events reach the engine in the neutral shape.** Producers map provider payloads with `@repo/workflows/events/*` and queue an `EventJob`; nothing in the engine reads raw EventSub. A new provider is a new mapper and new catalog triggers, not engine changes.
- **Job ids are deterministic** (`eventJobId`, `stepJobId`, run ids from `RUN_ID_NAMESPACE`), so a retried producer or step never runs twice. BullMQ ids may not contain `:`.
- **One step per job.** A handler does one external call and returns `ok`, `retryAt` or `skip`, or throws `StepError(userMessage, retryable)`. Waits are delayed jobs, never a `sleep` in a handler. Step log rows are upserted on `(run_id, seq)`, so a re-run step replaces its row.
- **Limits come from `workflow_plan_limits`** (through `workflow_limits_for_user`), never hard-coded: workflows per user, steps per run, runs per minute, retention days. The per-minute counter and the loop guard (sent chat message ids, `MAX_CHAIN_DEPTH`) live in Redis.
- **User text in templates goes through `resolveTemplate`**, which strips control characters and caps lengths. Messages the engine posts in test runs carry the `[test]` prefix.
- **What a streamer sees in run history is a `StepError` user message or a fixed sentence**, never a Helix or Supabase error. Unexpected errors go to Sentry with `reportError` (tags `<area>.<action>`, like `steps.run`), ids in the context only.
- **Redis must keep every key:** AOF on, `maxmemory-policy noeviction`, private network, password (`infra/workflow-engine/docker-compose.yml`).
- **Retention runs in the engine** (`workflow-retention` job scheduler), in batches through `purge_expired_workflow_runs`. Don't add a `pg_cron` job for it.
