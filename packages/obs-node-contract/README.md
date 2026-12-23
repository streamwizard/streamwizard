# @repo/obs-node-contract

What an OBS node and our apps send each other, in one place. The node
(`apps/obs-instance-manager`) and the apps that talk to it take the same shapes
from here.

Nodes update later than everything else: someone has to pull the new image on
each node. So both sides have to work with an older version of the other:

- A new field is optional, and the side that reads it works without it.
- A field one side doesn't know is dropped, never refused.
- A field that leaves here only leaves once no node sends or needs it.

| Entry point | What it is | Used by |
|-------------|------------|---------|
| `/command` | Schemas for the node's OBS command route: the batch, the condition `only_if_scene_in`, the time the caller still waits (`budget_ms`) and the answer | node, rest-api, `@repo/obs-command` |
| `/metrics` | Types of the metrics a node pushes, and the frames of that stream | node, web-admin |
| `/viewer-relay` | The window messages between an app's viewer page and the relay on the node | node, `@repo/obs-web` |
| `/plan-limits` | Type of what a Cloud OBS plan allows | node, `@repo/supabase` |
| `/cases/*` | Test cases both sides run, so they can't drift apart. Only for tests | tests |

The package reads no env variables and has no server code, so a browser can use it.
