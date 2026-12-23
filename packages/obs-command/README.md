# @repo/obs-command

Runs obs-websocket requests on a user's own running Cloud OBS, through the
`/obs/instances/:id/command` route of the node it runs on. Server only: it reads
the node's `obs_command` key with a service-role client and
`TOKEN_ENCRYPTION_KEY`, and keeps it in memory only.

- `sendObsCommands(userId, commands, { deadlineMs })`: runs a batch and returns
  one result per command (`ok: false` with OBS's own error and `code` when OBS
  refused it, without a `code` when no answer came and OBS may still have done
  it). At most `MAX_COMMANDS` per batch.
- `deadlineMs` is the caller's: 7 s for the auto switcher, 10 s for a workflow
  step. Keep it above the node's own 5 s, so the node answers first. The node
  hears how much of it is left and runs nothing after that.
- It throws an `ObsCommandError` when the batch got no results, with a `reason`
  and `mayHaveRun`. `ObsNotRunningError` (the user has no running instance) and
  `ObsRequestNotAllowedError` (an older node doesn't know a request) are the two
  a caller usually handles itself.
- A batch is sent a second time only when it certainly didn't run and the user's
  OBS has moved to another instance. Never after a timeout.
- `resetInstanceCache()`: for tests. Where a user's OBS runs is kept for 30
  seconds, and forgotten when a batch fails.

The node only accepts a short list of requests (`OBS_REQUESTS` in
`@repo/obs-node-contract`). Used by the workflow engine and, for the auto
switcher, by rest-api.

Env: `SUPABASE_URL`, `SUPABASE_SECRET_KEY` and `TOKEN_ENCRYPTION_KEY`, all read
by `@repo/supabase`.
