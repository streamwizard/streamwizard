# @repo/obs-command

Runs obs-websocket requests on a user's own running Cloud OBS, through the
`/obs/instances/:id/command` route of the node it runs on. Server only: it reads
the node's `obs_command` key with a service-role client and
`TOKEN_ENCRYPTION_KEY`, and keeps it in memory only.

- `sendObsCommands(userId, commands)`: runs a batch and returns one result per
  command (`ok: false` with OBS's own error and `code` when OBS refused it,
  without a `code` when no answer came and OBS may still have done it). Throws
  `ObsNotRunningError` when the user has no running instance,
  `ObsRequestNotAllowedError` when the node doesn't know a request (an older
  node), and another error when the node can't be reached. At most
  `MAX_COMMANDS` per batch.
- `invalidateInstanceCache(userId)`: forgets where a user's OBS runs.

The node only accepts a short list of requests (scenes and their groups, showing a source,
the stream's status and stopping it). Used by the workflow engine.

Env: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and `TOKEN_ENCRYPTION_KEY`, all read
by `@repo/supabase`.
