-- Disposable experiment only. No queue writes, grants, or executable helper payload.
-- The schema owner alone provisions one trusted allocation per root. Never derive
-- approval, scope, mode or financial authority from member-writable task_runs.
-- parent_spent is a trusted cumulative floor excluding helpers; parent_held is
-- additional outstanding parent work. A future parent spender MUST take the same
-- locks and respect holds + settlements before increasing commitments. This is
-- not enforcement on the existing worker. Never delete/reissue an allocation.
begin;
create schema helper;
revoke all on schema helper from public;
create table helper.allocations (
  parent_id uuid primary key references public.task_runs(id),
  workspace_id uuid not null, project_id uuid not null, owner_id uuid not null,
  parent_attempt integer not null check (parent_attempt > 0),
  worker text not null check (btrim(worker) <> ''),
  approved boolean not null default false,
  helpers_allowed boolean not null default false,
  mode text not null, depth integer not null,
  deadline timestamptz not null check (isfinite(deadline)),
  tools text[] not null,
  cap_cents integer not null check (cap_cents >= 0),
  parent_spent integer not null check (parent_spent >= 0),
  parent_held integer not null check (parent_held >= 0),
  max_active integer not null check (max_active >= 0),
  max_total integer not null check (max_total >= max_active),
  revision bigint not null default 0
);

create table helper.reservations (
  parent_id uuid not null references helper.allocations,
  request_key text not null,
  primary key (parent_id, request_key),
  id uuid unique not null default gen_random_uuid(),
  parent_attempt integer not null,
  depth integer not null default 1 check (depth = 1),
  tools text[] not null check (cardinality(tools)>0 and tools <@ array['read','grep','glob']),
  cents integer not null check (cents > 0),
  expires_at timestamptz not null,
  attempt integer not null default 1 check (attempt between 1 and 3),
  state text not null default 'reserved' check (state in ('reserved','cancelled','expired','settled')),
  charged integer check (charged between 0 and cents),
  check ((state='settled') = (charged is not null))
);

-- Shared accounting for admission and revalidation after a parent budget change.
create function helper.remaining(a helper.allocations, ts timestamptz) returns bigint
language sql stable set search_path = pg_catalog as $$
  select (a).cap_cents::bigint - (a).parent_spent - (a).parent_held - coalesce(sum(
    case when state='reserved' and expires_at>ts then cents else charged end),0)
  from helper.reservations where parent_id=(a).parent_id
$$;

-- Lock run then allocation for every operation. The write fence also forces
-- stale repeatable-read contenders to abort rather than aggregate an old snapshot.
create function helper.lock_parent(p uuid) returns helper.allocations
language plpgsql set search_path = pg_catalog as $$
declare
  t public.task_runs;
  a helper.allocations;
begin
  select * into t from public.task_runs where id=p for update;
  if not found then return null; end if;
  update helper.allocations set revision=revision+1 where parent_id=p returning * into a;
  if not found then return null; end if;
  a.approved := a.approved and a.helpers_allowed and a.mode='build' and a.depth=0
    and (t.workspace_id,t.project_id,t.owner_id,t.attempts,t.lease_owner,t.status)
      is not distinct from (a.workspace_id,a.project_id,a.owner_id,a.parent_attempt,a.worker,'running'::text)
    and t.lease_until is not null and t.lease_until > clock_timestamp()
    and a.deadline > clock_timestamp();
  a.deadline := least(a.deadline,t.lease_until);
  a.cap_cents := least(a.cap_cents,t.budget_cents);
  a.parent_spent := greatest(a.parent_spent,t.spent_cents);
  return a;
end $$;

create function helper.reserve(p uuid, workspace uuid, project uuid, generation integer,
  k text, amount integer, requested text[]) returns helper.reservations
language plpgsql set search_path = pg_catalog as $$
declare
  a helper.allocations := helper.lock_parent(p);
  denied helper.reservations;
  r helper.reservations;
  active_count bigint;
  total_count bigint;
  available bigint;
  ts timestamptz := clock_timestamp();
begin
  denied.state := 'denied';
  if (a.approved and ts<a.deadline and workspace=a.workspace_id and project=a.project_id and generation=a.parent_attempt
      and length(k) between 1 and 128 and btrim(k)<>'' and amount>0
      and cardinality(requested)>0 and requested <@ a.tools
      and requested <@ array['read','grep','glob']) is not true then return denied; end if;
  update helper.reservations set state='expired'
    where parent_id=p and state='reserved' and expires_at<=ts;
  available := helper.remaining(a,ts);
  if available<0 then return denied; end if;
  select * into r from helper.reservations where parent_id=p and request_key=k;
  if found then
    if (r.parent_attempt,r.cents,r.tools) is distinct from (generation,amount,requested) then
      return denied;
    end if;
    return r;
  end if;
  select count(*), count(*) filter (where state='reserved')
    into total_count, active_count from helper.reservations where parent_id=p;
  if total_count >= a.max_total or active_count >= a.max_active or
     amount > available then return denied; end if;
  insert into helper.reservations(parent_id,request_key,parent_attempt,tools,cents,expires_at)
    values (p,k,generation,requested,amount,least(a.deadline,ts+interval '2 minutes'))
    returning * into r;
  return r;
end $$;

-- Retry fences the old attempt without increasing its hold or extending TTL.
-- Cancellation is allowed even after revocation. Expiry is lazy; these are
-- inert reservations only, never evidence that external work was refunded.
create function helper.transition(p uuid, reservation uuid, generation integer,
  expected integer, action text, actual integer) returns helper.reservations
language plpgsql set search_path = pg_catalog as $$
declare
  a helper.allocations := helper.lock_parent(p);
  r helper.reservations;
  denied helper.reservations;
  ts timestamptz := clock_timestamp();
begin
  denied.state := 'denied';
  select * into r from helper.reservations where parent_id=p and id=reservation for update;
  if not found or (generation,expected) is distinct from (r.parent_attempt,r.attempt) then
    return denied;
  end if;
  if r.state='reserved' and r.expires_at<=ts then
    update helper.reservations set state='expired' where id=reservation returning * into r;
    return r;
  end if;
  if action='cancel' and actual is null and r.state in ('reserved','cancelled') then
    update helper.reservations set state='cancelled' where id=reservation returning * into r;
    return r;
  end if;
  if (a.approved and generation=a.parent_attempt and ts<a.deadline and r.tools <@ a.tools)
      is not true then return denied; end if;
  if action='settle' and r.state='settled' and actual=r.charged then return r; end if;
  if r.state <> 'reserved' then return denied; end if;
  if helper.remaining(a,ts)<0 then return denied; end if;
  if action='retry' and actual is null and r.attempt<3 then
    update helper.reservations set attempt=attempt+1 where id=reservation returning * into r;
  elsif action='settle' and actual between 0 and r.cents then
    update helper.reservations set state='settled',charged=actual where id=reservation returning * into r;
  else
    return denied;
  end if;
  return r;
end $$;

revoke all on all tables in schema helper from public;
revoke execute on all functions in schema helper from public;
commit;
