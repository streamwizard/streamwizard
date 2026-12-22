-- CMS: keys with which an admin's AI agent prepares drafts through rest-api.
--
-- A key belongs to one admin, is shown once and works for at most 90 days.
-- Only its sha256 is stored. `public_id` is the part of the key that isn't
-- secret: rest-api finds the row with it and then compares the hashes.
--
-- Whether a key works is decided in one place, cms_agent_key_works: it isn't
-- turned off, isn't past its end, and its owner is an admin right now. The
-- functions that write for an agent ask it again themselves.
CREATE TABLE public.cms_agent_keys (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  public_id text NOT NULL,
  key_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  CONSTRAINT cms_agent_keys_pkey PRIMARY KEY (id),
  CONSTRAINT cms_agent_keys_public_id_key UNIQUE (public_id),
  CONSTRAINT cms_agent_keys_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT cms_agent_keys_public_id_check CHECK (public_id ~ '^[0-9a-f]{12}$'),
  CONSTRAINT cms_agent_keys_key_hash_check CHECK (octet_length(key_hash) = 32),
  -- 90 days in hours: a day can have 23 or 25 of them in the session's time zone.
  CONSTRAINT cms_agent_keys_expires_at_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '2160 hours')
);
CREATE INDEX cms_agent_keys_user_id_idx ON public.cms_agent_keys (user_id);

-- Service role only: no policies on purpose.
ALTER TABLE public.cms_agent_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cms_agent_keys FROM anon, authenticated;

CREATE FUNCTION public.cms_agent_key_works(k public.cms_agent_keys)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT k.revoked_at IS NULL AND k.expires_at > now() AND public.check_user_role(k.user_id, 'admin');
$$;

-- The end is worked out here, on the clock that later checks it.
CREATE FUNCTION public.cms_create_agent_key(
  p_user_id uuid,
  p_name text,
  p_public_id text,
  p_key_hash bytea,
  p_days integer
)
RETURNS TABLE (id uuid, expires_at timestamptz)
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT public.check_user_role(p_user_id, 'admin') THEN
    RAISE EXCEPTION 'cms_invalid: only an admin can have an agent key';
  END IF;
  RETURN QUERY
    INSERT INTO public.cms_agent_keys AS k (user_id, name, public_id, key_hash, expires_at)
    VALUES (p_user_id, p_name, p_public_id, p_key_hash, now() + make_interval(hours => p_days * 24))
    RETURNING k.id, k.expires_at;
END;
$$;

-- What rest-api needs to check a key. A key that doesn't work comes back too,
-- so that every kind of wrong key takes the same steps and gets one answer.
CREATE FUNCTION public.cms_find_agent_key(p_public_id text)
RETURNS TABLE (id uuid, user_id uuid, name text, key_hash bytea, works boolean)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT k.id, k.user_id, k.name, k.key_hash, public.cms_agent_key_works(k)
  FROM public.cms_agent_keys k WHERE k.public_id = p_public_id;
$$;

REVOKE EXECUTE ON FUNCTION public.cms_agent_key_works(public.cms_agent_keys) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_create_agent_key(uuid, text, text, bytea, integer) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cms_find_agent_key(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cms_agent_key_works(public.cms_agent_keys) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_create_agent_key(uuid, text, text, bytea, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.cms_find_agent_key(text) TO service_role;
