-- Workspace notification settings. Replaces data/settings.json (per-instance on Vercel).
-- One row per workspace; the whole settings object lives in `data`.

create table if not exists public.notification_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.notification_settings enable row level security;

drop policy if exists notification_settings_select_member on public.notification_settings;
create policy notification_settings_select_member on public.notification_settings
  for select to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists notification_settings_insert_member on public.notification_settings;
create policy notification_settings_insert_member on public.notification_settings
  for insert to authenticated with check (public.is_workspace_member(workspace_id));

drop policy if exists notification_settings_update_member on public.notification_settings;
create policy notification_settings_update_member on public.notification_settings
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

notify pgrst, 'reload schema';
