-- SW-535: rules the apps checked with a read before a write now live in the
-- database, so two requests at once can't both pass the check.
--
-- Each table below is small. Indexes are built in place (CONCURRENTLY can't
-- run inside a migration's transaction), and lock_timeout makes a busy table
-- fail the migration within seconds instead of queueing behind traffic.
-- Duplicates are removed first where one row is clearly redundant; where
-- picking a survivor would be a guess, the migration stops and says so.

SET lock_timeout = '5s';

-- ── commands: one row per (channel, default command) ─────────────────────────
-- Keep the newest row of a duplicate set: it is the last toggle the user made.
DELETE FROM public.commands c
USING public.commands newer
WHERE c.default_command_id IS NOT NULL
  AND newer.channel_id = c.channel_id
  AND newer.default_command_id = c.default_command_id
  AND (newer.created_at, newer.id) > (c.created_at, c.id);

-- Not partial, so PostgREST upserts can target it. Custom-command rows have a
-- NULL default_command_id and NULLs never collide.
CREATE UNIQUE INDEX IF NOT EXISTS commands_channel_id_default_command_id_key
  ON public.commands (channel_id, default_command_id);

-- ── user_roles: a role is held once ──────────────────────────────────────────
-- Removing a duplicate is not a revoke: keep on_user_roles_change quiet.
SELECT set_config('streamwizard.suppress_role_event', 'on', true);
DELETE FROM public.user_roles r
USING public.user_roles older
WHERE older.user_id = r.user_id
  AND older.role = r.role
  AND (older.created_at, older.id) < (r.created_at, r.id);

CREATE UNIQUE INDEX IF NOT EXISTS user_roles_user_id_role_key
  ON public.user_roles (user_id, role);

-- ── discord_live_posts: one post per stream ──────────────────────────────────
-- rest-api claims the row before it posts (message_id NULL until Discord
-- answers), so a second stream.online for the same stream finds the claim.
DELETE FROM public.discord_live_posts p
USING public.discord_live_posts newer
WHERE p.stream_id IS NOT NULL
  AND newer.broadcaster_id = p.broadcaster_id
  AND newer.stream_id = p.stream_id
  AND (newer.posted_at, newer.id) > (p.posted_at, p.id);

ALTER TABLE public.discord_live_posts ALTER COLUMN message_id DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS discord_live_posts_broadcaster_id_stream_id_key
  ON public.discord_live_posts (broadcaster_id, stream_id);

-- ── clip folders ─────────────────────────────────────────────────────────────
-- A row with a folder but no owner gets the folder's owner. One without a
-- folder means nothing; one pointing at a clip that is gone is dead.
UPDATE public.clip_folder_junction j
SET user_id = f.user_id
FROM public.clip_folders f
WHERE j.user_id IS NULL AND f.id = j.folder_id;

DELETE FROM public.clip_folder_junction
WHERE folder_id IS NULL OR user_id IS NULL
   OR NOT EXISTS (SELECT 1 FROM public.clips c WHERE c.twitch_clip_id = clip_folder_junction.clip_id);

ALTER TABLE public.clip_folder_junction
  ALTER COLUMN folder_id SET NOT NULL,
  ALTER COLUMN user_id SET NOT NULL;

ALTER TABLE public.clip_folder_junction
  DROP CONSTRAINT IF EXISTS clip_folder_junction_clip_id_fkey;
ALTER TABLE public.clip_folder_junction
  ADD CONSTRAINT clip_folder_junction_clip_id_fkey
  FOREIGN KEY (clip_id) REFERENCES public.clips (twitch_clip_id) ON DELETE CASCADE NOT VALID;
ALTER TABLE public.clip_folder_junction VALIDATE CONSTRAINT clip_folder_junction_clip_id_fkey;

DO $$
DECLARE
  v_count int;
BEGIN
  SELECT count(*) INTO v_count FROM (
    SELECT 1 FROM public.clip_folders GROUP BY user_id, href HAVING count(*) > 1
  ) d;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'SW-535: % (user_id, href) pair(s) in clip_folders are duplicated; rename or merge those folders before this migration', v_count;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS clip_folders_user_id_href_key
  ON public.clip_folders (user_id, href);

-- Renames a folder and moves every descendant's href in one transaction.
-- The caller passes the folder's own href segment (encodeURIComponent of the
-- name, as on create); the parent's href is read here under a lock, so a
-- parent renamed at the same time can't leave this folder on its old path.
-- Security invoker: RLS keeps it to the caller's own folders.
DROP FUNCTION IF EXISTS public.rename_clip_folder (uuid, uuid, text, text);
CREATE FUNCTION public.rename_clip_folder (p_folder_id uuid, p_user_id uuid, p_name text, p_segment text)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old_href text;
  v_parent_id uuid;
  v_parent_href text;
  p_href text;
BEGIN
  SELECT href, parent_folder_id INTO v_old_href, v_parent_id
  FROM public.clip_folders
  WHERE id = p_folder_id AND user_id = p_user_id
  FOR UPDATE;

  IF v_old_href IS NULL THEN
    RAISE EXCEPTION 'clip folder not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_parent_id IS NOT NULL THEN
    SELECT href INTO v_parent_href FROM public.clip_folders WHERE id = v_parent_id FOR SHARE;
  END IF;
  p_href := CASE WHEN v_parent_href IS NULL THEN p_segment ELSE v_parent_href || '/' || p_segment END;

  UPDATE public.clip_folders
  SET name = p_name, href = p_href
  WHERE id = p_folder_id AND user_id = p_user_id;

  IF v_old_href <> p_href THEN
    -- left() is an exact prefix match; LIKE would treat % and _ in encoded
    -- names as wildcards.
    UPDATE public.clip_folders
    SET href = p_href || substr(href, length(v_old_href) + 1)
    WHERE user_id = p_user_id
      AND left(href, length(v_old_href) + 1) = v_old_href || '/';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rename_clip_folder (uuid, uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rename_clip_folder (uuid, uuid, text, text) TO authenticated, service_role;

-- ── ingest_stream_keys: count against the plan, both keys in one go ─────────
-- The stream key and the output key OBS pulls with are created together or
-- not at all. The per-user lock makes the count and the insert one step.
-- The limit is the highest limits.max_stream_keys of the user's plans that may
-- start things (active or trialing, period not over); 1 when none sets it.
CREATE OR REPLACE FUNCTION public.create_ingest_key (p_user_id uuid, p_label text, p_stream_key text, p_output_key text)
RETURNS public.ingest_stream_keys
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_max int;
  v_count int;
  v_key public.ingest_stream_keys;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ingest_stream_keys:' || p_user_id::text, 0));

  SELECT coalesce(max((p.limits ->> 'max_stream_keys')::int), 1) INTO v_max
  FROM public.user_subscriptions s
  JOIN public.plans p ON p.id = s.plan_id
  WHERE s.user_id = p_user_id
    AND s.status IN ('active', 'trialing')
    AND (s.current_period_end IS NULL OR s.current_period_end > now())
    AND jsonb_typeof(p.limits -> 'max_stream_keys') = 'number';

  SELECT count(*) INTO v_count FROM public.ingest_stream_keys WHERE user_id = p_user_id;
  IF v_count >= v_max THEN
    RAISE EXCEPTION 'stream_key_limit' USING ERRCODE = 'P0001', DETAIL = format('%s of %s', v_count, v_max);
  END IF;

  INSERT INTO public.ingest_stream_keys (user_id, stream_key, label)
  VALUES (p_user_id, p_stream_key, p_label)
  RETURNING * INTO v_key;

  -- No label: the column has a default here and is dropped on the Live tree.
  INSERT INTO public.ingest_output_keys (user_id, key_id, output_key)
  VALUES (p_user_id, v_key.id, p_output_key);

  RETURN v_key;
END;
$$;

-- Service role only, like the tables it writes (20261028130900).
REVOKE ALL ON FUNCTION public.create_ingest_key (uuid, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_ingest_key (uuid, text, text, text) TO service_role;

-- ── user_subscriptions: one live plan per product ────────────────────────────
-- The product lives on plans, so a partial unique index can't express this;
-- a trigger with a per-user lock does. Live = not canceled or inactive, the
-- same set web-admin cancels before a grant.
DO $$
DECLARE
  v_count int;
BEGIN
  SELECT count(*) INTO v_count FROM (
    SELECT 1
    FROM public.user_subscriptions s
    JOIN public.plans p ON p.id = s.plan_id
    WHERE s.status IN ('active', 'trialing', 'past_due')
    GROUP BY s.user_id, p.product_id
    HAVING count(*) > 1
  ) d;
  IF v_count > 0 THEN
    RAISE EXCEPTION 'SW-535: % user(s) hold more than one live plan for a product; cancel the extra subscriptions before this migration', v_count;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_one_live_subscription_per_product ()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status NOT IN ('active', 'trialing', 'past_due') THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('user_subscriptions:' || NEW.user_id::text, 0));

  IF EXISTS (
    SELECT 1
    FROM public.user_subscriptions s
    JOIN public.plans p ON p.id = s.plan_id
    WHERE s.user_id = NEW.user_id
      AND s.id <> NEW.id
      AND s.status IN ('active', 'trialing', 'past_due')
      AND p.product_id = (SELECT product_id FROM public.plans WHERE id = NEW.plan_id)
  ) THEN
    RAISE EXCEPTION 'user already holds a live plan for this product'
      USING ERRCODE = '23505', CONSTRAINT = 'user_subscriptions_one_live_per_product';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_one_live_subscription_per_product () FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS user_subscriptions_one_live_per_product ON public.user_subscriptions;
CREATE TRIGGER user_subscriptions_one_live_per_product
  BEFORE INSERT OR UPDATE OF status, plan_id, user_id ON public.user_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_one_live_subscription_per_product();

-- ── obs_instances: node capacity and the plan's instance cap ────────────────
-- Locking the node row serialises launches on one node; the per-user lock
-- serialises one user's launches across nodes. Only inserts are checked: a
-- status the node reports for a container that already exists is a fact,
-- not a request. The user cap is the plan's limits.max_instances (1 when the
-- instance has no plan or the plan doesn't set it).
CREATE OR REPLACE FUNCTION public.enforce_obs_instance_capacity ()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_node_max int;
  v_user_max int;
BEGIN
  IF NEW.status NOT IN ('creating', 'running') THEN
    RETURN NEW;
  END IF;

  SELECT max_instances INTO v_node_max FROM public.obs_nodes WHERE id = NEW.node_id FOR UPDATE;
  IF (SELECT count(*) FROM public.obs_instances
      WHERE node_id = NEW.node_id AND status IN ('creating', 'running')) >= coalesce(v_node_max, 0) THEN
    RAISE EXCEPTION 'obs node is full' USING ERRCODE = 'P0001', HINT = 'obs_node_full';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('obs_instances:' || NEW.user_id::text, 0));
  SELECT CASE WHEN jsonb_typeof(p.limits -> 'max_instances') = 'number'
              THEN (p.limits ->> 'max_instances')::int END
  INTO v_user_max
  FROM public.user_subscriptions s
  JOIN public.plans p ON p.id = s.plan_id
  WHERE s.id = NEW.subscription_id;

  IF (SELECT count(*) FROM public.obs_instances
      WHERE user_id = NEW.user_id AND status IN ('creating', 'running')) >= coalesce(v_user_max, 1) THEN
    RAISE EXCEPTION 'plan instance limit reached' USING ERRCODE = 'P0001', HINT = 'obs_instance_limit';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_obs_instance_capacity () FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS obs_instances_capacity ON public.obs_instances;
CREATE TRIGGER obs_instances_capacity
  BEFORE INSERT ON public.obs_instances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_obs_instance_capacity();

RESET lock_timeout;
