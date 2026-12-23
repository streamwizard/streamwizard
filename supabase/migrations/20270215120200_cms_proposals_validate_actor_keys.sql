-- Step 2 of 3: checks the rows of cms_proposals against the two keys the last
-- migration added as NOT VALID. In its own migration, so the scan runs under
-- a lock that lets the table be read and written.
ALTER TABLE public.cms_proposals VALIDATE CONSTRAINT cms_proposals_created_by_account_fkey;
ALTER TABLE public.cms_proposals VALIDATE CONSTRAINT cms_proposals_decided_by_account_fkey;
