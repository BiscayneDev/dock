-- One resumable, owner-initiated GitHub index per workspace. Only the server can
-- access pending private repository metadata. No access tokens are stored here.
begin;
create table if not exists public.github_knowledge_sync (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  connection text not null,
  progress jsonb not null,
  done boolean not null default false,
  available_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.github_knowledge_sync enable row level security;
revoke all on public.github_knowledge_sync from public, anon, authenticated;
create index if not exists github_knowledge_sync_available
  on public.github_knowledge_sync (available_at) where not done;
commit;
