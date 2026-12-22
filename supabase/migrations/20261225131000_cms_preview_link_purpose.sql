-- Preview links get a purpose: `editor` for the ones the editor makes to show
-- a draft to the admin working on it, `share` for the ones an admin sends to
-- someone. Only shared links are listed, can have a label and keep when they
-- were last opened (a time, nothing about who opened them).
--
-- Links made before this, and by an admin app that doesn't know the column
-- yet, count as shared: they stay in the list, where they can be turned off.
-- The table is still service_role only, so the columns need no new grants.
ALTER TABLE public.cms_preview_tokens
  ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'share'
    CONSTRAINT cms_preview_tokens_purpose_check CHECK (purpose IN ('editor', 'share')),
  ADD COLUMN IF NOT EXISTS label text
    CONSTRAINT cms_preview_tokens_label_check CHECK (char_length(label) BETWEEN 1 AND 80),
  ADD COLUMN IF NOT EXISTS last_opened_at timestamptz;
