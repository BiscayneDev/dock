-- 0017_venture_revenue_rail.sql
-- Entrepreneur USDC Revenue Rail & Venture P&L Ledger (Option A):
--   1. workspace_commerce_connections: per-workspace non-custodial USDC receiving addresses
--      (Solana first, Base second) + AES-256-GCM encrypted MoonPay Commerce API & webhook secrets
--      (AAD-bound to workspace_id). Service-role only (zero client PostgREST policies).
--   2. x402_product_endpoints: hosted seller-side x402 USDC endpoints generated/priced by swarms
--      and gated by owner/Dinghy Y/N approval before going live or changing price.
--   3. workspace_revenue_events: append-only inbound USDC settlement ledger (MoonPay Commerce
--      webhooks + x402 micropayments) with unique idempotency keys for replay safety.
--
-- Standing rule: crypto-first USDC only (MoonPay Commerce + Solana/Base x402; zero Stripe).

begin;

create table if not exists public.workspace_commerce_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  workspace_slug text not null check (workspace_slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  solana_usdc_address text check (solana_usdc_address is null or char_length(solana_usdc_address) between 32 and 48),
  base_usdc_address text check (base_usdc_address is null or base_usdc_address ~ '^0x[a-fA-F0-9]{40}$'),
  commerce_checkout_base_url text check (commerce_checkout_base_url is null or char_length(commerce_checkout_base_url) <= 300),
  api_key_prefix text check (api_key_prefix is null or char_length(api_key_prefix) between 4 and 24),
  encrypted_api_key text,
  encrypted_webhook_secret text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists workspace_commerce_connections_one_live
  on public.workspace_commerce_connections (workspace_id)
  where revoked_at is null;

create unique index if not exists workspace_commerce_connections_slug_live
  on public.workspace_commerce_connections (workspace_slug)
  where revoked_at is null;

alter table public.workspace_commerce_connections enable row level security;

-- Hosted seller-side x402 USDC product endpoints
create table if not exists public.x402_product_endpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$'),
  title text not null check (char_length(title) between 2 and 140),
  description text not null default '' check (char_length(description) <= 1000),
  price_micro_usdc bigint not null check (price_micro_usdc >= 100 and price_micro_usdc <= 100000000000),
  networks text[] not null default array['solana', 'base']::text[],
  payload_kind text not null default 'json' check (payload_kind in ('json', 'markdown')),
  response_payload text not null check (char_length(response_payload) between 1 and 60000),
  buoy_listed boolean not null default false,
  status text not null default 'active' check (status in ('active', 'paused')),
  call_count integer not null default 0 check (call_count >= 0),
  earned_micro_usdc bigint not null default 0 check (earned_micro_usdc >= 0),
  created_by_decision uuid references public.decisions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, slug)
);

create index if not exists x402_product_endpoints_workspace_idx
  on public.x402_product_endpoints (workspace_id, status, updated_at desc);

create index if not exists x402_product_endpoints_buoy_idx
  on public.x402_product_endpoints (buoy_listed, status)
  where buoy_listed = true and status = 'active';

alter table public.x402_product_endpoints enable row level security;

drop policy if exists x402_product_endpoints_owner_read on public.x402_product_endpoints;
create policy x402_product_endpoints_owner_read
  on public.x402_product_endpoints
  for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    and workspace_id in (select w.id from public.workspaces w where w.owner_id = (select auth.uid()))
  );

-- Append-only inbound USDC revenue ledger (MoonPay Commerce webhooks + x402 settlements)
create table if not exists public.workspace_revenue_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  endpoint_id uuid references public.x402_product_endpoints(id) on delete set null,
  source text not null check (source in ('moonpay_commerce', 'x402')),
  network text not null check (network in ('solana', 'base')),
  asset text not null default 'USDC' check (asset = 'USDC'),
  amount_micro_usdc bigint not null check (amount_micro_usdc > 0),
  external_event_id text not null check (char_length(external_event_id) between 4 and 200),
  payer_address text check (payer_address is null or char_length(payer_address) <= 120),
  tx_signature text check (tx_signature is null or char_length(tx_signature) <= 160),
  memo text check (memo is null or char_length(memo) <= 280),
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, source, external_event_id)
);

create index if not exists workspace_revenue_events_ws_time_idx
  on public.workspace_revenue_events (workspace_id, occurred_at desc);

create index if not exists workspace_revenue_events_project_idx
  on public.workspace_revenue_events (project_id, occurred_at desc);

alter table public.workspace_revenue_events enable row level security;

drop policy if exists workspace_revenue_events_owner_read on public.workspace_revenue_events;
create policy workspace_revenue_events_owner_read
  on public.workspace_revenue_events
  for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    and workspace_id in (select w.id from public.workspaces w where w.owner_id = (select auth.uid()))
  );

commit;
