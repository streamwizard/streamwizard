-- Step 3 of 3: the keys from cms_proposals to public.users go, and the keys to
-- auth.users take over their names.
--
-- Dropping a key locks the table it points at for a moment. public.users is
-- locked first: an account deletion takes the two tables in that order, so it
-- and this migration can't wait for each other. One DO block: all of it or
-- none.
SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.cms_proposals'::regclass AND conname = 'cms_proposals_created_by_account_fkey'
  ) THEN
    LOCK TABLE public.users IN ACCESS EXCLUSIVE MODE;
    ALTER TABLE public.cms_proposals
      DROP CONSTRAINT cms_proposals_created_by_fkey,
      DROP CONSTRAINT cms_proposals_decided_by_fkey;
    ALTER TABLE public.cms_proposals
      RENAME CONSTRAINT cms_proposals_created_by_account_fkey TO cms_proposals_created_by_fkey;
    ALTER TABLE public.cms_proposals
      RENAME CONSTRAINT cms_proposals_decided_by_account_fkey TO cms_proposals_decided_by_fkey;
  END IF;
END;
$$;

RESET lock_timeout;
