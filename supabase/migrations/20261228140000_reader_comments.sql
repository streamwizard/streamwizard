-- Reader comments on blog posts and guides (SW-708).
--
-- What readers of streamwizard.org write under a post. Not to be confused with
-- cms_comments, the notes admins leave each other on a draft.
--
--   reader_comment_posts    the posts whose comments are open. A row is an
--                           admin's choice; no row means closed. The old
--                           cms_content.comments_enabled is true for every post
--                           nobody ever chose anything for, so it opens nothing.
--   reader_comments         the comments.
--   reader_commenters       one row per person who commented or reported: do we
--                           know them already, are they blocked, how much did
--                           they post lately. Every write by or about a person
--                           locks this row first, so two at once can't both pass.
--   reader_comment_reports  who reported what, once per person per comment.
--
-- No browser role gets a grant on any of these tables. Readers go through the
-- functions in 20261228150000, web-admin through those in 20261228160000.
--
-- Everything hangs off public.users, so it goes with the account
-- (delete_user_data) whichever way the account is deleted.

-- Text without the characters nobody sees: control characters except tab and
-- line break, soft hyphens, zero-width characters, the ones that turn the
-- reading direction around, blank letters and tag characters. The two joiners
-- (U+200C, U+200D) stay, because Persian, Hindi and many emoji need them.
CREATE FUNCTION public.strip_hidden_characters(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.regexp_replace(
    p_text,
    E'[\\u0001-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u00AD\\u034F\\u061C\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180F\\u200B\\u200E\\u200F\\u2028-\\u202E\\u2060-\\u206F\\u2800\\u3164\\uFEFF\\uFFA0\\uFFF0-\\uFFFB\\U000E0000-\\U000E0FFF]',
    '', 'g'
  );
$$;

CREATE TABLE public.reader_comment_posts (
  content_id uuid NOT NULL,
  opened_by uuid,
  opened_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reader_comment_posts_pkey PRIMARY KEY (content_id),
  CONSTRAINT reader_comment_posts_content_id_fkey FOREIGN KEY (content_id) REFERENCES public.cms_content(id) ON DELETE CASCADE,
  CONSTRAINT reader_comment_posts_opened_by_fkey FOREIGN KEY (opened_by) REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX reader_comment_posts_opened_by_idx ON public.reader_comment_posts (opened_by);

CREATE TABLE public.reader_commenters (
  user_id uuid NOT NULL,
  -- Since when their comments show right away. Set when an admin approves one,
  -- cleared when an admin hides or deletes one, or blocks them.
  trusted_at timestamptz,
  blocked_at timestamptz,
  blocked_by uuid,
  -- When they posted in the last 24 hours. Kept here and not counted from
  -- reader_comments, where deleting a comment would lower the count.
  recent_posts timestamptz[] NOT NULL DEFAULT '{}',
  CONSTRAINT reader_commenters_pkey PRIMARY KEY (user_id),
  CONSTRAINT reader_commenters_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE,
  CONSTRAINT reader_commenters_blocked_by_fkey FOREIGN KEY (blocked_by) REFERENCES public.users(id) ON DELETE SET NULL,
  CONSTRAINT reader_commenters_blocked_check CHECK (blocked_at IS NULL OR trusted_at IS NULL)
);
CREATE INDEX reader_commenters_blocked_by_idx ON public.reader_commenters (blocked_by);
CREATE INDEX reader_commenters_blocked_at_idx ON public.reader_commenters (blocked_at) WHERE blocked_at IS NOT NULL;

CREATE TABLE public.reader_comments (
  -- Made by the browser, the same one when it tries again: that keeps a
  -- comment from being posted twice.
  id uuid NOT NULL,
  content_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- Plain text. There is no editing: what an admin approved is what stays up.
  body text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  moderated_by uuid,
  moderated_at timestamptz,
  CONSTRAINT reader_comments_pkey PRIMARY KEY (id),
  CONSTRAINT reader_comments_content_id_fkey FOREIGN KEY (content_id) REFERENCES public.cms_content(id) ON DELETE CASCADE,
  CONSTRAINT reader_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.reader_commenters(user_id) ON DELETE CASCADE,
  CONSTRAINT reader_comments_moderated_by_fkey FOREIGN KEY (moderated_by) REFERENCES public.users(id) ON DELETE SET NULL,
  CONSTRAINT reader_comments_status_check CHECK (status IN ('waiting', 'visible', 'hidden')),
  CONSTRAINT reader_comments_body_length_check CHECK (char_length(body) <= 1000),
  CONSTRAINT reader_comments_body_lines_check CHECK (body !~ '\n{3}' AND body !~ '(\n[^\n]*){31}'),
  CONSTRAINT reader_comments_body_text_check CHECK (
    body = public.strip_hidden_characters(body)
    AND body = btrim(body, E' \t\n')
    -- Something to read, not only joiners and other blanks.
    AND body ~ E'[^\\s\\u00A0\\u2000-\\u200D\\u202F\\u205F\\u3000\\uFE00-\\uFE0F]'
  )
);
CREATE INDEX reader_comments_content_id_created_at_idx ON public.reader_comments (content_id, created_at DESC, id);
CREATE INDEX reader_comments_user_id_idx ON public.reader_comments (user_id);
CREATE INDEX reader_comments_moderated_by_idx ON public.reader_comments (moderated_by);
CREATE INDEX reader_comments_status_created_at_idx ON public.reader_comments (status, created_at);

CREATE TABLE public.reader_comment_reports (
  comment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- When an admin dealt with it. null = still open.
  handled_at timestamptz,
  CONSTRAINT reader_comment_reports_pkey PRIMARY KEY (comment_id, user_id),
  CONSTRAINT reader_comment_reports_comment_id_fkey FOREIGN KEY (comment_id) REFERENCES public.reader_comments(id) ON DELETE CASCADE,
  CONSTRAINT reader_comment_reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.reader_commenters(user_id) ON DELETE CASCADE
);
CREATE INDEX reader_comment_reports_user_id_idx ON public.reader_comment_reports (user_id, created_at);
CREATE INDEX reader_comment_reports_open_idx ON public.reader_comment_reports (comment_id) WHERE handled_at IS NULL;

-- Service role only: RLS on, no policies, nothing for the browser roles.
ALTER TABLE public.reader_comment_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reader_commenters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reader_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reader_comment_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reader_comment_posts, public.reader_commenters, public.reader_comments, public.reader_comment_reports
  FROM anon, authenticated;
GRANT ALL ON public.reader_comment_posts, public.reader_commenters, public.reader_comments, public.reader_comment_reports
  TO service_role;
REVOKE EXECUTE ON FUNCTION public.strip_hidden_characters(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.strip_hidden_characters(text) TO service_role;
