# @repo/workflows

Shared building blocks of StreamWizard workflows: the step catalog, the
definition schema and validator, the neutral event shape, conditions, the
variable resolver and the queue contracts. Used by `apps/workflow-engine` to
run workflows, by the web app's editor and its server actions to build and
save them, and by the services that hand in events. Pure TypeScript: no database, network or environment.

## Entry points

| Import | What it holds |
|--------|---------------|
| `@repo/workflows/catalog/registry` | `getStep`, `listSteps`, `triggersForEvent`: every trigger, condition and action |
| `@repo/workflows/catalog/types` | `TriggerDef`, `ConditionDef`, `ActionDef`, field and output definitions |
| `@repo/workflows/catalog/twitch`, `/catalog/flow`, `/catalog/overlay` | The Twitch triggers and actions; the flow steps ("Only if", "Choose a path", wait, end, no-op); the Workflow player actions |
| `@repo/workflows/catalog/obs`, `/catalog/camera`, `/catalog/state` | The Cloud OBS actions; the camera triggers (connected, lost, back, low bitrate); the saved channel and viewer values |
| `@repo/workflows/catalog/command`, `/catalog/schedule` | The "Someone uses my command" trigger, with "Answer the command" and the steps that change commands; the "On a schedule" trigger |
| `@repo/workflows/catalog/discord` | "Post to Discord" through the streamer's own webhook, and the embed schema the bot's messages share |
| `@repo/workflows/catalog/discord-triggers`, `/discord-messages`, `/discord-members` | The steps that use our bot in the streamer's Discord server |
| `@repo/workflows/catalog/discord-command` | A workflow's slash command: name rules and reserved names, the body the bot registers (`toDiscordCommand`), `commandProblem` for the limit and doubles |
| `@repo/workflows/catalog/discord-fields` | What the Discord steps' settings hold: `readPing`, buttons, `sameButton`, forums and their tags |
| `@repo/workflows/catalog/scopes` | Which Twitch scopes a step needs and which nodes miss one |
| `@repo/workflows/audience/schema`, `/audience/check` | "Who can use this" and cooldown rules for chat triggers, and `checkAudience` |
| `@repo/workflows/templates/templates` | The starter templates the editor offers |
| `@repo/workflows/messages` | The ws-server messages between the web app and the engine: `workflow.test`, `workflow.changed`, `workflow.run`; `tryItEvent` builds the Try it sample |
| `@repo/workflows/definition/schema` | The saved definition: nodes and edges, schema version, node limit |
| `@repo/workflows/definition/validate` | `validateDefinition(raw, limits)`: the one check run on save and on run |
| `@repo/workflows/definition/graph` | Walking a definition: `findNode`, `nextNodeId`, `branchesOf` (every way out of a step: `next`, `yes`/`no`, `path:<id>`/`otherwise`), `isCountedStep` |
| `@repo/workflows/definition/edit` | Pure edits for the builder: `insertStep`, `removeStep`, `setTrigger`, `updateStepConfig`, `insertPoints` |
| `@repo/workflows/definition/variables` | `listVariables`: the values a template or condition can use |
| `@repo/workflows/definition/discord-checks` | The part of the save check about Discord: a Twitch value in a Discord setting, a wait for a button nobody sends |
| `@repo/workflows/definition/migrate` | `readDefinition`: reads stored definitions of older schema versions |
| `@repo/workflows/events/types` | The provider-neutral event envelope (`NeutralEvent`) |
| `@repo/workflows/events/describe` | `describeEvent`: one plain-words line per event, for run history |
| `@repo/workflows/events/twitch` | `mapTwitchEvent`: EventSub notification → `NeutralEvent` |
| `@repo/workflows/events/command` | The `NeutralEvent` of a used command |
| `@repo/workflows/schedule/schedule` | The settings of "On a schedule" and whether one is due, in the streamer's timezone |
| `@repo/workflows/events/discord` | Builds the `NeutralEvent`s of a streamer's Discord server, each with its fixed id |
| `@repo/workflows/events/member-values` | `eventValues`: what a text or a check reads as `event.`, with the days a Discord member is there and a null for what the bot didn't know |
| `@repo/workflows/events/person` | Who did it: `eventPerson` (Twitch), `eventMember` (Discord), `eventActor` (on the event's own platform) |
| `@repo/workflows/waits/waits` | "Wait for something": `waitMatchFor` (what a waiting run matches on), `waitMatches`, `waitValues` |
| `@repo/workflows/conditions/evaluate` | `ConditionSchema`, `evaluateCondition` |
| `@repo/workflows/conditions/paths` | "Choose a path": `PathsSchema`, `choosePath` (first match from the top, else Otherwise), `MAX_PATHS` |
| `@repo/workflows/variables/resolve` | `{{ event.user.name }}` templates: `resolveTemplate`, `templatePaths` |
| `@repo/workflows/library/shared-content`, `/library/outline` | A workflow for the public library: `makeShared` takes the maker's own things out, `copyShared` makes someone's own copy, `outlineOf` puts every step in plain words |
| `@repo/workflows/try-it`, `/try-it-preview` | The fields of "Try it", and what a test will really do |
| `@repo/workflows/run-detail`, `/outcome-notes` | What a step's log row keeps, and the longer explanations of a skipped or failed step |
| `@repo/workflows/command-answer` | The Redis key and shape of where a slash command can be answered, which the Discord bot keeps and the engine reads |
| `@repo/workflows/sent-chat` | The Redis key for chat our own accounts sent, so a retry doesn't send it twice |
| `@repo/workflows/step-outputs` | What one value of a step can be, in a job and in the history |
| `@repo/workflows/queues` | Queue names, job schemas and deterministic job ids shared by the producers and the engine |

## Rules

- A step's config schema, its outputs and its summary live in the catalog; the
  engine only adds the handler. Adding a step means a catalog entry here and a
  handler in the engine (a test checks the two lists match).
- Definitions are stored with `schemaVersion`. A change to the shape bumps
  `DEFINITION_SCHEMA_VERSION` and adds a step to `definition/migrate.ts`.
- Events are mapped to the neutral shape at the edge; nothing past the mapper
  reads raw EventSub payloads.
- A Twitch id and a Discord id are never mixed: outputs mark them with `person`
  and `discordPerson`, and the save check refuses one where the other goes.

## Environment

None.
