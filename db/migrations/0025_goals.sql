-- 0025_goals.sql
-- Goals move from data/goals.json into Supabase, workspace-scoped.
--
-- Why: the JSON file is per-instance on Vercel, so goals created on one instance vanished for
-- every other instance and after a cold start. Goals are shared workspace state, and task
-- linking already assumed a single list.
--
-- Shape: one row per goal. The whole Goal object (id, title, description, status, priority,
-- assignedTo, createdAt, taskIds) lives in `data` jsonb; (workspace_id, id) is the identity so
-- the same goal id can exist in different workspaces. Goal ids are the existing `goal-xxxxxxxx`
-- strings, hence text. updated_at drives "most recently changed first" listing and is bumped by
-- the store on every write.
--
-- Invariants:
--   * RLS is enabled and every authenticated policy is gated on public.is_workspace_member()
--     (migration 0022), so one workspace can never read or write another's goals.
--   * The service role bypasses RLS; the API scopes every query by workspace_id explicitly.
--   * create table / index / policies are all idempotent; safe to re-run.

begin;

create table if not exists public.goals (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  id text not null check (char_length(id) between 1 and 120),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists goals_workspace_updated_idx
  on public.goals (workspace_id, updated_at desc);

alter table public.goals enable row level security;
revoke all on public.goals from anon;
grant select, insert, update, delete on public.goals to authenticated;

drop policy if exists goals_select_member on public.goals;
create policy goals_select_member on public.goals
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists goals_insert_member on public.goals;
create policy goals_insert_member on public.goals
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists goals_update_member on public.goals;
create policy goals_update_member on public.goals
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists goals_delete_member on public.goals;
create policy goals_delete_member on public.goals
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

commit;

notify pgrst, 'reload schema';
