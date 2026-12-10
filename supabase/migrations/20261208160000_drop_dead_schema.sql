-- SW-537: remove schema nothing uses.
--
-- 1. The smp_admin role (the Minecraft SMP feature has its own database now)
--    and the default_user role, which nothing ever inserted. Only 'admin' is
--    left. Stops with an error if a row still holds either role, so those
--    grants are moved or removed on purpose first.
-- 2. users.role: always 'user', read by nothing. Real roles live in user_roles.
-- 3. Enums, functions, a table and columns that no code or SQL references.
--
-- Tables the apps still reference (system_events, custom_commands,
-- irl_geo_track, testimonials) are dropped in a later migration, after the
-- code that stops using them is deployed.

-- ── 1. Roles ────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_count bigint;
BEGIN
  SELECT count(*) INTO v_count FROM public.user_roles WHERE role IN ('smp_admin', 'default_user');
  IF v_count > 0 THEN
    RAISE EXCEPTION 'SW-537: % user_roles row(s) still hold smp_admin or default_user; move or delete them before this migration', v_count;
  END IF;
END;
$$;

DROP POLICY IF EXISTS "smp_admin_read_roles" ON public.user_roles;

ALTER TABLE public.user_roles ALTER COLUMN role DROP DEFAULT;
ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_role_check;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_role_check CHECK (role IN ('admin'));

-- Same as 20260915120000_platform_events_tier1.sql, with admin as the only staff role.
CREATE OR REPLACE FUNCTION public.log_user_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  v_row public.user_roles;
BEGIN
  -- delete_user_data removes the rows as part of the account; not a revoke.
  IF current_setting('streamwizard.suppress_role_event', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  v_row := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  -- Only staff roles; the log labels say "Admin role".
  IF v_row.role <> 'admin' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  PERFORM public.emit_platform_event(
    CASE WHEN TG_OP = 'DELETE' THEN 'admin.role_revoked' ELSE 'admin.role_granted' END,
    v_row.user_id, NULL,
    public.platform_event_identity(v_row.user_id) || jsonb_build_object('role', v_row.role)
  );
  RETURN COALESCE(NEW, OLD);
EXCEPTION
  WHEN OTHERS THEN
    RAISE LOG 'Error in log_user_role_change: %', SQLERRM;
    RETURN COALESCE(NEW, OLD);
END;
$$;

-- ── 2. users.role ───────────────────────────────────────────────────────────
-- Same as 20260914211000_platform_event_emitters.sql, without the role column.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
BEGIN
    INSERT INTO public.users (
        id,
        email,
        name,
        avatar_url
    ) VALUES (
        NEW.id,
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'name', NEW.email),
        COALESCE(NEW.raw_user_meta_data->>'avatar_url', NULL)
    );

    -- Twitch fields come straight from the OAuth metadata: the integration
    -- row is written by a second trigger that runs after this one.
    PERFORM public.emit_platform_event(
        'user.created',
        NEW.id,
        NULL,
        CASE WHEN NEW.raw_app_meta_data->>'provider' = 'twitch' THEN
            jsonb_build_object(
                'twitch_username', NEW.raw_user_meta_data->>'nickname',
                'twitch_user_id', NEW.raw_user_meta_data->>'provider_id',
                'avatar_url', NEW.raw_user_meta_data->>'avatar_url'
            )
        ELSE '{}'::jsonb END
    );

    RETURN NEW;
EXCEPTION
    WHEN OTHERS THEN
        RAISE LOG 'Error in handle_new_user: %', SQLERRM;
        RETURN NEW;
END;
$$;

ALTER TABLE public.users DROP COLUMN IF EXISTS role;

-- ── 3. Unused enums, functions, table and columns ───────────────────────────
-- provider_type stays: handle_new_user_integration uses it.
DROP TYPE IF EXISTS public.roles;
DROP TYPE IF EXISTS public.userlevel;

DROP FUNCTION IF EXISTS public.add_clip_to_folder(uuid, uuid);
DROP FUNCTION IF EXISTS public.remove_clip_from_folder(uuid, uuid);
DROP FUNCTION IF EXISTS public.create_workflow_trigger();
DROP FUNCTION IF EXISTS public.sync_all_default_commands();

DROP TABLE IF EXISTS public.obs_beta_feedback;

ALTER TABLE public.plans DROP COLUMN IF EXISTS stripe_price_id;
ALTER TABLE public.user_subscriptions DROP COLUMN IF EXISTS stripe_customer_id;
ALTER TABLE public.overlay_widgets DROP COLUMN IF EXISTS preview_url;
ALTER TABLE public.overlay_widget_library_entries DROP COLUMN IF EXISTS likes;
