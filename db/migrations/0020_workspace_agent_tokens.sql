-- Workspace-scoped agent tokens for external MCP clients (Hermes, Claude Code, Codex).
-- Tokens are minted by a signed-in owner and stored as sha256 digests only; the plaintext is shown once.
-- Service-role only: no authenticated RLS policy, because the hash column must never be readable by browsers.

create table if not exists public.workspace_agent_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  label text not null default '' check (char_length(label) <= 80),
  token_hash text not null unique check (char_length(token_hash) = 64),
  scopes text[] not null default '{read}'::text[],
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists workspace_agent_tokens_workspace_idx
  on public.workspace_agent_tokens (workspace_id, created_at desc);

alter table public.workspace_agent_tokens enable row level security;

-- Deliberately no policies: reads and writes go through the service role in server routes only.
