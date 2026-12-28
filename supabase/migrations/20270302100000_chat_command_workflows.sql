-- A command can start a workflow, instead of or next to giving an answer.
--
-- "workflow_id" is empty with "starts_workflow" on after the workflow was
-- deleted: the command stays, does nothing, and the dashboard asks for another.

SET lock_timeout = '10s';

-- For the foreign key below: a command only starts a workflow of the same streamer.
ALTER TABLE public.workflows
  ADD CONSTRAINT workflows_id_user_id_key UNIQUE (id, user_id);

ALTER TABLE public.chat_commands
  ADD COLUMN starts_workflow boolean NOT NULL DEFAULT false,
  ADD COLUMN workflow_id uuid,
  ADD CONSTRAINT chat_commands_workflow_fkey
    FOREIGN KEY (workflow_id, user_id) REFERENCES public.workflows (id, user_id)
    ON DELETE SET NULL (workflow_id),
  -- A default command does what it always does.
  ADD CONSTRAINT chat_commands_workflow_check
    CHECK (CASE WHEN starts_workflow THEN builtin IS NULL ELSE workflow_id IS NULL END),
  DROP CONSTRAINT chat_commands_says_something,
  ADD CONSTRAINT chat_commands_does_something
    CHECK (builtin IS NOT NULL OR answer IS NOT NULL OR starts_workflow);

CREATE INDEX chat_commands_workflow_id_idx ON public.chat_commands (workflow_id) WHERE workflow_id IS NOT NULL;

COMMENT ON COLUMN public.chat_commands.workflow_id IS
  'The workflow it starts, with the trigger "Someone uses my command".';
