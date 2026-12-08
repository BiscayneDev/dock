-- 0028_workspace_skills.sql
-- Workspace skills move from data/external-skills.json + data/agents-skills.json into Supabase.
--
-- Why: /api/skills shelled out to the openclaw CLI and the assignment/import routes wrote
-- per-instance JSON files, so skills were unusable on Vercel and shared across workspaces.
--
-- Shape: one row per (workspace, name, kind). `kind` is either
--   'external'   -- an imported SKILL.md entry (external-skills.json equivalent)
--   'assignment' -- one agent's skill list, name = agent runtime key (agents-skills.json equivalent)
-- The whole skill object / assignment payload lives in `data` jsonb.
--
-- Invariants:
--   * RLS is enabled; every authenticated policy is gated on public.is_workspace_member()
--     (migration 0022), so one workspace can never read or write another's rows.
--   * The service role bypasses RLS, so server routes can resolve a workspace explicitly.
--   * create table / index / policies are idempotent; safe to re-run.

begin;

create table if not exists public.workspace_skills (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  kind text not null check (kind in ('external', 'assignment')),
  data jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, name, kind)
);

create index if not exists workspace_skills_workspace_kind_idx
  on public.workspace_skills (workspace_id, kind);

alter table public.workspace_skills enable row level security;
revoke all on public.workspace_skills from anon;
grant select, insert, update, delete on public.workspace_skills to authenticated;

drop policy if exists workspace_skills_select_member on public.workspace_skills;
create policy workspace_skills_select_member on public.workspace_skills
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists workspace_skills_insert_member on public.workspace_skills;
create policy workspace_skills_insert_member on public.workspace_skills
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

drop policy if exists workspace_skills_update_member on public.workspace_skills;
create policy workspace_skills_update_member on public.workspace_skills
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists workspace_skills_delete_member on public.workspace_skills;
create policy workspace_skills_delete_member on public.workspace_skills
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

commit;

notify pgrst, 'reload schema';
