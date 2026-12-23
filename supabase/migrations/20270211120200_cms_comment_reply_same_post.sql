-- CMS: a reply between admins is on the same post as the comment it answers.
--
-- cms_comments.parent_id pointed at any comment. web-admin only ever sends a
-- parent from the same post (it looks the parent up by post first); now the
-- table says so too, with a foreign key over (parent_id, content_id). A post
-- that is deleted for good takes its comments along, and every reply to them
-- is on that post, so nothing on another post can be left pointing at them.

-- A reply that names a comment of another post becomes a comment of its own on
-- the post it is on, where it can be read. None is expected.
UPDATE public.cms_comments c
SET parent_id = NULL
FROM public.cms_comments p
WHERE p.id = c.parent_id AND p.content_id <> c.content_id;

-- On delete nothing changes: a comment with replies is not deleted by itself
-- (cms_delete_comment empties it and keeps the row), and a post takes the whole
-- thread in one go.
ALTER TABLE public.cms_comments
  ADD CONSTRAINT cms_comments_id_content_id_key UNIQUE USING INDEX cms_comments_id_content_id_key,
  DROP CONSTRAINT cms_comments_parent_id_fkey,
  ADD CONSTRAINT cms_comments_parent_id_fkey
    FOREIGN KEY (parent_id, content_id) REFERENCES public.cms_comments (id, content_id);
