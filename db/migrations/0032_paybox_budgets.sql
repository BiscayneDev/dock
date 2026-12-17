-- Independent owner authority for a single PayBox scope per workspace.
-- Blocked, never-submitted operations consume no capacity. Never automatically refund an ambiguous submission.
begin;

-- 0022 lets members write task_runs, including claimed owner and lease fields.
-- Stamp only owner session enqueues. Never upgrade a legacy, token or member run.
alter table public.task_runs add column if not exists paybox_eligible boolean not null default false;
create or replace function public.guard_paybox_origin() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  new.paybox_eligible := false;
  if tg_op='UPDATE' and current_user in ('service_role','postgres') then
    new.paybox_eligible := old.paybox_eligible;
  elsif current_user='authenticated' and new.status='queued' and new.target='cloud'
    and new.actor_kind='owner' and new.acting_as=auth.uid() and new.owner_id=auth.uid()
    and new.attempts=0 and new.lease_owner is null and new.lease_until is null
    and new.spent_cents=0 and (tg_op='INSERT' or
      (old.paybox_eligible and old.status='queued' and old.workspace_id=new.workspace_id
       and old.owner_id=new.owner_id and old.id=new.id and old.agent_key=new.agent_key))
    and exists(select 1 from public.workspace_members m
      where m.workspace_id=new.workspace_id and m.user_id=auth.uid() and m.role='owner') then
      new.paybox_eligible := true;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_paybox_origin() from public, anon, authenticated, service_role;
drop trigger if exists guard_paybox_origin on public.task_runs;
create trigger guard_paybox_origin before insert or update on public.task_runs
  for each row execute function public.guard_paybox_origin();

create table if not exists public.paybox_budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null,
  agent_key text not null check (agent_key = btrim(agent_key) and length(agent_key) between 1 and 64),
  scope_hash text not null check (scope_hash ~ '^[0-9a-f]{64}$'),
  connection_id uuid not null,
  credential_id text not null,
  network text not null check (network in ('mainnet','devnet')),
  wallet_address text not null,
  cap_atomic bigint not null check (cap_atomic between 1 and 1000000),
  per_call_atomic bigint not null check (per_call_atomic between 1 and least(cap_atomic,1000)),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null check (isfinite(expires_at) and expires_at > created_at and expires_at <= created_at + interval '30 days'),
  revoked_at timestamptz
);
create unique index if not exists paybox_one_budget on public.paybox_budgets(workspace_id) where revoked_at is null;

create table if not exists public.paybox_reservations (
  workspace_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  budget_id uuid not null references public.paybox_budgets(id) on delete cascade,
  run_id uuid not null,
  attempt integer not null,
  worker text not null,
  amount_atomic bigint not null check (amount_atomic > 0),
  state text not null default 'reserved' check (state in ('reserved','held','settled','blocked')),
  receipt_hash text unique check (receipt_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id,request_hash),
  check ((state = 'settled') = (receipt_hash is not null))
);
create index if not exists paybox_reservations_budget on public.paybox_reservations(budget_id);
create index if not exists paybox_reservations_run on public.paybox_reservations(run_id);

alter table public.paybox_budgets enable row level security;
alter table public.paybox_reservations enable row level security;
revoke all on public.paybox_budgets, public.paybox_reservations from public, anon, authenticated, service_role;

create or replace function public.authorize_paybox_budget(
  p_workspace uuid, p_connection uuid, p_agent text, p_scope text, p_network text, p_wallet text,
  p_cap bigint, p_per_call bigint, p_expires timestamptz
) returns boolean language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  perform 1 from public.workspaces w join public.workspace_members m
    on m.workspace_id=w.id and m.user_id=w.owner_id and m.role='owner'
    where w.id=p_workspace and w.owner_id=actor for update of w for share of m;
  if not found then raise exception 'Budget denied' using errcode='42501'; end if;
  -- No edit, upsert or reset of a live cap. Explicitly revoke to change terms.
  update public.paybox_budgets set revoked_at=clock_timestamp()
    where workspace_id=p_workspace and revoked_at is null and expires_at<=clock_timestamp();
  insert into public.paybox_budgets
    (workspace_id,owner_id,agent_key,scope_hash,connection_id,credential_id,network,wallet_address,cap_atomic,per_call_atomic,expires_at)
  select p_workspace,actor,p_agent,p_scope,c.id,c.wallet_credential_id,p_network,p_wallet,p_cap,p_per_call,p_expires
  from public.workspace_paybox_connections c
  where c.workspace_id=p_workspace and c.id=p_connection and c.owner_id=actor and c.revoked_at is null
    and c.network=p_network and c.wallet_address=p_wallet
    and btrim(c.wallet_credential_id)<>'' and btrim(c.wallet_address)<>'' for share;
  if not found then raise exception 'Connection unavailable' using errcode='42501'; end if;
  return true;
end;
$$;

create or replace function public.revoke_paybox_budget(p_workspace uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.workspaces w join public.workspace_members m
    on m.workspace_id=w.id and m.user_id=w.owner_id and m.role='owner'
    where w.id=p_workspace and w.owner_id=auth.uid() for update of w for share of m;
  if not found then raise exception 'Budget denied' using errcode='42501'; end if;
  update public.paybox_budgets set revoked_at=clock_timestamp() where workspace_id=p_workspace and revoked_at is null;
  return true;
end;
$$;

create or replace function public.read_paybox_budget(p_workspace uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',b.id,'connectionId',b.connection_id,'workspaceId',b.workspace_id,'agentKey',b.agent_key,'scopeHash',b.scope_hash,
    'network',b.network,'walletAddress',b.wallet_address,'expiresAt',b.expires_at,
    'capAtomic',b.cap_atomic::text,'perCallAtomic',b.per_call_atomic::text,
    'active',b.revoked_at is null and b.expires_at>statement_timestamp() and exists(
      select 1 from public.workspace_paybox_connections c where c.id=b.connection_id
      and c.workspace_id=b.workspace_id and c.owner_id=b.owner_id and c.revoked_at is null
      and c.network=b.network and c.wallet_address=b.wallet_address and c.wallet_credential_id=b.credential_id),
    'spentAtomic',coalesce(sum(r.amount_atomic) filter(where r.state='settled'),0)::text,
    'reservedAtomic',coalesce(sum(r.amount_atomic) filter(where r.state='reserved'),0)::text,
    'heldAtomic',coalesce(sum(r.amount_atomic) filter(where r.state='held'),0)::text)
  from public.paybox_budgets b join public.workspaces w on w.id=b.workspace_id
  left join public.paybox_reservations r on r.budget_id=b.id
  where w.id=p_workspace and b.owner_id=auth.uid() and w.owner_id=auth.uid() and b.revoked_at is null
    and exists(select 1 from public.workspace_members m where m.workspace_id=w.id and m.user_id=w.owner_id and m.role='owner')
  group by b.id order by b.created_at desc limit 1
$$;

-- Serialize grants, reservations and revocation on the workspace row. The run
-- ceiling includes earlier grants and all pending amounts, separate from model costs.
create or replace function public.claim_paybox_budget(
  p_workspace uuid, p_owner uuid, p_connection uuid, p_run uuid, p_agent text, p_scope text,
  p_network text, p_wallet text, p_request text, p_amount bigint, p_send boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.paybox_budgets;
  existing public.paybox_reservations;
  remaining bigint;
  worker_id text;
  run_attempt integer;
  lease_end timestamptz;
  extra bigint;
begin
  perform 1 from public.workspaces w join public.workspace_members m
    on m.workspace_id=w.id and m.user_id=w.owner_id and m.role='owner'
    where w.id=p_workspace and w.owner_id=p_owner for update of w for share of m;
  if not found or p_send is null or p_amount is null or p_amount<1 then
    raise exception 'Budget denied' using errcode='42501';
  end if;
  select g.* into b from public.paybox_budgets g
  join public.workspace_paybox_connections c on c.id=g.connection_id
  where g.workspace_id=p_workspace and g.owner_id=p_owner and g.agent_key=p_agent
    and g.scope_hash=p_scope and g.network=p_network and g.wallet_address=p_wallet
    and g.revoked_at is null and p_amount<=g.per_call_atomic
    and c.workspace_id=g.workspace_id and c.owner_id=g.owner_id and c.revoked_at is null
    and c.id=p_connection and c.network=g.network and c.wallet_address=g.wallet_address and c.wallet_credential_id=g.credential_id
    for share of c;
  if not found then raise exception 'Budget denied' using errcode='42501'; end if;
  select (budget_cents::bigint-spent_cents)*10000,lease_owner,attempts,lease_until
    into remaining,worker_id,run_attempt,lease_end from public.task_runs
    where id=p_run and owner_id=p_owner and workspace_id=p_workspace
      and paybox_eligible and acting_as=p_owner and actor_kind='owner'
      and status='running' and target='cloud' and agent_key=p_agent and btrim(lease_owner)<>'' and attempts>0 and lease_until>clock_timestamp()
      and exists(select 1 from public.task_run_events e where e.run_id=p_run and e.kind='started'
        and e.data @> jsonb_build_object('worker',lease_owner,'attempt',attempts))
    for share;
  if not found or remaining is null or remaining<=0 then raise exception 'Run denied' using errcode='42501'; end if;
  select * into existing from public.paybox_reservations
    where workspace_id=p_workspace and request_hash=p_request for update;
  if found then
    if existing.budget_id<>b.id or existing.run_id<>p_run or existing.amount_atomic<>p_amount then
      raise exception 'Conflicting request' using errcode='23505';
    end if;
    if p_send and (existing.attempt<>run_attempt or existing.worker<>worker_id) then
      raise exception 'Lease changed' using errcode='42501';
    end if;
    if not p_send or existing.state<>'reserved' then
      return jsonb_build_object('state',existing.state,'fresh',false);
    end if;
  elsif p_send then
    raise exception 'Missing reservation' using errcode='42501';
  end if;
  extra := case when p_send then 0 else p_amount end;
  if extra+(select coalesce(sum(amount_atomic),0) from public.paybox_reservations where budget_id=b.id and state<>'blocked')>b.cap_atomic
    or extra+(select coalesce(sum(amount_atomic),0) from public.paybox_reservations where run_id=p_run and state<>'blocked')>remaining
    or least(b.expires_at,lease_end)<=clock_timestamp() then raise exception 'Budget exceeded or expired' using errcode='42501'; end if;
  if p_send then
    update public.paybox_reservations set state='held',updated_at=clock_timestamp()
      where workspace_id=p_workspace and request_hash=p_request;
    return jsonb_build_object('state','held','fresh',true);
  end if;
  insert into public.paybox_reservations(workspace_id,request_hash,budget_id,run_id,attempt,worker,amount_atomic)
    values(p_workspace,p_request,b.id,p_run,run_attempt,worker_id,p_amount);
  return jsonb_build_object('state','reserved','fresh',true);
end;
$$;

-- A failed preflight closes a reservation without submission. Once rechecked
-- it stays held until a matching settlement, even after owner revocation.
create or replace function public.record_paybox_budget(
  p_workspace uuid, p_run uuid, p_request text, p_receipt text
) returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.paybox_reservations set state=case
      when p_receipt is not null then 'settled'
      when state='held' then 'held' else 'blocked' end,
    receipt_hash=p_receipt, updated_at=clock_timestamp()
    where workspace_id=p_workspace and run_id=p_run and request_hash=p_request
      and ((state in ('reserved','blocked') and p_receipt is null) or state='held'
        or (state='settled' and receipt_hash=p_receipt));
  if not found then raise exception 'Reconciliation denied' using errcode='42501'; end if;
  return true;
end;
$$;

revoke all on function public.authorize_paybox_budget(uuid,uuid,text,text,text,text,bigint,bigint,timestamptz),
  public.revoke_paybox_budget(uuid), public.read_paybox_budget(uuid),
  public.claim_paybox_budget(uuid,uuid,uuid,uuid,text,text,text,text,text,bigint,boolean),
  public.record_paybox_budget(uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.authorize_paybox_budget(uuid,uuid,text,text,text,text,bigint,bigint,timestamptz),
  public.revoke_paybox_budget(uuid), public.read_paybox_budget(uuid) to authenticated;
grant execute on function public.claim_paybox_budget(uuid,uuid,uuid,uuid,text,text,text,text,text,bigint,boolean),
  public.record_paybox_budget(uuid,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
