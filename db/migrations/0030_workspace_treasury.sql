-- Workspace treasury: wallets + transactions. Replaces data/treasury.json.

create table if not exists public.workspace_treasury (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  data jsonb not null default '{"wallets":[],"transactions":[]}'::jsonb check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.workspace_treasury enable row level security;

drop policy if exists workspace_treasury_select_member on public.workspace_treasury;
create policy workspace_treasury_select_member on public.workspace_treasury
  for select to authenticated using (public.is_workspace_member(workspace_id));

drop policy if exists workspace_treasury_insert_member on public.workspace_treasury;
create policy workspace_treasury_insert_member on public.workspace_treasury
  for insert to authenticated with check (public.is_workspace_member(workspace_id));

drop policy if exists workspace_treasury_update_member on public.workspace_treasury;
create policy workspace_treasury_update_member on public.workspace_treasury
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

notify pgrst, 'reload schema';
