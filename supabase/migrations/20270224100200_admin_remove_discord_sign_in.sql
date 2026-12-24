-- "Unlink Discord" in web-admin also takes the Discord sign-in off the
-- account, so that Discord account no longer opens it. Supabase Auth has no
-- admin call for this; it only lets users remove their own.
--
-- Does what Supabase Auth does when a user removes one: the identity goes and
-- the account's list of providers follows. Every Discord identity goes, also
-- one that isn't the linked account. The only way to sign in always stays.

create function public.admin_remove_discord_sign_in(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_providers text[];
begin
  -- One removal at a time per account, so two can't each leave the other's as the last one.
  perform 1 from auth.users where id = p_user_id for update;

  if not exists (select 1 from auth.identities where user_id = p_user_id and provider = 'discord') then
    return 'none';
  end if;

  select array_agg(provider order by first_at, provider) into v_providers
  from (
    select provider, min(created_at) as first_at
    from auth.identities
    where user_id = p_user_id and provider <> 'discord'
    group by provider
  ) others;
  if v_providers is null then
    return 'last_method';
  end if;

  delete from auth.identities where user_id = p_user_id and provider = 'discord';
  update auth.users
  set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
        || jsonb_build_object('provider', v_providers[1], 'providers', to_jsonb(v_providers)),
      updated_at = now()
  where id = p_user_id;
  return 'removed';
end;
$$;

comment on function public.admin_remove_discord_sign_in(uuid) is
  'Takes every Discord identity off an account. Returns removed, none, or last_method when that is the only way to sign in. Service role only.';

alter function public.admin_remove_discord_sign_in(uuid) owner to postgres;
revoke all on function public.admin_remove_discord_sign_in(uuid) from public, anon, authenticated;
grant execute on function public.admin_remove_discord_sign_in(uuid) to service_role;
