# @repo/workflows

Shared building blocks of StreamWizard workflows: the step catalog, the
definition schema and validator, the neutral event shape, conditions, the
variable resolver and the queue contracts. Used by `apps/workflow-engine` to
run workflows, and later by the web app's editor and its server actions to
build and save them. Pure TypeScript: no database, network or environment.

## Entry points

| Import | What it holds |
|--------|---------------|
| `@repo/workflows/catalog/registry` | `getStep`, `listSteps`, `triggersForEvent`: every trigger, condition and action |
| `@repo/workflows/catalog/types` | `TriggerDef`, `ConditionDef`, `ActionDef`, field and output definitions |
| `@repo/workflows/catalog/twitch`, `/catalog/flow` | The Twitch triggers and actions; the flow steps (condition, wait, end, no-op) |
| `@repo/workflows/definition/schema` | The saved definition: nodes and edges, schema version, node limit |
| `@repo/workflows/definition/validate` | `validateDefinition(raw, limits)`: the one check run on save and on run |
| `@repo/workflows/definition/graph` | Walking a definition: `findNode`, `nextNodeId`, `isCountedStep` |
| `@repo/workflows/definition/migrate` | `readDefinition`: reads stored definitions of older schema versions |
| `@repo/workflows/events/types` | The provider-neutral event envelope (`NeutralEvent`) |
| `@repo/workflows/events/twitch` | `mapTwitchEvent`: EventSub notification → `NeutralEvent` |
| `@repo/workflows/conditions/evaluate` | `ConditionSchema`, `evaluateCondition` |
| `@repo/workflows/variables/resolve` | `{{ event.user.name }}` templates: `resolveTemplate`, `templatePaths` |
| `@repo/workflows/queues` | Queue names, job schemas and deterministic job ids shared by the producers and the engine |

## Rules

- A step's config schema, its outputs and its summary live in the catalog; the
  engine only adds the handler. Adding a step means a catalog entry here and a
  handler in the engine (a test checks the two lists match).
- Definitions are stored with `schemaVersion`. A change to the shape bumps
  `DEFINITION_SCHEMA_VERSION` and adds a step to `definition/migrate.ts`.
- Events are mapped to the neutral shape at the edge; nothing past the mapper
  reads raw EventSub payloads.

## Environment

None.
