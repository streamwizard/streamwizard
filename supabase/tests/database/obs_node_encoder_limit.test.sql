-- A new OBS node gets an encoder limit without anyone setting it, and a node
-- with a card that has no cap can still go without one (20270223110000).
-- Run: supabase test db --local
-- Everything happens inside one transaction that is rolled back.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(2);

INSERT INTO public.obs_nodes (name, max_instances) VALUES ('encoder-default-test', 10);
INSERT INTO public.obs_nodes (name, max_instances, max_encoder_sessions) VALUES ('encoder-none-test', 10, NULL);

SELECT is(
  (SELECT max_encoder_sessions FROM public.obs_nodes WHERE name = 'encoder-default-test'), 8,
  'a new node starts with 8 encoder sessions');
SELECT is(
  (SELECT max_encoder_sessions FROM public.obs_nodes WHERE name = 'encoder-none-test'), NULL,
  'a node can be registered without a limit');

SELECT * FROM finish();
ROLLBACK;
