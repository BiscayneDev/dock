-- 0026_activity.sql
-- Activity feed moves from data/activity.json into Supabase, workspace-scoped.
--
-- Why: the JSON file was per-instance on serverless, so the feed only ever showed events that
-- landed on the instance answering the request. Activity is workspace state and must survive
-- cold starts.
--
-- Shape: one row per activity entry. The whole ActivityEntry object (id, taskId, taskTitle,
-- agent, action, summary, timestamp) lives in `data` jsonb; (workspace_id, id) is the identity.
-- id is a client/server generated UUID. created_at orders the feed; the store trims each
-- workspace to its newest 200 entries on write.
--
-- Invariants:
--   * RLS is enabled and every authenticated policy is gated on public.is_workspace_member()
--     (migration 0022), so one workspace can never read or write another's activity.
--   * The service role bypasses RLS; the API scopes every query by workspace_id explicitly.
--   * create table / index / policies are all idempotent; safe to re-run.

begin;

create table if not exists public.activity (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  id uuid not null,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists activity_workspace_created_idx
  on public.activity (workspace_id, created_at desc);

alter table public.activity enable row level security;
revoke all on public.activity from anon;
grant select, insert, update, delete on public.activity to authenticated;

drop policy if exists activity_select_member on public.activity;
create policy activity_select_member on public.activity
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists activity_insert_member on public.activity;
create policy activity_insert_member on public.activity
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists activity_update_member on public.activity;
create policy activity_update_member on public.activity
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists activity_delete_member on public.activity;
create policy activity_delete_member on public.activity
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

commit;

notify pgrst, 'reload schema';
