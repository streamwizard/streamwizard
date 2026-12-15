-- ============================================================
-- StreamWizard — Local Development Seed
-- Runs automatically after migrations on: supabase db reset
-- ============================================================

-- Users are created automatically on first Twitch OAuth login.
-- Only global, non-user-bound data is seeded here.

-- ── Default Chat Commands ─────────────────────────────────────
INSERT INTO public.default_chat_commands (command, message, action) VALUES
  ('!discord',   'Join our Discord: https://discord.streamwizard.org', 'none'),
  ('!commands',  'Check out all available commands at streamwizard.org/commands', 'none'),
  ('!clip',      'Clip created! Check the clips section on your dashboard.', 'none'),
  ('!uptime',    'The stream has been live for {uptime}.', 'none'),
  ('!followage', '{user} has been following for {followage}.', 'none')
ON CONFLICT DO NOTHING;

-- ── Stripe sandbox catalog ───────────────────────────────────
-- Test-mode product and price ids from the StreamWizard Stripe sandbox, so
-- local checkout works. Placeholder prices. Staging and production get their
-- own ids.
UPDATE public.plans SET stripe_product_id = 'prod_VoaLiX3i6BpXXo' WHERE id = 'cloud_obs_720p_30';
UPDATE public.plans SET stripe_product_id = 'prod_VoaL4VmGjNhKx1' WHERE id = 'cloud_obs_1080p_30';
UPDATE public.plans SET stripe_product_id = 'prod_VoaLLjug2UVtiC' WHERE id = 'cloud_obs_1080p_60';

INSERT INTO public.plan_prices (plan_id, stripe_price_id, lookup_key, billing_interval, currency, unit_amount) VALUES
  ('cloud_obs_720p_30',  'price_1UmxAtHDVP2MI4kj21frBPaf', 'cloud_obs_720p_30_monthly',  'month', 'eur', 1000),
  ('cloud_obs_720p_30',  'price_1UmxBCHDVP2MI4kj3HohX7gQ', 'cloud_obs_720p_30_yearly',   'year',  'eur', 10000),
  ('cloud_obs_1080p_30', 'price_1UmxAuHDVP2MI4kjyEtn8JbI', 'cloud_obs_1080p_30_monthly', 'month', 'eur', 1500),
  ('cloud_obs_1080p_30', 'price_1UmxBDHDVP2MI4kj1AUXIV4s', 'cloud_obs_1080p_30_yearly',  'year',  'eur', 15000),
  ('cloud_obs_1080p_60', 'price_1UmxAvHDVP2MI4kjGCjtR3qo', 'cloud_obs_1080p_60_monthly', 'month', 'eur', 2000),
  ('cloud_obs_1080p_60', 'price_1UmxBDHDVP2MI4kjy1A1r7OO', 'cloud_obs_1080p_60_yearly',  'year',  'eur', 20000)
ON CONFLICT (stripe_price_id) DO NOTHING;
