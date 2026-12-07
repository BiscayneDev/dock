-- Tasks in Supabase, workspace-scoped.
--
-- Replaces the per-instance data/tasks.json (+ Vercel KV) board: on serverless the file is
-- per-instance and silently empty after a cold start, so shared workspaces never saw each
-- other's tasks. Each row stores the whole Task object in `data` (jsonb) so the API contract
-- and the client model are unchanged; id is the client-generated task id and is unique only
-- within a workspace.
--
-- Invariants:
--   * (workspace_id, id) is the PK. A task id can exist in two workspaces without collision.
--   * `data` must be a jsonb object (the serialized Task).
--   * updated_at drives "newest first" listing and is bumped on every write by the API.
--   * RLS: only members of the workspace (public.is_workspace_member, migration 0022) may read
--     or write rows. Server code uses the service role and scopes every query by workspace_id.
--
-- Idempotent: table/index are created only if missing and every policy is dropped before it is
-- recreated. Safe to re-run.

begin;

create table if not exists public.tasks (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  id text not null check (char_length(id) between 1 and 120),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists tasks_workspace_updated_idx
  on public.tasks (workspace_id, updated_at desc);

alter table public.tasks enable row level security;
revoke all on public.tasks from anon;
grant select, insert, update, delete on public.tasks to authenticated;

drop policy if exists tasks_select_member on public.tasks;
create policy tasks_select_member on public.tasks
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists tasks_insert_member on public.tasks;
create policy tasks_insert_member on public.tasks
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists tasks_update_member on public.tasks;
create policy tasks_update_member on public.tasks
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists tasks_delete_member on public.tasks;
create policy tasks_delete_member on public.tasks
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

notify pgrst, 'reload schema';

commit;
