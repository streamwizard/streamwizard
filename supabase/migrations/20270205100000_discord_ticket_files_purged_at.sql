-- When the copies of a ticket's images were deleted from storage.
--
-- The bot copies small images from a ticket into the bucket, under
-- discord-tickets/<guild id>/<ticket id>/. The 12-month purge deletes the
-- messages that list them, and the database can't reach the bucket, so
-- rest-api deletes that folder for every ticket whose transcript is purged and
-- stamps this column. A ticket it couldn't reach stays unstamped and is tried
-- again on the next run.
--
-- Null: the transcript isn't purged yet, or its files haven't been deleted yet.
ALTER TABLE public.discord_tickets
  ADD COLUMN IF NOT EXISTS transcript_files_purged_at timestamptz;

COMMENT ON COLUMN public.discord_tickets.transcript_files_purged_at IS 'When rest-api deleted the ticket''s image copies from storage, after the transcript purge; null until then';

-- The files go after the transcript, never before: an open ticket still shows them.
ALTER TABLE public.discord_tickets
  DROP CONSTRAINT IF EXISTS discord_tickets_files_purged_after_transcript_check;
ALTER TABLE public.discord_tickets
  ADD CONSTRAINT discord_tickets_files_purged_after_transcript_check
  CHECK (transcript_files_purged_at IS NULL OR transcript_purged_at IS NOT NULL);
