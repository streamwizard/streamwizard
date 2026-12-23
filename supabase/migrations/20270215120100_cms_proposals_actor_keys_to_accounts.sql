-- cms_proposals: created_by and decided_by point at auth.users, like the actor
-- columns of every other CMS table. created_by is copied from
-- cms_agent_keys.user_id, which points there too. They pointed at
-- public.users, the profile row, so a proposal for, or a decision by, an
-- account without one was refused.
--
-- Three steps, so that no step holds a lock on auth.users and on public.users
-- at once (a sign-up writes both, in that order):
--   1. this file adds the new keys next to the old ones, NOT VALID;
--   2. the next one checks the rows that are there;
--   3. the one after drops the old keys and gives the new ones their names.
--
-- ON DELETE SET NULL as before: the proposal stays when the account goes.
-- public.users.id is itself a key into auth.users, so every row that passes
-- the old keys passes the new ones.
SET lock_timeout = '10s';

ALTER TABLE public.cms_proposals
  ADD CONSTRAINT cms_proposals_created_by_account_fkey
    FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE SET NULL NOT VALID,
  ADD CONSTRAINT cms_proposals_decided_by_account_fkey
    FOREIGN KEY (decided_by) REFERENCES auth.users (id) ON DELETE SET NULL NOT VALID;

RESET lock_timeout;
