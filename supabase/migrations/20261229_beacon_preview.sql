-- Latest owner-browser smoke check for an exact saved Tinker revision.
-- Absence means untested. This is neither a user review nor a quality guarantee.
begin;
create table if not exists public.tinker_preview_checks (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references public.users(id) on delete cascade,
  run_id uuid not null references public.task_runs(id) on delete cascade,
  output_hash text not null check (output_hash ~ '^[a-f0-9]{64}$'),
  passed boolean not null,
  checked_at timestamptz not null default now(),
  primary key (workspace_id, owner_id, run_id, output_hash)
);
alter table public.tinker_preview_checks enable row level security;
revoke all on public.tinker_preview_checks from public, anon, authenticated;
grant select, insert, update on public.tinker_preview_checks to service_role;
commit;
