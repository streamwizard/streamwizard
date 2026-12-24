-- "Download my data" reads some tables through the row that belongs to the
-- user, and names the foreign key to follow (data-export-tables.ts). A key
-- that is renamed or dropped would make every export fail.
-- Run: supabase test db --local
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select ok(
  exists (
    select 1 from pg_constraint
    where contype = 'f' and conname = k.name and conrelid = k.child::regclass and confrelid = k.parent::regclass
  ),
  k.name || ' joins ' || k.child || ' to ' || k.parent
)
from (values
  ('commands_custom_command_id_fkey', 'public.commands', 'public.custom_commands'),
  ('discord_ticket_answers_ticket_id_fkey', 'public.discord_ticket_answers', 'public.discord_tickets'),
  ('discord_ticket_messages_ticket_id_fkey', 'public.discord_ticket_messages', 'public.discord_tickets'),
  ('discord_ticket_form_fields_category_id_fkey', 'public.discord_ticket_form_fields', 'public.discord_ticket_categories'),
  ('overlay_item_groups_scene_id_fkey', 'public.overlay_item_groups', 'public.overlay_scenes'),
  ('overlay_items_scene_id_fkey', 'public.overlay_items', 'public.overlay_scenes'),
  ('overlay_scene_obs_loads_scene_id_fkey', 'public.overlay_scene_obs_loads', 'public.overlay_scenes'),
  ('workflow_revisions_workflow_id_fkey', 'public.workflow_revisions', 'public.workflows')
) as k(name, child, parent);

select * from finish();
rollback;
