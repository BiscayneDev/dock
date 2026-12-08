-- 0027_agent_messages.sql
-- The agent message stream (formerly data/messages.json) moves into Supabase, workspace-scoped.
--
-- Why: the JSON file was per-instance, so a message written by one Vercel instance was invisible
-- to the next request that landed elsewhere — the stream looked empty in the cloud and could not
-- be scoped to a workspace at all.
--
-- Shape: one row per message. The whole AgentMessage object (id, from, to, content, type, taskId,
-- taskTitle, timestamp, read) lives in `data` jsonb; (workspace_id, id) is the identity so the
-- same message id can exist in different workspaces. created_at drives newest-first listing and
-- the 500-row-per-workspace cap enforced by lib/agent-messages-store.ts.
--
-- Invariants:
--   * RLS is enabled and every authenticated policy is gated on public.is_workspace_member()
--     (migration 0022), so one workspace can never read or write another's rows.
--   * The service role bypasses RLS, so server-side fan-out (task activation) can write for a
--     workspace without a browser session.
--   * create table / index / policies are all idempotent; safe to re-run.

begin;

create table if not exists public.agent_messages (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  id uuid not null,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  primary key (workspace_id, id)
);

create index if not exists agent_messages_workspace_created_idx
  on public.agent_messages (workspace_id, created_at desc);

alter table public.agent_messages enable row level security;
revoke all on public.agent_messages from anon;
grant select, insert, update, delete on public.agent_messages to authenticated;

drop policy if exists agent_messages_select_member on public.agent_messages;
create policy agent_messages_select_member on public.agent_messages
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists agent_messages_insert_member on public.agent_messages;
create policy agent_messages_insert_member on public.agent_messages
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists agent_messages_update_member on public.agent_messages;
create policy agent_messages_update_member on public.agent_messages
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists agent_messages_delete_member on public.agent_messages;
create policy agent_messages_delete_member on public.agent_messages
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

commit;

notify pgrst, 'reload schema';
