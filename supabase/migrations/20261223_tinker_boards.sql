-- Only Dock server routes access boards, after verifying the session and thread.
create table public.tinker_boards (
  conversation_id uuid primary key references public.conversations(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  revision integer not null check (revision > 0),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  updated_at timestamptz not null default now()
);
alter table public.tinker_boards enable row level security;
revoke all on public.tinker_boards from anon, authenticated, public;
grant select, insert, update on public.tinker_boards to service_role;
