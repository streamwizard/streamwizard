-- user_states: the 200-key cap counts new keys only, and the size limit is
-- measured on the value as stored, not on its compressed size.
--
-- 1. The cap ran for every INSERT, including the INSERT half of an upsert on a
--    key that already exists, so a user at 200 keys could no longer update any
--    of them (apply_user_state_op and the overlay state API both upsert). A
--    write to an existing key now passes; only a 201st key is refused.
-- 2. user_states_value_size compared pg_column_size(), the size after
--    compression, so the limit depended on how well a value compressed. It
--    now compares the length of the value's text. The app refuses a value
--    over 8192 bytes of JSON before it gets here; jsonb's text form puts a
--    space after every ':' and ',', which can add up to half again, so the
--    database allows 16384 bytes. user_state_definitions.reset_value, which
--    is copied into user_states on a reset, gets the same limit.

-- 1. The key cap ----------------------------------------------------------------------
-- From the body in 20260807140000_user_states.sql. Security invoker, as before:
-- the owner (RLS) and the service role both read every key of the row's user.
CREATE OR REPLACE FUNCTION public.enforce_user_state_key_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  -- An upsert of a key that already exists adds nothing.
  IF EXISTS (SELECT 1 FROM public.user_states WHERE user_id = NEW.user_id AND key = NEW.key) THEN
    RETURN NEW;
  END IF;

  -- One new key at a time per user, so the count below is exact.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('user_states:' || NEW.user_id::text, 0));

  SELECT count(*) INTO v_count FROM public.user_states WHERE user_id = NEW.user_id;

  IF v_count >= 200 THEN
    RAISE EXCEPTION 'user_states key limit reached (200)'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- 2. The value size ----------------------------------------------------------------------
-- NOT VALID: new and changed rows are checked from now on; rows already there
-- are not scanned at deploy time.
ALTER TABLE public.user_states
  DROP CONSTRAINT IF EXISTS user_states_value_size,
  ADD CONSTRAINT user_states_value_size
    CHECK (octet_length(value::text) <= 16384) NOT VALID;

ALTER TABLE public.user_state_definitions
  DROP CONSTRAINT IF EXISTS user_state_definitions_reset_value_size,
  ADD CONSTRAINT user_state_definitions_reset_value_size
    CHECK (octet_length(reset_value::text) <= 16384) NOT VALID;
