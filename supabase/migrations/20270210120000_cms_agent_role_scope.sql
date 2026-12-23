-- CMS: the agent role reads and writes what its two functions need, and no more.
--
-- cms_agent_insert_draft and cms_agent_propose run as the role cms_agent. The
-- role now reads only the draft it is adding in the same transaction, the
-- columns of a key that say whether it works, and the state of proposals. For
-- the version of the post a proposal is about it asks cms_post_version. What
-- it adds has to name a key and that key's owner, and stay within a size:
--
--   one text (a body, its plain copy, a table of contents)   4 MB
--   sections of one draft                                     100
--   each of the two texts of a proposal                       64 MB
--
-- That is far above what rest-api lets through, where a request is at most
-- 512 kB and a guide has at most 50 sections. 4 MB is also what one save in the
-- editor holds.
--
-- Both functions also check that they run as that role, and refuse to run at
-- all when they don't.

-- Keys ---------------------------------------------------------------------------
-- No hash and no public id. UPDATE (last_used_at) stays: holding a key takes it.
REVOKE SELECT ON public.cms_agent_keys FROM cms_agent;
GRANT SELECT (id, user_id, name, created_at, expires_at, revoked_at) ON public.cms_agent_keys TO cms_agent;
DROP POLICY cms_agent_uses_keys ON public.cms_agent_keys;
CREATE POLICY cms_agent_reads_keys ON public.cms_agent_keys FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_holds_keys ON public.cms_agent_keys FOR UPDATE TO cms_agent USING (true);

-- The count of writes: a write is counted at the time it happens, and only
-- counts from before the hour that is counted can go. Both with a minute to
-- spare, for a clock that is set while a write waits.
DROP POLICY cms_agent_counts_writes ON public.cms_agent_writes;
CREATE POLICY cms_agent_reads_writes ON public.cms_agent_writes FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_counts_writes ON public.cms_agent_writes FOR INSERT TO cms_agent WITH CHECK (
  written_at >= now() - interval '1 minute' AND written_at <= clock_timestamp() + interval '1 minute'
);
CREATE POLICY cms_agent_forgets_writes ON public.cms_agent_writes FOR DELETE TO cms_agent
  USING (written_at <= clock_timestamp() - interval '59 minutes');

-- Reading posts --------------------------------------------------------------------
-- Only the draft made in this transaction: the role can't set created_at, which
-- is when its transaction began. That is all cms_content_snapshot has to see.
DROP POLICY cms_agent_reads ON public.cms_content;
CREATE POLICY cms_agent_reads ON public.cms_content FOR SELECT TO cms_agent USING (created_at = now());
DROP POLICY cms_agent_reads ON public.cms_guide_sections;
CREATE POLICY cms_agent_reads ON public.cms_guide_sections FOR SELECT TO cms_agent USING (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.created_at = now())
);
DROP POLICY cms_agent_reads ON public.cms_content_authors;
CREATE POLICY cms_agent_reads ON public.cms_content_authors FOR SELECT TO cms_agent USING (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.created_at = now())
);
DROP POLICY cms_agent_reads ON public.cms_content_categories;
CREATE POLICY cms_agent_reads ON public.cms_content_categories FOR SELECT TO cms_agent USING (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.created_at = now())
);
DROP POLICY cms_agent_reads ON public.cms_content_tags;
CREATE POLICY cms_agent_reads ON public.cms_content_tags FOR SELECT TO cms_agent USING (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.created_at = now())
);
DROP POLICY cms_agent_reads ON public.cms_related_content;
CREATE POLICY cms_agent_reads ON public.cms_related_content FOR SELECT TO cms_agent USING (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.created_at = now())
);

-- Of a proposal the role reads what it counts and returns: not the text.
REVOKE SELECT ON public.cms_proposals FROM cms_agent;
GRANT SELECT (id, agent_key_id, status) ON public.cms_proposals TO cms_agent;

-- The version of the text of a post that isn't in the trash, or null. Runs with
-- its owner's rights, because the agent role can't read the post.
CREATE FUNCTION public.cms_post_version(p_content_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.content_version FROM public.cms_content c WHERE c.id = p_content_id AND c.deleted_at IS NULL;
$$;
REVOKE EXECUTE ON FUNCTION public.cms_post_version(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_post_version(uuid) TO cms_agent;

-- What the role adds -----------------------------------------------------------------
-- A draft belongs to one person, who has a key. greatest() skips nulls.
DROP POLICY cms_agent_adds_drafts ON public.cms_content;
CREATE POLICY cms_agent_adds_drafts ON public.cms_content FOR INSERT TO cms_agent WITH CHECK (
  status = 'draft' AND review_state = 'requested'
  AND publish_at IS NULL AND first_published_at IS NULL AND deleted_at IS NULL
  AND updated_by = created_by AND draft_saved_by = created_by
  AND EXISTS (SELECT 1 FROM public.cms_agent_keys k WHERE k.user_id = created_by)
  AND greatest(
    octet_length(body::text), octet_length(body_text), octet_length(toc::text), octet_length(prerequisites::text)
  ) <= 4 * 1024 * 1024
);
-- Sections and a version only for such a draft, made in the same transaction.
DROP POLICY cms_agent_adds_sections ON public.cms_guide_sections;
CREATE POLICY cms_agent_adds_sections ON public.cms_guide_sections FOR INSERT TO cms_agent WITH CHECK (
  position < 100
  AND greatest(octet_length(body::text), octet_length(body_text)) <= 4 * 1024 * 1024
  AND EXISTS (
    SELECT 1 FROM public.cms_content c
    WHERE c.id = content_id AND c.status = 'draft' AND c.review_state = 'requested' AND c.created_at = now()
  )
);
-- A version says which key made it, by that key's own name and owner.
DROP POLICY cms_agent_adds_versions ON public.cms_revisions;
CREATE POLICY cms_agent_adds_versions ON public.cms_revisions FOR INSERT TO cms_agent WITH CHECK (
  kind = 'manual'
  AND EXISTS (
    SELECT 1 FROM public.cms_agent_keys k WHERE k.id = agent_key_id AND k.name = agent_name AND k.user_id = created_by
  )
  AND EXISTS (
    SELECT 1 FROM public.cms_content c
    WHERE c.id = content_id AND c.status = 'draft' AND c.review_state = 'requested' AND c.created_at = now()
  )
);
-- So does a proposal, and its two texts are objects of a size a post can have.
DROP POLICY cms_agent_adds_proposals ON public.cms_proposals;
CREATE POLICY cms_agent_adds_proposals ON public.cms_proposals FOR INSERT TO cms_agent WITH CHECK (
  status = 'open' AND decided_by IS NULL
  AND jsonb_typeof(base) = 'object' AND jsonb_typeof(proposed) = 'object'
  AND greatest(octet_length(base::text), octet_length(proposed::text)) <= 64 * 1024 * 1024
  AND EXISTS (
    SELECT 1 FROM public.cms_agent_keys k WHERE k.id = agent_key_id AND k.name = agent_name AND k.user_id = created_by
  )
);

-- The functions ------------------------------------------------------------------------
-- As before, but it reads the columns the role may read. The row it returns
-- has no hash and no public id.
CREATE OR REPLACE FUNCTION public.cms_agent_begin_write(p_key_id uuid)
RETURNS public.cms_agent_keys
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  k public.cms_agent_keys;
  v_oldest timestamptz;
  v_count integer;
  -- now() is when the transaction began, which can be before a write this one waited for.
  v_now timestamptz;
BEGIN
  SELECT a.id, a.user_id, a.name, a.created_at, a.expires_at, a.revoked_at
    INTO k.id, k.user_id, k.name, k.created_at, k.expires_at, k.revoked_at
    FROM public.cms_agent_keys a WHERE a.id = p_key_id FOR NO KEY UPDATE;
  IF NOT FOUND OR NOT public.cms_agent_key_works(k) THEN
    RAISE EXCEPTION 'cms_agent_key_refused';
  END IF;
  v_now := clock_timestamp();
  DELETE FROM public.cms_agent_writes WHERE agent_key_id = k.id AND written_at <= v_now - interval '1 hour';
  SELECT count(*), min(written_at) INTO v_count, v_oldest FROM public.cms_agent_writes WHERE agent_key_id = k.id;
  IF v_count >= 60 THEN
    RAISE EXCEPTION 'cms_agent_too_many_writes'
      USING DETAIL = ceil(extract(epoch FROM v_oldest + interval '1 hour' - v_now))::integer::text;
  END IF;
  INSERT INTO public.cms_agent_writes (agent_key_id, written_at) VALUES (k.id, v_now);
  RETURN k;
END;
$$;

-- Runs as cms_agent, and only as cms_agent. Takes the fields one by one: any
-- other key in p_fields is ignored.
CREATE OR REPLACE FUNCTION public.cms_agent_insert_draft(p_key_id uuid, p_type text, p_fields jsonb, p_sections jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  k public.cms_agent_keys;
  f public.cms_content;
  v_id uuid;
BEGIN
  IF current_user <> 'cms_agent' THEN
    RAISE EXCEPTION 'cms_agent_role_required';
  END IF;
  k := public.cms_agent_begin_write(p_key_id);
  f := jsonb_populate_record(NULL::public.cms_content, p_fields);
  INSERT INTO public.cms_content (
    type, title, slug, excerpt, summary, body, body_text, toc, word_count, reading_time_minutes,
    seo_title, seo_description, difficulty, estimated_minutes, prerequisites,
    review_state, created_by, updated_by, draft_saved_at, draft_saved_by
  ) VALUES (
    p_type, f.title, f.slug, f.excerpt, f.summary, f.body, f.body_text, f.toc, f.word_count, f.reading_time_minutes,
    f.seo_title, f.seo_description, f.difficulty, f.estimated_minutes, f.prerequisites,
    'requested', k.user_id, k.user_id, now(), k.user_id
  ) RETURNING id INTO v_id;

  INSERT INTO public.cms_guide_sections (content_id, position, title, anchor, body, body_text)
  SELECT v_id, (s.n - 1)::smallint, s.value->>'title', s.value->>'anchor', s.value->'body', s.value->>'body_text'
  FROM jsonb_array_elements(p_sections) WITH ORDINALITY AS s(value, n)
  WHERE p_type = 'guide';

  INSERT INTO public.cms_revisions (content_id, kind, snapshot, created_by, agent_key_id, agent_name)
  VALUES (v_id, 'manual', public.cms_content_snapshot(v_id), k.user_id, k.id, k.name);
  RETURN v_id;
END;
$$;

-- Runs as cms_agent, and only as cms_agent. p_base is what rest-api read at
-- p_base_version: when the post has other text by now, the agent has to read
-- it again.
CREATE OR REPLACE FUNCTION public.cms_agent_propose(
  p_key_id uuid, p_content_id uuid, p_base_version integer, p_base jsonb, p_proposed jsonb, p_note text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  k public.cms_agent_keys;
  v_version integer;
  v_id uuid;
BEGIN
  IF current_user <> 'cms_agent' THEN
    RAISE EXCEPTION 'cms_agent_role_required';
  END IF;
  -- Holds the key, so two proposals at once can't both be the fiftieth.
  k := public.cms_agent_begin_write(p_key_id);
  IF (SELECT count(*) FROM public.cms_proposals WHERE agent_key_id = k.id AND status = 'open') >= 50 THEN
    RAISE EXCEPTION 'cms_agent_too_many_proposals';
  END IF;
  v_version := public.cms_post_version(p_content_id);
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'cms_not_found';
  END IF;
  IF v_version IS DISTINCT FROM p_base_version THEN
    RAISE EXCEPTION 'cms_conflict';
  END IF;
  INSERT INTO public.cms_proposals (content_id, agent_key_id, agent_name, created_by, base_version, base, proposed, note)
  VALUES (p_content_id, k.id, k.name, k.user_id, p_base_version, p_base, p_proposed, p_note)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
