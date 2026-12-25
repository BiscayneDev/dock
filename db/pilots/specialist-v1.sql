-- Review only. Apply after 0021 and 0022 on a disposable database.
begin;
alter table public.project_briefs add column specialist_fence uuid;
alter table public.task_runs add column specialist_fence uuid;

-- Never adopt a previously unprotected marker by guessing its provenance.
do $$ begin
  if exists(select 1 from public.task_runs where payload ? 'specialistReceipt') then
    raise exception 'reconcile pre-existing specialist markers before installation';
  end if;
end $$;

create policy specialist_task_insert on public.task_runs as restrictive for insert to authenticated
  with check (specialist_fence is null and not (payload ? 'specialistReceipt'));
create policy specialist_task_update on public.task_runs as restrictive for update to authenticated
  using (specialist_fence is null) with check (specialist_fence is null and not (payload ? 'specialistReceipt'));
create policy specialist_task_delete on public.task_runs as restrictive for delete to authenticated using (specialist_fence is null);
create policy specialist_brief_insert on public.project_briefs as restrictive for insert to authenticated with check (specialist_fence is null);
create policy specialist_brief_update on public.project_briefs as restrictive for update to authenticated
  using (specialist_fence is null) with check (specialist_fence is null);
create policy specialist_brief_delete on public.project_briefs as restrictive for delete to authenticated using (specialist_fence is null);
create policy specialist_ledger_insert on public.ledger_entries as restrictive for insert to authenticated
  with check (not exists (select 1 from public.project_briefs b where b.id=brief_id and b.specialist_fence is not null)
    and not exists (select 1 from public.task_runs r where r.id=run_id and r.specialist_fence is not null));

-- Serialize source moves against reservation. The RPC caller is the service,
-- but the current membership and conversation must still agree with the owner.
create function public.specialist_source_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='conversations' then
    if exists(select 1 from public.project_briefs b where b.conversation_id=old.id
              and b.specialist_fence is not null and b.state in ('approved','running')) then
      raise exception 'active specialist work';
    end if;
    if tg_op='DELETE' then return old; end if;
  elsif new.specialist_fence is not null then
    perform 1 from public.workspace_members m where m.workspace_id=new.workspace_id and m.user_id=new.owner_id and m.role='owner' for share;
    if not found then raise exception 'owner required'; end if;
    perform 1 from public.conversations c where c.id=new.conversation_id and c.workspace_id=new.workspace_id
      and c.owner_id=new.owner_id and c.project_id is not distinct from new.project_id for update;
    if not found then raise exception 'source changed'; end if;
  end if;
  return new;
end $$;
create trigger specialist_source before update of project_id,workspace_id,owner_id or delete on public.conversations
  for each row execute function public.specialist_source_v1();
create trigger specialist_reserve before update of specialist_fence,state on public.project_briefs
  for each row execute function public.specialist_source_v1();

-- The request body carries the complete approved snapshot. Do not put prompt
-- text in URL filters. The conditional write and source guard share one lock.
create function public.reserve_specialist_v1(p_run uuid,p_snapshot jsonb)
returns timestamptz language plpgsql security invoker set search_path='' as $$
declare stamp timestamptz;
begin
  if p_run is null or jsonb_array_length(p_snapshot->'assignments') <> 1 then return null; end if;
  update public.project_briefs b set state='approved',decided_at=null,specialist_fence=p_run,updated_at=clock_timestamp()
   where b.id=(p_snapshot->>'id')::uuid and b.workspace_id=(p_snapshot->>'workspaceId')::uuid
     and b.owner_id=(p_snapshot->>'ownerId')::uuid and b.conversation_id=(p_snapshot->>'conversationId')::uuid
     and b.project_id is not distinct from (p_snapshot->>'projectId')::uuid
     and b.updated_at=(p_snapshot->>'updatedAt')::timestamptz and b.state='proposed'
     and b.run_id is null and b.specialist_fence is null
     and b.budget_cents=(p_snapshot->>'budgetCents')::integer and b.agent_key=p_snapshot->>'agentKey'
     and b.assignments=p_snapshot->'assignments' and b.goal=p_snapshot->>'goal'
     and b.context=p_snapshot->>'context' and b.deliverables=p_snapshot->'deliverables'
     and to_jsonb(b.risk_flags)=p_snapshot->'riskFlags'
   returning updated_at into stamp;
  return stamp;
end $$;
revoke all on function public.reserve_specialist_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.reserve_specialist_v1(uuid,jsonb) to service_role;

-- Reject old direct leases (post-response runner, connector and SSE), including
-- service-role writes. Only the versioned claim below opens this transaction.
create function public.specialist_lease_v1() returns trigger language plpgsql set search_path='' as $$
begin
  if (new.payload ? 'specialistReceipt') is distinct from (new.specialist_fence is not null)
    or (new.specialist_fence is not null and (new.payload->'specialistReceipt' is distinct from '1'::jsonb
        or new.payload->>'briefId' is distinct from new.specialist_fence::text)) then raise exception 'invalid specialist binding'; end if;
  if tg_op='UPDATE' and old.specialist_fence is not null then
    if (old.id,old.workspace_id,old.owner_id,old.project_id,old.agent_key,old.model,old.budget_cents,old.payload,old.specialist_fence)
      is distinct from (new.id,new.workspace_id,new.owner_id,new.project_id,new.agent_key,new.model,new.budget_cents,new.payload,new.specialist_fence)
      then raise exception 'immutable specialist task'; end if;
    if new.status='leased' and old.status='queued' and current_setting('dock.specialist_claim',true) is distinct from new.id::text
      then raise exception 'versioned claim required'; end if;
  end if;
  return new;
end $$;
create trigger specialist_lease before insert or update on public.task_runs for each row execute function public.specialist_lease_v1();

create function public.specialist_authorized_v1(p_run uuid, p_worker text, p_attempt integer)
returns boolean language sql security invoker set search_path='' as $$
  select exists(
    select 1 from public.task_runs r join public.project_briefs b on b.id=r.specialist_fence
    join public.workspace_members m on m.workspace_id=b.workspace_id and m.user_id=b.owner_id and m.role='owner'
    join public.conversations c on c.id=b.conversation_id and c.owner_id=b.owner_id and c.workspace_id=b.workspace_id
    where r.id=p_run and b.specialist_fence=r.id and b.run_id=r.id and b.state='running' and b.decided_at is not null
      and (b.project_id is null or exists(select 1 from public.projects p where p.id=b.project_id and p.workspace_id=b.workspace_id))
      and b.owner_id=r.owner_id and b.workspace_id=r.workspace_id and r.actor_kind='owner' and r.acting_as=b.owner_id
      and b.project_id is not distinct from r.project_id and c.project_id is not distinct from r.project_id
      and r.payload->>'conversationId'=c.id::text and r.payload->>'mode'='build' and r.target='cloud'
      and jsonb_array_length(b.assignments)=1 and r.agent_key=coalesce(b.assignments->0->>'agentKey',b.agent_key)
      and r.budget_cents between 1 and b.budget_cents and r.payload->'dependsOnRunIds'='[]'::jsonb
      and exists(select 1 from public.task_run_events e where e.run_id=r.id and e.kind='queued')
      and ((p_worker is null and p_attempt is null and r.status in ('queued','succeeded','failed','cancelled'))
        or (r.status in ('leased','running') and r.lease_owner=p_worker and r.attempts=p_attempt and r.lease_until>clock_timestamp()))
  )
$$;

create function public.claim_specialist_v1(p_workspace uuid,p_worker text,p_lease_seconds integer,p_run uuid default null)
returns setof public.task_runs language plpgsql security invoker set search_path='' as $$
declare r public.task_runs;
begin
  if coalesce(length(p_worker),0) not between 1 and 200 or coalesce(p_lease_seconds,0) not between 10 and 900 then raise exception 'invalid lease'; end if;
  select * into r from public.task_runs t where t.workspace_id=p_workspace and t.specialist_fence is not null
    and (p_run is null or p_run=t.id) and t.status='queued' and t.attempts<t.max_attempts
    and public.specialist_authorized_v1(t.id,null,null)
    order by t.created_at for update skip locked limit 1;
  if not found then return; end if;
  perform set_config('dock.specialist_claim',r.id::text,true);
  update public.task_runs t set status='leased',lease_owner=p_worker,lease_until=now()+make_interval(secs=>p_lease_seconds),
    attempts=t.attempts+1,started_at=coalesce(t.started_at,now()),updated_at=now() where t.id=r.id returning * into r;
  perform set_config('dock.specialist_claim','',true);
  insert into public.task_run_events(run_id,kind,data) values(r.id,'leased',jsonb_build_object('worker',p_worker,'attempt',r.attempts));
  return next r;
end $$;
revoke all on function public.specialist_authorized_v1(uuid,text,integer),public.claim_specialist_v1(uuid,text,integer,uuid) from public,anon,authenticated;
grant execute on function public.specialist_authorized_v1(uuid,text,integer),public.claim_specialist_v1(uuid,text,integer,uuid) to service_role;

-- 0021 with only a candidate filter. Existing expiry recovery still handles
-- both protocols, including a worker lost on its last allowed attempt.
create or replace function public.claim_task_run(p_worker text, p_lease_seconds integer default 120)
returns setof public.task_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.task_runs;
begin
  if p_worker is null or char_length(p_worker) = 0 or char_length(p_worker) > 200 then
    raise exception 'invalid worker id';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 10 or p_lease_seconds > 900 then
    raise exception 'lease must be 10..900 seconds';
  end if;

  with recovered as (
    update public.task_runs t
       set status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
           error = case when t.attempts >= t.max_attempts then 'lease expired' else t.error end,
           finished_at = case when t.attempts >= t.max_attempts then now() else t.finished_at end,
           lease_owner = null,
           lease_until = null,
           updated_at = now()
     where t.status in ('leased', 'running') and t.lease_until < now()
    returning t.id, t.status, t.attempts, t.lease_owner
  )
  insert into public.task_run_events (run_id, kind, data)
  select id, 'lease_expired',
         jsonb_build_object('next_status', status, 'attempts', attempts, 'previous_worker', lease_owner)
    from recovered;

  update public.task_runs t
     set status = 'leased',
         lease_owner = p_worker,
         lease_until = now() + make_interval(secs => p_lease_seconds),
         attempts = t.attempts + 1,
         started_at = coalesce(t.started_at, now()),
         updated_at = now()
   where t.id = (
           select q.id from public.task_runs q
            where q.status = 'queued' and q.target = 'cloud'
              and q.specialist_fence is null and not (q.payload ? 'specialistReceipt')
              -- Every declared upstream run must have succeeded. Missing rows fail closed.
              and not exists (
                select 1
                  from jsonb_array_elements_text(
                         case
                           when jsonb_typeof(q.payload -> 'dependsOnRunIds') = 'array'
                             then q.payload -> 'dependsOnRunIds'
                           else '[]'::jsonb
                         end
                       ) as dep(run_id)
                  left join public.task_runs d on d.id::text = dep.run_id
                 where d.status is distinct from 'succeeded'
              )
            order by q.created_at
            for update skip locked
            limit 1
         )
     and t.status = 'queued'
  returning t.* into r;

  if found then
    insert into public.task_run_events (run_id, kind, data)
    values (r.id, 'leased', jsonb_build_object('worker', p_worker, 'attempt', r.attempts));
    return next r;
  end if;
  return;
end;
$$;

revoke all on function public.claim_task_run(text, integer) from public;
revoke all on function public.claim_task_run(text, integer) from anon;
revoke all on function public.claim_task_run(text, integer) from authenticated;
grant execute on function public.claim_task_run(text, integer) to service_role;

notify pgrst, 'reload schema';

commit;
