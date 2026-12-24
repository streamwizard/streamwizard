-- "Unlink Discord" in web-admin does one more thing Supabase Auth does when a
-- user removes a sign-in method themselves: an account whose address came from
-- that Discord account gets the address of a method it still has. An address
-- one of those has too stays as it is. When another account has the new address,
-- the unlink fails and nothing changes, also as in Supabase Auth.
--
-- Body starts from 20270224100200; only the address in the last UPDATE is new.

create or replace function public.admin_remove_discord_sign_in(p_user_id uuid)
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
  update auth.users u
  set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb)
        || jsonb_build_object('provider', v_providers[1], 'providers', to_jsonb(v_providers)),
      email = coalesce(
        (select i.email from auth.identities i
         where i.user_id = u.id and i.email is not null
         order by i.email = lower(u.email) desc, i.created_at
         limit 1),
        u.email),
      updated_at = now()
  where u.id = p_user_id;
  return 'removed';
end;
$$;

alter function public.admin_remove_discord_sign_in(uuid) owner to postgres;
revoke all on function public.admin_remove_discord_sign_in(uuid) from public, anon, authenticated;
grant execute on function public.admin_remove_discord_sign_in(uuid) to service_role;
