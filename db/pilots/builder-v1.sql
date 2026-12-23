-- Opt-in test migration. No production enrollment. Requires 0005, 0012, 0015 and 0022.
begin;
alter table public.task_runs add column builder_fence jsonb;
-- 0022 allows members to edit shared records. Reserve pilot state for the RPCs,
-- including prevention of an UPDATE that clears the marker or changes its parent.
create policy builder_run_insert on public.task_runs as restrictive for insert to authenticated
  with check (builder_fence is null and not (payload ? 'builderPilot'));
create policy builder_run_update on public.task_runs as restrictive for update to authenticated
  using (builder_fence is null) with check (builder_fence is null and not (payload ? 'builderPilot'));
create policy builder_run_delete on public.task_runs as restrictive for delete to authenticated using (builder_fence is null);
create policy builder_card_insert on public.decisions as restrictive for insert to authenticated
  with check (artifact_ref not like 'builder-pilot:%' and (requested_by_run is null or exists
    (select 1 from public.task_runs r where r.id=requested_by_run and r.builder_fence is null)));
create policy builder_card_update on public.decisions as restrictive for update to authenticated
  using (artifact_ref not like 'builder-pilot:%')
  with check (artifact_ref not like 'builder-pilot:%' and (requested_by_run is null or exists
    (select 1 from public.task_runs r where r.id=requested_by_run and r.builder_fence is null)));
create policy builder_card_delete on public.decisions as restrictive for delete to authenticated
  using (artifact_ref not like 'builder-pilot:%');
create policy builder_verdict_insert on public.decision_verdicts as restrictive for insert to authenticated
  with check (exists (select 1 from public.decisions d where d.id=decision_id and d.artifact_ref not like 'builder-pilot:%'));

-- Only the trusted service may supply a definition, receipt or price. The run row
-- serializes retries. The lease generation is checked as well as the worker name.
create function public.builder_write_v1(p_run uuid, p_workspace uuid, p_owner uuid,
  p_pin text, p_op text, p_body jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  r public.task_runs;
  f jsonb;
  s jsonb := p_body->'scope';
  a jsonb := p_body->'action';
  e jsonb := p_body->'receipt';
  prev text := p_body->>'previous';
  stage text;
  dest text;
  debit int;
  d uuid;
  old_event jsonb;
  calls jsonb;
  item jsonb;
  idx int;
begin
  if not exists(select 1 from public.workspace_members m
    where m.workspace_id=p_workspace and m.user_id=p_owner and m.role='owner' for share)
    or p_run is null or p_pin is null or p_pin !~ '^[0-9a-f]{64}$' then raise exception 'invalid owner or pin'; end if;
  if p_op='enroll' then
    if (s->>'run'=p_run::text and s->>'workspace'=p_workspace::text and s->>'owner'=p_owner::text
      and s->>'version'='dock.builder/1' and s->>'binding' ~ '^[0-9a-f]{64}$'
      and s->>'hash' ~ '^[0-9a-f]{64}$' and s->>'initialCommit' ~ '^[0-9a-f]{40}$'
      and (s->>'budgetCents')::int between 1 and 100
      and s->'capabilities'='["assert","draft","inspect","preview"]'::jsonb
      and p_body->>'engine'='nanocode-ts/405c3b6' and length(p_body->>'prompt') between 1 and 8000)
      is not true then raise exception 'invalid enrollment'; end if;
    -- Initial claim, two owner resumes and one interrupted lease. Ordinary jobs keep their default.
    insert into public.task_runs(max_attempts,id,workspace_id,owner_id,agent_key,target,payload,budget_cents,actor_kind,acting_as,builder_fence)
      values(4,p_run,p_workspace,p_owner,'builder','cloud',
        jsonb_build_object('builderPilot',true,'prompt',p_body->>'prompt'),(s->>'budgetCents')::int,'owner',p_owner,
        jsonb_build_object('pin',p_pin,'cursor',s->>'binding','stage','request','revision',0))
      on conflict(id) do nothing returning * into r;
    if found then
      insert into public.task_run_events(run_id,kind,data) values(p_run,'queued',
        jsonb_build_object('target','cloud','builderPin',p_pin,'scope',s,'engine',p_body->>'engine'));
      return to_jsonb(r);
    end if;
  end if;
  select * into strict r from public.task_runs where id=p_run and workspace_id=p_workspace and owner_id=p_owner
    and acting_as=p_owner and actor_kind='owner' and agent_key='builder' and target='cloud'
    and builder_fence->>'pin'=p_pin for update;
  f := r.builder_fence;
  if p_op='enroll' then
    if r.payload->>'prompt' is distinct from p_body->>'prompt' or not exists
      (select 1 from public.task_run_events where run_id=p_run and kind='queued' and data->'scope'=s)
      then raise exception 'enrollment conflict'; end if;
    return to_jsonb(r);
  end if;
  if prev is null then raise exception 'missing predecessor'; end if;
  if p_op='step' then
    select data into old_event from public.task_run_events where run_id=p_run and kind='builder_step' and data->>'id'=prev;
    if found then
      if old_event is distinct from e then raise exception 'conflicting retry'; end if;
      return jsonb_build_object('replayed',true);
    end if;
  end if;
  if (r.status='running' and r.lease_owner=p_body->>'worker' and r.lease_until>clock_timestamp()
    and r.attempts=(p_body->>'attempt')::int and r.attempts>=1
    and (r.attempts<=r.max_attempts or (p_op='finish' and p_body->>'status'='failed'))
    and f->>'cursor'=prev and r.spent_cents=(p_body->>'spent')::int) is not true
    then raise exception 'lease or predecessor changed'; end if;
  stage := f->>'stage';
  -- A lease can move to a machine without the SDK's SQLite files. Reserve
  -- each outbound request once, then record only meter data and a draft hash.
  if p_op in ('recover','reserve','price','checkpoint') then
    if stage is distinct from 'build' then raise exception 'outside build'; end if;
    calls := coalesce(f->'calls','[]'::jsonb);
    idx := jsonb_array_length(calls);
    if p_op='recover' then
      return jsonb_build_object('meter',calls,'result',f->'result');
    end if;
    if f ? 'result' then raise exception 'already checkpointed'; end if;
    if p_op='reserve' then
      if (idx<2 and idx=(p_body->>'index')::int and r.spent_cents+idx+1<=r.budget_cents
        and (idx=0 or (calls->0->>'status'='200' and (calls->0->>'costUsd')::numeric between 0 and 0.01)))
        is not true then raise exception 'conflicting or unpriced dispatch'; end if;
      f := f||jsonb_build_object('calls',calls||'[{"model":null,"status":null,"costUsd":null}]'::jsonb);
    elsif p_op='price' then
      item := p_body->'call';
      if (idx>0 and idx-1=(p_body->>'index')::int and calls->-1->'status'='null'::jsonb
        and jsonb_typeof(item->'status')='number' and (item->>'status')::int between 100 and 599
        and (item->'model'='null'::jsonb or (jsonb_typeof(item->'model')='string' and length(item->>'model') between 1 and 160))
        and (item->'costUsd'='null'::jsonb or (jsonb_typeof(item->'costUsd')='number'
          and (item->>'costUsd')::numeric>=0))
        and (item-'model'-'status'-'costUsd')='{}'::jsonb)
        is not true then raise exception 'invalid dispatch receipt'; end if;
      f := jsonb_set(f,'{calls,-1}',item);
    else
      item := p_body->'result';
      if (idx>0 and item->'meter'=calls and item->>'evidence' ~ '^[0-9a-f]{64}$'
        and (item-'meter'-'evidence'-'model'-'cents')='{}'::jsonb
        and item->>'model'=calls->-1->>'model' and jsonb_typeof(item->'cents')='number'
        and (item->>'cents')::numeric=(select ceil(sum((c->>'costUsd')::numeric)*100-0.000000001)
          from jsonb_array_elements(calls) c)
        and not exists(select 1 from jsonb_array_elements(calls) c
          where c->>'status' is distinct from '200' or c->>'costUsd' is null
             or c->>'model' is distinct from item->>'model'))
        is not true then raise exception 'invalid build checkpoint'; end if;
      f := f||jsonb_build_object('result',item);
    end if;
    update public.task_runs set builder_fence=f,updated_at=clock_timestamp() where id=p_run;
    return '{"stored":true}'::jsonb;
  end if;
  if p_op='renew' then
    update public.task_runs set lease_until=clock_timestamp()+interval '180 seconds',updated_at=clock_timestamp()
      where id=p_run;
    return '{"renewed":true}'::jsonb;
  end if;
  if p_op='finish' then
    if p_body->>'status'='succeeded' and stage='staged' then
      update public.task_runs set status='succeeded',output='Synthetic local preview',finished_at=clock_timestamp(),
        lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=p_run;
      insert into public.task_run_events(run_id,kind,data) values(p_run,'completed','{}');
    elsif p_body->>'status'='failed' then
      update public.task_runs set status='failed',error=p_body->>'error',finished_at=clock_timestamp(),
        lease_owner=null,lease_until=null,updated_at=clock_timestamp() where id=p_run;
      insert into public.task_run_events(run_id,kind,data) values(p_run,'failed',jsonb_build_object('error',p_body->>'error'));
    else raise exception 'invalid terminal state'; end if;
    return '{"finished":true}'::jsonb;
  end if;
  if p_op='park' then
    if (stage in ('consent','approval') and not (f ? 'decision') and a->>'actionId'=prev
      and a->>'type'='builder_'||stage and p_body->>'hash' ~ '^[0-9a-f]{64}$') is not true
      then raise exception 'invalid gate'; end if;
    insert into public.task_run_events(run_id,kind,data) values(p_run,'approval_requested',a);
    insert into public.decisions(workspace_id,owner_id,kind,title,summary,artifact_ref,artifact_hash,requested_by_run,options,expires_at)
      values(p_workspace,p_owner,'approval',case stage when 'consent' then 'Approve Builder spec' else 'Approve local preview' end,
        a->>'description','builder-pilot:'||p_run||':'||prev,p_body->>'hash',p_run,p_body->'options',
        (p_body->>'expires')::timestamptz) returning id into d;
    update public.task_runs set status='awaiting_approval',lease_owner=null,lease_until=null,updated_at=clock_timestamp(),
      builder_fence=f||jsonb_build_object('decision',d,'hash',p_body->>'hash') where id=p_run;
    return jsonb_build_object('decision',d);
  end if;
  if p_op='failure' then
    debit := (p_body->>'known')::int;
    if debit is null or debit<0 or p_body->>'kind' not in ('builder_unpriced','builder_invalid_meter','builder_blocked','builder_incomplete') then
      raise exception 'invalid failure'; end if;
    update public.task_runs set status='failed',error=p_body->>'kind',spent_cents=spent_cents+debit,
      lease_owner=null,lease_until=null,finished_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_run;
    insert into public.task_run_events(run_id,kind,data) values
      (p_run,p_body->>'kind',jsonb_build_object('previous',prev,'knownCents',debit,'meter',p_body->'meter')),
      (p_run,'failed',jsonb_build_object('error',p_body->>'kind'));
    return '{"failed":true}'::jsonb;
  end if;
  if stage='build' and (not (f ? 'result') or not (e @> (f->'result'))
      or e->'meter' is distinct from f->'calls' or e is null)
    then raise exception 'build checkpoint required'; end if;
  debit := (e->>'cents')::int;
  if (p_op='step' and e->>'id'=prev and e->>'previous'=prev and e->>'stage'=stage
    and p_body->>'next' ~ '^[0-9a-f]{64}$' and debit>=0 and r.spent_cents+debit<=r.budget_cents
    and exists(select 1 from public.task_run_events where run_id=p_run and kind='queued'
      and data->'scope'->>'binding'=e->>'binding')) is not true then raise exception 'bad receipt or budget'; end if;
  if stage in ('consent','approval') and (f->>'approved'='true' and e->>'actor'=p_owner::text
      and e->>'evidence'='approve') is not true then raise exception 'approval required'; end if;
  dest := case stage when 'request' then 'spec' when 'spec' then 'consent' when 'consent' then 'build'
    when 'build' then 'review' when 'review' then 'verify' when 'verify' then 'approval'
    when 'approval' then 'stage' when 'stage' then 'staged' end;
  if stage in ('review','verify') and p_body->>'destination'='build' and f->>'revision'='0' then
    dest := 'build';
    f := f||'{"revision":1}'::jsonb;
  end if;
  if dest is null or dest is distinct from p_body->>'destination' then raise exception 'invalid transition'; end if;
  insert into public.task_run_events(run_id,kind,data) values(p_run,'builder_step',e);
  update public.task_runs set spent_cents=spent_cents+debit, updated_at=clock_timestamp(),
    builder_fence=(f-'decision'-'approved'-'hash'-'calls'-'result')||jsonb_build_object('cursor',p_body->>'next','stage',dest)
    where id=p_run;
  return jsonb_build_object('replayed',false);
end;
$$;
revoke all on function public.builder_write_v1(uuid,uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.builder_write_v1(uuid,uuid,uuid,text,text,jsonb) to service_role;

-- Session checks and critic checks stay in the Inbox route. Only a trusted
-- service may forward that checked actor. Reconciliation requires durable proof.
create function public.builder_vote_v1(p_run uuid,p_workspace uuid,p_owner uuid,p_pin text,
  p_decision uuid,p_hash text,p_status text,p_reason text,p_reconcile boolean default false)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  r public.task_runs;
  d public.decisions;
  f jsonb;
  verdict_name text;
  event_name text;
  n int;
  approved boolean := p_status='approved';
begin
  if p_status is null or p_status not in ('approved','changes_requested') or p_reconcile is null
     or not exists(select 1 from public.workspace_members m
    where m.workspace_id=p_workspace and m.user_id=p_owner and m.role='owner' for share) then return false; end if;
  select * into r from public.task_runs where id=p_run and workspace_id=p_workspace and owner_id=p_owner
    and builder_fence->>'pin'=p_pin and acting_as=p_owner and actor_kind='owner' for update;
  if not found then return false; end if;
  f := r.builder_fence;
  if (f->>'decision'=p_decision::text and f->>'hash'=p_hash and f->>'stage' in ('consent','approval'))
    is not true then return false; end if;
  select * into d from public.decisions where id=p_decision and workspace_id=p_workspace and owner_id=p_owner
    and requested_by_run=p_run and kind='approval' and artifact_hash=p_hash and producer_id is distinct from p_owner
    and artifact_ref='builder-pilot:'||p_run||':'||(f->>'cursor') for update;
  if not found or not exists(select 1 from public.task_run_events where run_id=p_run and kind='approval_requested'
    and data->>'actionId'=f->>'cursor' and data->>'type'='builder_'||(f->>'stage')) then return false; end if;
  verdict_name := case when approved then 'approve' else 'request_changes' end;
  event_name := case when approved then 'approval_granted' else 'approval_rejected' end;
  select count(*) into n from public.decision_verdicts where decision_id=p_decision;
  if p_reconcile then
    if n<>1 or d.status<>p_status or d.decided_by is distinct from p_owner or d.decided_at is null
      or d.expires_at is null or d.decided_at>=d.expires_at or not exists(
        select 1 from public.decision_verdicts where decision_id=p_decision and workspace_id=p_workspace
          and actor_id=p_owner and status=p_status and verdict=verdict_name and artifact_hash=p_hash)
      then return false; end if;
  elsif n<>0 or d.status<>'pending' or d.expires_at is null or d.expires_at<=clock_timestamp()
    or r.status<>'awaiting_approval' or (not approved and nullif(btrim(p_reason),'') is null) then return false;
  end if;
  select count(*) into n from public.task_run_events where run_id=p_run and kind in ('approval_granted','approval_rejected')
    and data->>'actionId'=f->>'cursor';
  if n>0 and (not p_reconcile or n<>1 or not exists(select 1 from public.task_run_events
    where run_id=p_run and kind=event_name and data->>'actionId'=f->>'cursor')) then return false; end if;
  if r.status<>'awaiting_approval' then
    return p_reconcile and n=1 and r.status=case when approved then 'queued' else 'cancelled' end
      and f->>'approved'=approved::text;
  end if;
  if not p_reconcile then
    update public.decisions set status=p_status,decided_by=p_owner,decided_at=clock_timestamp(),updated_at=clock_timestamp()
      where id=p_decision;
    insert into public.decision_verdicts(decision_id,workspace_id,actor_id,verdict,status,artifact_hash,reason)
      values(p_decision,p_workspace,p_owner,verdict_name,p_status,p_hash,p_reason);
  end if;
  if n=0 then
    insert into public.task_run_events(run_id,kind,data)
      values(p_run,event_name,jsonb_build_object('actionId',f->>'cursor','amountCents',0));
  end if;
  update public.task_runs set status=case when approved then 'queued' else 'cancelled' end,
    builder_fence=f||jsonb_build_object('approved',approved),updated_at=clock_timestamp(),
    finished_at=case when not approved then clock_timestamp() end,error=case when not approved then 'rejected by owner' end
    where id=p_run;
  if not approved then
    insert into public.task_run_events(run_id,kind,data) values(p_run,'cancelled','{"reason":"rejected by owner"}');
  end if;
  return true;
end;
$$;
revoke all on function public.builder_vote_v1(uuid,uuid,uuid,text,uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.builder_vote_v1(uuid,uuid,uuid,text,uuid,text,text,text,boolean) to service_role;
commit;
notify pgrst,'reload schema';
