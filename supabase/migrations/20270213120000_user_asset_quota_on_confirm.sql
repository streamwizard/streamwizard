-- Media library: the quota holds from the reservation to the confirmed upload.
--
-- An upload reserves its bytes as a pending row (reserve_user_asset), and the
-- reservation counts towards the quota for a fixed window. Two things change:
--
--   - reserve_user_asset refuses input it cannot check: a missing user, id,
--     size, quota or cutoff, a size of zero or less, a negative quota. It also
--     runs with an empty search_path now, like the other definer functions.
--   - confirm_user_asset marks a pending upload ready. It takes the same
--     per-user lock as the reservation. A row whose reservation still counts
--     is confirmed as before. A row whose reservation has run out is checked
--     against the quota again, in the same step as the status change, and
--     stays pending when it no longer fits.
--
-- The quota is still worked out in TypeScript (plan limits) and passed in.
-- Both functions are for the service role only: they take any user id.

CREATE OR REPLACE FUNCTION public.reserve_user_asset(
  p_user_id uuid,
  p_id uuid,
  p_key text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint,
  p_kind text,
  p_quota_bytes bigint,
  p_reservation_cutoff timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  used bigint;
BEGIN
  IF p_user_id IS NULL OR p_id IS NULL OR p_size_bytes IS NULL
     OR p_quota_bytes IS NULL OR p_reservation_cutoff IS NULL THEN
    RAISE EXCEPTION 'reserve_user_asset: user, id, size, quota and cutoff are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_size_bytes <= 0 OR p_quota_bytes < 0 THEN
    RAISE EXCEPTION 'reserve_user_asset: size must be above zero and quota must not be negative'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('user_assets:' || p_user_id::text, 0));

  SELECT COALESCE((SELECT u.used_bytes FROM public.user_storage_usage u WHERE u.user_id = p_user_id), 0)
       + COALESCE((
           SELECT sum(a.size_bytes) FROM public.user_assets a
           WHERE a.user_id = p_user_id AND a.status = 'pending' AND a.created_at >= p_reservation_cutoff
         ), 0)
    INTO used;

  IF used + p_size_bytes > p_quota_bytes THEN
    RETURN false;
  END IF;

  INSERT INTO public.user_assets (id, user_id, key, file_name, mime_type, size_bytes, kind, status)
  VALUES (p_id, p_user_id, p_key, p_file_name, p_mime_type, p_size_bytes, p_kind, 'pending');

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_user_asset(uuid, uuid, text, text, text, bigint, text, bigint, timestamptz)
  TO service_role;

-- Returns 'ready' when the upload is confirmed (also when it already was),
-- 'no_room' when its reservation ran out and it no longer fits the quota, and
-- 'missing' when the user has no such row. Nothing is written for the last two.
CREATE OR REPLACE FUNCTION public.confirm_user_asset(
  p_user_id uuid,
  p_id uuid,
  p_quota_bytes bigint,
  p_reservation_cutoff timestamptz
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  asset record;
  used bigint;
BEGIN
  IF p_user_id IS NULL OR p_id IS NULL OR p_quota_bytes IS NULL OR p_reservation_cutoff IS NULL THEN
    RAISE EXCEPTION 'confirm_user_asset: user, id, quota and cutoff are required'
      USING ERRCODE = 'null_value_not_allowed';
  END IF;
  IF p_quota_bytes < 0 THEN
    RAISE EXCEPTION 'confirm_user_asset: quota must not be negative'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('user_assets:' || p_user_id::text, 0));

  SELECT a.status, a.size_bytes, a.created_at INTO asset
  FROM public.user_assets a
  WHERE a.id = p_id AND a.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF asset.status = 'ready' THEN
    RETURN 'ready';
  END IF;

  -- A reservation older than the cutoff is no longer part of anyone's sum, so
  -- its bytes are checked like a new upload: ready bytes, plus the
  -- reservations that still count, plus this file.
  IF asset.created_at < p_reservation_cutoff THEN
    SELECT COALESCE((SELECT u.used_bytes FROM public.user_storage_usage u WHERE u.user_id = p_user_id), 0)
         + COALESCE((
             SELECT sum(a.size_bytes) FROM public.user_assets a
             WHERE a.user_id = p_user_id AND a.status = 'pending' AND a.created_at >= p_reservation_cutoff
           ), 0)
      INTO used;

    IF used + asset.size_bytes > p_quota_bytes THEN
      RETURN 'no_room';
    END IF;
  END IF;

  UPDATE public.user_assets a SET status = 'ready'
  WHERE a.id = p_id AND a.user_id = p_user_id;

  RETURN 'ready';
END;
$$;

ALTER FUNCTION public.confirm_user_asset(uuid, uuid, bigint, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_user_asset(uuid, uuid, bigint, timestamptz)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_user_asset(uuid, uuid, bigint, timestamptz)
  TO service_role;
