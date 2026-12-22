---
paths:
  - "packages/workflows/**"
  - "apps/workflow-engine/**"
  - "packages/supabase/src/queries/workflows/**"
  - "apps/streamwizard-bot/src/modules/workflows/**"
  - "supabase/migrations/*workflow*"
  - "apps/web-streamwizard/src/components/workflows/**"
  - "apps/web-streamwizard/src/actions/workflows/**"
  - "apps/web-streamwizard/src/lib/workflows/**"
  - "apps/web-streamwizard/src/stores/workflow-builder-store.ts"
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
| web-streamwizard `/dashboard/workflows` | The list, the template gallery and the builder (`components/workflows/`, `actions/workflows/`, `lib/workflows/persist.ts`) |
| web-admin `/users/[id]/workflows` | Support view: a streamer's workflows and their runs with the full step log (`queries/workflows/support`). Read only |

## Rules

- **The catalog is the one list of steps.** A step's config schema, outputs, summary and label live in `packages/workflows/src/catalog/`; the engine adds only the handler in `modules/steps/`. `registry.test.ts` fails when the two lists differ. The editor builds its forms from the same catalog.
- **`validateDefinition` is the only check on a definition**, on save (server action) and on run (engine). Never accept a definition another way, and never trust a stored one without it: older rows are read through `readDefinition`, which upgrades old `schemaVersion`s.
- **Saved versions are immutable.** A save writes a new `workflow_revisions` row (a trigger refuses updates) and moves `workflows.current_version`; runs store the version they started on and read only that revision. Use `saveWorkflowVersion`, which also rewrites `workflow_triggers`.
- **Events reach the engine in the neutral shape.** Producers map provider payloads with `@repo/workflows/events/*` and queue an `EventJob`; nothing in the engine reads raw EventSub. A new provider is a new mapper and new catalog triggers, not engine changes.
- **Job ids are deterministic** (`eventJobId`, `stepJobId`, run ids from `RUN_ID_NAMESPACE`), so a retried producer or step never runs twice. BullMQ ids may not contain `:`.
- **One step per job.** A handler does one external call and returns `ok`, `retryAt` or `skip`, or throws `StepError(userMessage, retryable)`. Waits are delayed jobs, never a `sleep` in a handler. Step log rows are upserted on `(run_id, seq)`, so a re-run step replaces its row.
- **Limits come from `workflow_plan_limits`** (through `workflow_limits_for_user`), never hard-coded: workflows per user, steps per run, runs per minute, retention days. The per-minute counter and the loop guard (sent chat message ids, `MAX_CHAIN_DEPTH`) live in Redis. The workflow count is also enforced by a database trigger (`workflows_count_cap`), since owners can write `workflows` through RLS; the engine re-validates every revision against the owner's plan before it runs (`modules/definitions/checked.ts`).
- **Pictures come from the streamer's own media library only.** An `image` field is a picker (no typed links, no values); its CDN link is stored. `validateDefinition` with `picturePrefix` (`<asset CDN>/assets/<userId>/`) refuses any other link: the save always passes it, the engine does when `ASSET_CDN_URL` is set.
- **Discord is a webhook the streamer pastes, nothing more** ("Post to Discord"): no bot in their server, no Discord triggers. The URL is checked against `@repo/schemas/discord-webhook`, and the engine only hands the id and token to `executeDiscordWebhook` (`@repo/discord-api`), which always posts to discord.com with `allowed_mentions` off and redirects refused. A field marked `secret` (the webhook URL) is never shown back in full (the Try it preview masks it), never logged and never put in an error.
- **User text in templates goes through `resolveTemplate`**, which strips control characters and caps lengths. Messages the engine posts in test runs carry the `[test]` prefix.
- **What a streamer sees in run history is a `StepError` user message or a fixed sentence**, never a Helix or Supabase error. Unexpected errors go to Sentry with `reportError` (tags `<area>.<action>`, like `steps.run`), ids in the context only.
- **Redis must keep every key:** AOF on, `maxmemory-policy noeviction`, private network, password (`infra/workflow-engine/docker-compose.yml`).
- **The bot is the producer for Twitch.** It hands every EventSub notification that some active workflow listens for to the `workflow-events` queue (`apps/streamwizard-bot/src/modules/workflows/`), and never throws into the event handler when Redis is down. rest-api is the producer for `stream.online` / `stream.offline` (its webhook gets those, `modules/workflows/intake.ts`). Both go through `@repo/workflow-intake`, which holds the queue, the per-user event-type cache and the job options (`EVENT_JOB_OPTIONS`); never add to the queue another way.
- **The web app talks to the engine only through ws-server:** `workflow.test` (Try it, replay) and `workflow.changed` (a save) go to `/internal/broadcast`, the engine reads them on its consumer socket (`modules/control/`) and checks the workflow belongs to that user. Run progress (every run, test or real) comes back as `workflow.run` to the user's room: the builder lights its cards for test runs and refreshes an open history for all of them, never by polling. The schemas live in `@repo/workflows/messages`.
- **Overlay steps target one Workflow player item** (`overlayItemId`, listed in the action's `overlayItemKeys`) and send `workflow.overlay` (`@repo/schemas/workflow-overlay`) to the user's room. The player is the `workflow_player_widget` overlay item (`packages/ui/src/components/overlay/widgets/workflow-player/`): it plays only commands for its own item id, one at a time, drops a repeated `runId:seq`, and plays clips through Twitch's clip embed; the engine never waits for playback beyond the step's own duration.
- **Chat triggers carry an audience and a cooldown** (`@repo/workflows/audience`). Badge facts are checked first; Helix lookups only run when a rule needs them and are cached.
- **Scopes:** a step's Twitch scopes come from the catalog (`catalog/scopes.ts`). The editor shows "Reconnect Twitch" and keeps the workflow off while one is missing; the engine checks again at run time and skips the step.
- **Templates live in code** (`templates/templates.ts`), built from the catalog and validated in tests.
- **"Wait for something" parks a run in `workflow_waits`** (one row per waiting run, id from run and step) and keeps its step job in Redis (`modules/waits`). The intake checks open waits on every real event before triggers; whoever claims the row first (`consumeWorkflowWait`), the event or the delayed timeout job, moves the run on down "It happened" or "Time ran out". The event types a workflow's steps wait for are saved in `workflow_triggers.listens_to`, so the producers forward them.
- **Schedules are started by the engine's tick**: a `* * * * *` job scheduler on the maintenance queue (`modules/schedules/tick.ts`) queues one `schedule.time` event per due workflow (provider `streamwizard`, aimed at that workflow by `data.workflowId`, id per workflow and minute). Days and time are the streamer's own clock (`schedule/schedule.ts`); a missed minute (engine down) is not caught up.
- **Retention runs in the engine** (`workflow-retention` job scheduler), in batches through `purge_expired_workflow_runs`. Don't add a `pg_cron` job for it.
- **The builder edits through `definition/edit`.** Every change on the canvas (insert at a "+", remove, change the trigger, set a config) is one of its pure functions, kept in `stores/workflow-builder-store.ts` with undo. A schedule gets the streamer's timezone once, when its step is made (`definition/time-zone`); opening a step never changes it. The canvas is laid out by dagre: nothing is positioned or connected by hand. A card dragged onto a "+" moves through `moveStep` (every step but the trigger and End; a branching step takes its branches along, and what was at the "+" goes on at the end of its kept branch), so it only ever shows a tree the validator accepts.
- **Every way out of a step comes from `branchesOf`** (`definition/graph`): `next` for actions, `yes`/`no` for "Only if", `path:<id>` per path plus `otherwise` for "Choose a path" (from its config, through the step's `branches`). The validator, the edits, the canvas labels and the engine all read it; a new branching step adds `branches` to its catalog entry and a case in the executor, nothing else. A branching step must have an edge on every way out (End counts).
- **"Choose a path" takes the first match, top to bottom**, else Otherwise (`conditions/paths`, `choosePath`), up to `MAX_PATHS`. Path ids stay put when a path is renamed or moved; the engine logs "Took path: <name>". Conditions, in "Only if" and in paths, are edited as AND groups joined by OR and stored as `{ any: [{ all: [...] }] }` (one group: `{ all: [...] }`).
- **The builder checks with the same code as the server**: `validateDefinition` for the red dots, `nodesMissingScopes` for "Reconnect Twitch", `listVariables` (`definition/variables`) for the values a template or condition can use. The save action (`lib/workflows/persist.ts`) runs the checks again and keeps a workflow off while it fails them.
- **Typed settings and names are undo entries too**, one per burst of typing in a field. So a field never changes its own value without the streamer: each undo would bring that change right back.
- **A step's log row keeps what it gave** in `workflow_run_steps.detail` (`@repo/workflows/run-detail`: its outputs and its `outcome-notes` code), read back only through `readStepRunDetail`. The builder's step details window lists a step's values, the steps that use them (`definition/usage`) and its recent runs (`listStepRuns`). A longer explanation for a skip or failure is a new `OUTCOME_NOTES` entry plus the code where the engine reports it.
- **Try it runs the saved version** on the trigger's sample event (`tryItEvent`), with the streamer as the viewer and the trigger's own filters skipped. A name the streamer types for a person (raider, gifter) is looked up on Twitch (app token) and the run uses that real account. The first Try it of a browser session shows `previewTryIt` (`@repo/workflows/try-it-preview`): every real action the event reaches, with its text filled in the way the engine fills it, and waits for an OK. With unsaved edits it asks every time (`lib/workflows/try-it-plan.ts`): the preview is made from the edits, and only "Save and try it" saves them; an unfinished step stops it before anything is saved. Replay re-sends a stored run's event with a fresh id. Both go out as `workflow.test`.
