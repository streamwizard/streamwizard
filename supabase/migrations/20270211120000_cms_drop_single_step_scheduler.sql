-- CMS: the scheduler's single-step function goes.
--
-- A scheduled post goes live in two steps since 20261228100000:
-- cms_due_scheduled says what is due, rest-api runs the publish checks on it,
-- and cms_finish_scheduled puts it live or records why not. The function that
-- did both in one call stayed for the rest-api that was running while that
-- change was deployed. Nothing calls it any more.
DROP FUNCTION public.cms_claim_due_scheduled(integer);
