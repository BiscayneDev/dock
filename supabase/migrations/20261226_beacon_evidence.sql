-- Project existing traces on read. Deletions, review changes and withdrawals
-- take effect immediately. No new transcript, billing ledger or training store.
begin;
create or replace function public.beacon_evidence(p_workspace uuid,p_owner uuid)
returns table(id uuid,agent text,at_time timestamptz,status text,surface text,events jsonb,negative boolean)
language sql stable security definer set search_path='' set statement_timeout='3s' as $$
with scope as (
 select w.id from public.workspaces w where w.id=p_workspace and w.owner_id=p_owner
), jobs as (
 select r.* from public.task_runs r join scope s on s.id=r.workspace_id
 where r.owner_id=p_owner and r.status in ('succeeded','failed','cancelled')
 and r.finished_at>=now()-interval '30 days'
 order by r.finished_at desc limit 500
), chats as (
 select m.id,m.agent,m.created_at,m.meta from public.messages m
 join public.conversations c on c.id=m.conversation_id join scope s on s.id=c.workspace_id
 where c.owner_id=p_owner and m.role='assistant' and m.meta->'trace'->'run'->>'status'='completed'
 and m.created_at>=now()-interval '30 days'
 order by m.created_at desc limit 500
)
select r.id,r.agent_key,r.finished_at,r.status,
 case when r.payload?'tinker' then 'Tinker' else 'Work' end,
 case when r.model='dock/tracker-v1' then '[{"kind":"model_call","data":{"costUsd":0}}]'::jsonb else (select jsonb_agg(jsonb_build_object('kind',e.kind,'data',case e.kind
 when 'beacon' then e.data
 when 'model_call' then jsonb_build_object('costUsd',e.data->'costUsd','estimated',e.data->'estimated',
 'costCents',e.data->'costCents','criticCostUsd',e.data->'criticCostUsd','role',e.data->'role')
 else jsonb_build_object('tool',e.data->'tool') end) order by e.created_at)
 from public.task_run_events e where e.run_id=r.id and e.kind in ('beacon','tool_call','tool_error','model_call'))
 end,
 coalesce(v.rating='change' and v.share and v.output_hash=encode(sha256(convert_to(r.output,'UTF8')),'hex'),false)
from jobs r left join lateral (
 select rating,share,output_hash from public.learning_reviews l where l.workspace_id=p_workspace
 and l.actor_id=p_owner and l.run_id=r.id order by revision desc limit 1
) v on true
union all
select m.id,m.agent,m.created_at,'succeeded','Chat',jsonb_build_array(
 jsonb_build_object('kind','beacon','data',m.meta->'beacon'),
 jsonb_build_object('kind','chat_tools','data',jsonb_build_object('tools',m.meta->'toolsUsed')),
 jsonb_build_object('kind','model_call','data',jsonb_build_object('costUsd',m.meta#>'{trace,run,telemetry,costUsd}'))
),false from chats m
order by 3 desc limit 500
$$;
revoke execute on function public.beacon_evidence(uuid,uuid) from public,anon,authenticated;
grant execute on function public.beacon_evidence(uuid,uuid) to service_role;
commit;
