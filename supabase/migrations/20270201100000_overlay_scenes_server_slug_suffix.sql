-- An overlay URL is `<overlay host>/<slug>`, and the 16 random characters at
-- the end of the slug are what make it unguessable. The dashboard creates
-- scenes with the owner's own client, so the slug arrives in the insert. The
-- database now draws those 16 characters itself for every scene an owner
-- creates and keeps only the readable name in front of them. The app reads the
-- slug back from the inserted row, as it already does.
--
-- An overlay URL that was reset or deleted therefore stays retired: a new
-- scene always gets a suffix nobody has seen before.
--
-- Service-role writes are unchanged: resetting an overlay URL still sets the
-- slug the dashboard's server action generated.

CREATE OR REPLACE FUNCTION public.overlay_scenes_check_new_slug()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  alphabet CONSTANT text := 'abcdefghijklmnopqrstuvwxyz0123456789';
  suffix text := '';
  bytes bytea;
  b integer;
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.slug !~ '-[a-z0-9]{16}$' THEN
      RAISE EXCEPTION 'overlay slug must end in a 16-character random suffix'
        USING ERRCODE = 'check_violation';
    END IF;

    -- 16 characters from a 36-letter alphabet, about 82 bits, the same as
    -- generateSlug() in the app. 252 is 7 * 36: a byte at or above it would
    -- make the first four letters more likely, so it is skipped.
    WHILE length(suffix) < 16 LOOP
      bytes := extensions.gen_random_bytes(32);
      FOR i IN 0..31 LOOP
        b := get_byte(bytes, i);
        IF b < 252 AND length(suffix) < 16 THEN
          suffix := suffix || substr(alphabet, (b % 36) + 1, 1);
        END IF;
      END LOOP;
    END LOOP;

    NEW.slug := left(NEW.slug, length(NEW.slug) - 16) || suffix;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.overlay_scenes_check_new_slug() IS
  'Before insert on overlay_scenes: a scene created by its owner keeps the name part of its slug and gets its 16-character random suffix from the database.';

REVOKE ALL ON FUNCTION public.overlay_scenes_check_new_slug() FROM PUBLIC, anon, authenticated;
