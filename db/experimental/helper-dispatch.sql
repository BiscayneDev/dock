-- Disposable only, after helper-reservations.sql. Owner-only synthetic fixtures.
-- Commit dispatch before releasing the process slot; the root stays running
-- under its original logical lease. No connection or transaction spans work.
begin;
create table helper.jobs (
  reservation_id uuid primary key references helper.reservations(id),
  workspace_id uuid not null, project_id uuid not null, owner_id uuid not null,
  worker text not null, generation integer not null, attempt integer not null,
  payload jsonb not null,
  claim_token uuid, claim_until timestamptz,
  evidence jsonb, consumed boolean not null default false,
  check ((claim_token is null) = (claim_until is null)),
  check (not consumed or evidence is not null)
);

create function helper.dispatch(p uuid, workspace uuid, project uuid, generation integer,
  k text, amount integer, job jsonb) returns uuid
language plpgsql set search_path = pg_catalog as $$
declare
  r helper.reservations;
  j helper.jobs;
begin
  if (jsonb_typeof(job)='object' and octet_length(job::text)<=65536
      and jsonb_typeof(job->'query')='string' and jsonb_typeof(job->'files')='array')
      is not true then return null; end if;
  r := helper.reserve(p,workspace,project,generation,k,amount,array['grep']);
  if r.state not in ('reserved','settled') then return null; end if;
  select * into j from helper.jobs where reservation_id=r.id;
  if found then
    if j.payload=job and (helper.lock_job(r.id)).reservation_id is not null then return r.id; end if;
    return null;
  end if;
  if r.state <> 'reserved' then return null; end if;
  insert into helper.jobs(reservation_id,workspace_id,project_id,owner_id,worker,generation,attempt,payload)
    select r.id,workspace,project,a.owner_id,a.worker,generation,r.attempt,job
    from helper.allocations a where parent_id=p;
  return r.id;
end $$;

-- Discover the immutable parent id only, then re-read under #35's lock order.
-- The original reservation TTL also bounds delivery of settled evidence.
create function helper.lock_job(reservation uuid) returns helper.jobs
language plpgsql set search_path = pg_catalog as $$
declare
  a helper.allocations;
  j helper.jobs;
  ts timestamptz;
begin
  a := helper.lock_parent((select parent_id from helper.reservations where id=reservation));
  ts := clock_timestamp();
  if a.approved is not true or ts>=a.deadline or helper.remaining(a,ts)<0 then return null; end if;
  select x.* into j from helper.jobs x join helper.reservations r on r.id=x.reservation_id
    where r.id=reservation and r.parent_id=a.parent_id and r.expires_at>ts
      and r.state=case when x.evidence is null then 'reserved' else 'settled' end
      and r.tools=array['grep'] and r.tools <@ a.tools and r.attempt=x.attempt
      and r.parent_attempt=x.generation and x.generation=a.parent_attempt
      and (x.workspace_id,x.project_id,x.owner_id,x.worker)=(a.workspace_id,a.project_id,a.owner_id,a.worker);
  return j;
end $$;

create function helper.claim_job(reservation uuid) returns table(token uuid,job jsonb)
language plpgsql set search_path = pg_catalog as $$
declare
  j helper.jobs := helper.lock_job(reservation);
  r helper.reservations;
begin
  if j.reservation_id is null or j.evidence is not null or j.claim_until>clock_timestamp() then return; end if;
  select * into r from helper.reservations where id=reservation;
  if j.claim_token is not null then
    r := helper.transition(r.parent_id,reservation,j.generation,j.attempt,'retry',null);
    if r.state<>'reserved' then return; end if;
  end if;
  token := gen_random_uuid();
  job := j.payload;
  update helper.jobs set claim_token=token, attempt=r.attempt,
    claim_until=least(r.expires_at,clock_timestamp()+interval '15 seconds') where reservation_id=reservation;
  return next;
end $$;

create function helper.complete_job(reservation uuid, token uuid, evidence jsonb, actual integer)
returns boolean language plpgsql set search_path = pg_catalog as $$
declare
  j helper.jobs := helper.lock_job(reservation);
  r helper.reservations;
begin
  if (j.claim_token=token and jsonb_typeof(evidence->'hits')='array'
      and octet_length(evidence::text)<=32768) is not true then return false; end if;
  select * into r from helper.reservations where id=reservation;
  if j.evidence is not null then return (j.evidence=evidence and r.charged=actual) is true; end if;
  if j.claim_until<=clock_timestamp() then return false; end if;
  r := helper.transition(r.parent_id,reservation,j.generation,j.attempt,'settle',actual);
  if r.state<>'settled' then return false; end if;
  update helper.jobs set evidence=$3 where reservation_id=reservation;
  return true;
end $$;

create function helper.resume_job(reservation uuid) returns jsonb
language plpgsql set search_path = pg_catalog as $$
declare
  j helper.jobs := helper.lock_job(reservation);
begin
  if j.evidence is null or j.consumed then return null; end if;
  update helper.jobs set consumed=true where reservation_id=reservation;
  return j.evidence;
end $$;

-- Absolute, monotone parent hold (not a delta): retrying the same commitment
-- cannot double-charge or release funds. No changes to the public run.
create function helper.commit_parent(p uuid, generation integer, total_held integer)
returns boolean language plpgsql set search_path = pg_catalog as $$
declare
  a helper.allocations := helper.lock_parent(p);
  ts timestamptz := clock_timestamp();
begin
  if (a.approved and ts<a.deadline and generation=a.parent_attempt and total_held>=a.parent_held
      and total_held::bigint-a.parent_held<=helper.remaining(a,ts)) is not true then return false; end if;
  update helper.allocations set parent_held=total_held where parent_id=p;
  return true;
end $$;

revoke all on all tables in schema helper from public;
revoke execute on all functions in schema helper from public;
commit;
