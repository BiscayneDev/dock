-- Per-workspace Google Workspace (Google Calendar + Gmail) and PayBox Wallet OAuth
-- connections, plus single-use PKCE grant JTI ledger.
-- Idempotent: safe to re-run. Service-role-only access (RLS enabled with zero client
-- policies) so encrypted OAuth tokens are never exposed to PostgREST browser clients.

begin;

create table if not exists public.workspace_google_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  google_email text not null check (char_length(google_email) between 3 and 255),
  encrypted_tokens text not null,
  scopes text[] not null default '{}'::text[],
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists workspace_google_connections_one_live
  on public.workspace_google_connections (workspace_id)
  where revoked_at is null;

create index if not exists workspace_google_connections_owner_idx
  on public.workspace_google_connections (owner_id, created_at desc);

alter table public.workspace_google_connections enable row level security;

create table if not exists public.workspace_paybox_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  wallet_credential_id text,
  wallet_address text,
  network text not null default 'mainnet' check (network in ('mainnet', 'devnet')),
  encrypted_oauth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists workspace_paybox_connections_one_live
  on public.workspace_paybox_connections (workspace_id)
  where revoked_at is null;

create index if not exists workspace_paybox_connections_owner_idx
  on public.workspace_paybox_connections (owner_id, created_at desc);

alter table public.workspace_paybox_connections enable row level security;

create table if not exists public.oauth_grant_redemptions (
  jti text primary key check (char_length(jti) between 8 and 128),
  provider text not null check (provider in ('google', 'github')),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  redeemed_at timestamptz not null default now()
);

alter table public.oauth_grant_redemptions enable row level security;

notify pgrst, 'reload schema';

commit;
