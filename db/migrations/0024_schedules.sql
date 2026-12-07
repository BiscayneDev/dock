-- 0024_schedules.sql
-- Agent schedules move from data/schedules.json into Supabase, workspace-scoped.
--
-- Why: the JSON file was per-instance (so Vercel schedules only existed on whichever
-- instance wrote them) and /api/schedules/tick read a single global list. With more than one
-- workspace, only the first workspace's schedules could ever run.
--
-- Shape: one row per schedule. The whole AgentSchedule object (id, name, agent, prompt,
-- frequency, hour, dayOfWeek, enabled, lastRunAt, nextRunAt, lastStatus, lastError, createdAt)
-- lives in `data` jsonb; (workspace_id, id) is the identity so the same schedule id can exist
-- in different workspaces. updated_at drives "most recently changed first" listing and is
-- bumped by the store on every write.
--
-- Invariants:
--   * RLS is enabled and every authenticated policy is gated on public.is_workspace_member()
--     (migration 0022), so one workspace can never read or write another's rows.
--   * The service role bypasses RLS, so /api/schedules/tick can iterate every workspace.
--   * create table / index / policies are all idempotent; safe to re-run.

begin;

create table if not exists public.agent_schedules (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  id uuid not null,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists agent_schedules_workspace_updated_idx
  on public.agent_schedules (workspace_id, updated_at desc);

alter table public.agent_schedules enable row level security;
revoke all on public.agent_schedules from anon;
grant select, insert, update, delete on public.agent_schedules to authenticated;

drop policy if exists agent_schedules_select_member on public.agent_schedules;
create policy agent_schedules_select_member on public.agent_schedules
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists agent_schedules_insert_member on public.agent_schedules;
create policy agent_schedules_insert_member on public.agent_schedules
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists agent_schedules_update_member on public.agent_schedules;
create policy agent_schedules_update_member on public.agent_schedules
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists agent_schedules_delete_member on public.agent_schedules;
create policy agent_schedules_delete_member on public.agent_schedules
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

commit;

notify pgrst, 'reload schema';
