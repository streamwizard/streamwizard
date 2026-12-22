-- CMS: an AI agent adds drafts, and can do nothing else.
--
-- What an agent writes is written by the role cms_agent, which owns the
-- functions below. The role may add a post, its sections and its first
-- version. It has no right to change or delete a post, nor to set the columns
-- that decide where and when one shows (status, publish_at, slug redirects,
-- noindex, comments and so on), and none at all on the published copy. Its
-- row-level security policies only take a draft that waits for a read. So a
-- mistake in a function, or in rest-api, still can't put anything on the site.

-- Roles belong to the whole server, not to one database.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cms_agent') THEN
    CREATE ROLE cms_agent NOLOGIN;
  END IF;
END;
$$;
-- Only a member can hand functions to a role. By name, because some Supabase
-- versions of Postgres can't handle CURRENT_USER here (supabase/postgres 2348).
GRANT cms_agent TO postgres;
GRANT USAGE ON SCHEMA public TO cms_agent;

-- Which agent made a version. The name stays when the key is gone.
ALTER TABLE public.cms_revisions
  ADD COLUMN agent_key_id uuid REFERENCES public.cms_agent_keys(id) ON DELETE SET NULL,
  ADD COLUMN agent_name text;
CREATE INDEX cms_revisions_agent_key_id_idx ON public.cms_revisions (agent_key_id) WHERE agent_key_id IS NOT NULL;

-- One row per write in the last hour, for the limit.
CREATE TABLE public.cms_agent_writes (
  id bigint GENERATED ALWAYS AS IDENTITY,
  agent_key_id uuid NOT NULL REFERENCES public.cms_agent_keys(id) ON DELETE CASCADE,
  written_at timestamptz NOT NULL,
  CONSTRAINT cms_agent_writes_pkey PRIMARY KEY (id)
);
CREATE INDEX cms_agent_writes_key_idx ON public.cms_agent_writes (agent_key_id, written_at);
ALTER TABLE public.cms_agent_writes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_agent_writes FROM anon, authenticated;

-- What the role may do -----------------------------------------------------------
GRANT SELECT, UPDATE (last_used_at) ON public.cms_agent_keys TO cms_agent;
GRANT SELECT, INSERT, DELETE ON public.cms_agent_writes TO cms_agent;
-- Reading is for cms_content_snapshot, which writes down a whole version.
GRANT SELECT ON public.cms_content, public.cms_guide_sections, public.cms_content_authors,
  public.cms_content_categories, public.cms_content_tags, public.cms_related_content TO cms_agent;
GRANT INSERT (
  type, title, slug, excerpt, summary, body, body_text, toc, word_count, reading_time_minutes,
  seo_title, seo_description, difficulty, estimated_minutes, prerequisites,
  review_state, created_by, updated_by, draft_saved_at, draft_saved_by
) ON public.cms_content TO cms_agent;
GRANT INSERT (content_id, position, title, anchor, body, body_text) ON public.cms_guide_sections TO cms_agent;
GRANT INSERT (content_id, kind, snapshot, created_by, agent_key_id, agent_name) ON public.cms_revisions TO cms_agent;
GRANT EXECUTE ON FUNCTION public.cms_agent_key_works(public.cms_agent_keys), public.check_user_role(uuid, text),
  public.cms_content_snapshot(uuid), public.cms_asset_id_array(jsonb), public.cms_jsonb_asset_ids(jsonb),
  public.cms_is_valid_slug(text) TO cms_agent;

CREATE POLICY cms_agent_uses_keys ON public.cms_agent_keys TO cms_agent USING (true);
CREATE POLICY cms_agent_counts_writes ON public.cms_agent_writes TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_content FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_guide_sections FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_content_authors FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_content_categories FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_content_tags FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_reads ON public.cms_related_content FOR SELECT TO cms_agent USING (true);
CREATE POLICY cms_agent_adds_drafts ON public.cms_content FOR INSERT TO cms_agent WITH CHECK (
  status = 'draft' AND review_state = 'requested'
  AND publish_at IS NULL AND first_published_at IS NULL AND deleted_at IS NULL
);
-- Sections and a version only for a post made in the same transaction: the
-- role can't set created_at, which is when its transaction began.
CREATE POLICY cms_agent_adds_sections ON public.cms_guide_sections FOR INSERT TO cms_agent WITH CHECK (
  EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.status = 'draft' AND c.created_at = now())
);
CREATE POLICY cms_agent_adds_versions ON public.cms_revisions FOR INSERT TO cms_agent WITH CHECK (
  agent_name IS NOT NULL
  AND EXISTS (SELECT 1 FROM public.cms_content c WHERE c.id = content_id AND c.status = 'draft' AND c.created_at = now())
);

-- Every write of an agent starts here. The lock on the key makes two writes at
-- once count one after the other, and a key that is turned off meanwhile stops
-- the one that waited. NO KEY: a version that names the key needn't wait for it.
CREATE FUNCTION public.cms_agent_begin_write(p_key_id uuid)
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
  SELECT * INTO k FROM public.cms_agent_keys WHERE id = p_key_id FOR NO KEY UPDATE;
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

-- Runs as cms_agent. Takes the fields one by one: any other key in p_fields is ignored.
CREATE FUNCTION public.cms_agent_insert_draft(p_key_id uuid, p_type text, p_fields jsonb, p_sections jsonb)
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

-- What rest-api calls: the draft, and the message that one waits for a read.
CREATE FUNCTION public.cms_agent_create_draft(p_key_id uuid, p_type text, p_fields jsonb, p_sections jsonb)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_id uuid := public.cms_agent_insert_draft(p_key_id, p_type, p_fields, p_sections);
  k public.cms_agent_keys;
BEGIN
  SELECT * INTO k FROM public.cms_agent_keys WHERE id = p_key_id;
  PERFORM public.cms_emit_content_event(
    'content.review_changed', v_id, k.user_id, jsonb_build_object('state', 'requested', 'agent_name', k.name)
  );
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_agent_begin_write(uuid) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_agent_insert_draft(uuid, text, jsonb, jsonb) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_agent_create_draft(uuid, text, jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_agent_begin_write(uuid) TO cms_agent;
GRANT EXECUTE ON FUNCTION public.cms_agent_insert_draft(uuid, text, jsonb, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_agent_create_draft(uuid, text, jsonb, jsonb) TO service_role;

-- Handing over a function takes the right to create in its schema, only for the moment itself.
GRANT CREATE ON SCHEMA public TO cms_agent;
ALTER FUNCTION public.cms_agent_insert_draft(uuid, text, jsonb, jsonb) OWNER TO cms_agent;
REVOKE CREATE ON SCHEMA public FROM cms_agent;
