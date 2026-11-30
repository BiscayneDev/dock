-- Per-workspace GitHub connections (Option A): AES-256-GCM encrypted repo tokens
-- and optional default `owner/repo` scoped strictly to each entrepreneur's workspace.
-- Idempotent: safe to re-run. Service-role-only access (RLS enabled with zero client
-- policies) so `encrypted_token` is never exposed to PostgREST browser clients.

begin;

create table if not exists public.workspace_github_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  github_login text not null check (char_length(github_login) between 1 and 100),
  default_repo text check (default_repo is null or char_length(default_repo) between 3 and 201),
  token_prefix text not null check (char_length(token_prefix) between 4 and 24),
  encrypted_token text not null,
  scopes text[] not null default '{}'::text[],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists workspace_github_connections_one_live
  on public.workspace_github_connections (workspace_id)
  where revoked_at is null;

create index if not exists workspace_github_connections_owner_idx
  on public.workspace_github_connections (owner_id, created_at desc);

alter table public.workspace_github_connections enable row level security;

commit;
