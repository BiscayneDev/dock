-- Preserve failed chat attempts without adding a synthetic assistant message.
begin;
create or replace function public.beacon_chat_failure(p_workspace uuid,p_conversation uuid,p_run text)
returns void language sql security definer set search_path='' as $$
 update public.messages m set meta=m.meta||'{"beaconFailed":true}'::jsonb
 from public.conversations c join public.workspaces w on w.id=c.workspace_id
 where c.id=p_conversation and w.id=p_workspace and c.owner_id=auth.uid() and w.owner_id=auth.uid()
 and m.conversation_id=c.id and m.role='user' and m.meta->>'runId'=p_run
 and m.created_at>now()-interval '30 minutes'
$$;
revoke all on function public.beacon_chat_failure(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.beacon_chat_failure(uuid,uuid,text) to authenticated;

create or replace function public.beacon_outcomes(p_workspace uuid,p_owner uuid)
returns table(id uuid,agent text,at_time timestamptz,status text,surface text,events jsonb,negative boolean,
  task text, cohort bigint, review jsonb, signals jsonb)
language sql stable security definer set search_path='' set statement_timeout='5s' as $$
with history as materialized (
  select * from public.beacon_quality(p_workspace,p_owner)
), catalog as materialized (
  select lower(repo) as slug from public.beacon_targets where workspace_id=p_workspace and owner_id=p_owner
)
select h.id,h.agent,h.at_time,h.status,h.surface,h.events,h.negative,h.task,h.cohort,h.review,
 h.signals||jsonb_build_object(
  'staged',exists(select 1 from public.task_run_events e where e.run_id=h.id and h.surface='Work' and e.kind='github_proposal'),
  'repositoryReferences',case when m.meta->'toolsUsed'?'github_activity' and not (m.meta?'beacon')
   then (select count(distinct slug) from catalog
     where strpos(lower(m.content),slug)>0
       or (length(split_part(slug,'/',2))>=5 and
         (strpos(lower(m.content),chr(96)||split_part(slug,'/',2)||chr(96))>0
          or strpos(lower(m.content),'**'||split_part(slug,'/',2)||'**')>0)))
   else 0 end)
from history h left join public.messages m on h.surface='Chat' and h.id=m.id
union all
select u.id,u.agent,u.created_at,'failed','Chat','[]'::jsonb,false,'Interrupted chat',-1::bigint,null::jsonb,'{}'::jsonb
from public.messages u join public.conversations c on c.id=u.conversation_id join public.workspaces w on w.id=c.workspace_id
where w.id=p_workspace and w.owner_id=p_owner and c.owner_id=p_owner and u.role='user'
 and u.meta->>'beaconFailed'='true' and u.created_at>=now()-interval '30 days'
 and not exists(select 1 from public.messages a where a.conversation_id=u.conversation_id
    and a.role='assistant' and a.meta->>'runId'=u.meta->>'runId')
order by 3 desc,1 limit 500
$$;
revoke all on function public.beacon_outcomes(uuid,uuid) from public,anon,authenticated;
grant execute on function public.beacon_outcomes(uuid,uuid) to service_role;
commit;
