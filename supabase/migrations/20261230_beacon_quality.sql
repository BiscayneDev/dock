-- A single bounded snapshot for guidance and comparisons. All joins inherit
-- the verified owner/workspace from beacon_comparisons. No transcript copies.
begin;
create or replace function public.beacon_quality(p_workspace uuid,p_owner uuid)
returns table(id uuid,agent text,at_time timestamptz,status text,surface text,events jsonb,negative boolean,
  task text, cohort bigint, review jsonb, signals jsonb)
language sql stable security definer set search_path='' set statement_timeout='5s' as $$
with history as materialized (
  select * from public.beacon_comparisons(p_workspace,p_owner)
)
select h.*,jsonb_build_object(
 'present',coalesce(length(btrim(coalesce(r.output,m.content)))>0,false),
 'critic',case when cr.data?'outputHash' and cr.data->>'outputHash' is distinct from
    encode(sha256(convert_to(r.output,'UTF8')),'hex') then '{"unavailable":true}'::jsonb
    else cr.data - 'rawSample' || case when cr.data?'rawSample' then '{"unavailable":true}'::jsonb else '{}'::jsonb end end,
 'preview',p.passed,'action',dec.action,'duplicate',dec.duplicate,
 'reply',case when m.meta#>>'{beacon,digest}'=encode(sha256(convert_to(m.content,'UTF8')),'hex')
              then m.meta#>'{beacon,assessment}' end,
 'missing',exists(select 1 from public.task_run_events e where e.run_id=r.id and e.kind='proposal_missing'),
 'published',exists(select 1 from public.task_run_events e where e.run_id=r.id and e.kind='github_executed'
             and e.data->>'url' like 'https://github.com/%' and e.data->>'decisionId'=dec.decision_id::text)
)
from history h
left join public.task_runs r on h.surface<>'Chat' and r.id=h.id and r.workspace_id=p_workspace and r.owner_id=p_owner
left join public.messages m on h.surface='Chat' and m.id=h.id
left join public.tinker_preview_checks p on h.surface='Tinker' and p.run_id=r.id
 and p.workspace_id=p_workspace and p.owner_id=p_owner and p.output_hash=encode(sha256(convert_to(r.output,'UTF8')),'hex')
left join lateral (
 select e.data from public.task_run_events e where e.run_id=r.id and e.kind='cross_model_critique'
 and (r.started_at is null or e.created_at>=r.started_at) order by e.created_at desc limit 1
) cr on true
left join lateral (
 select d.id as decision_id,v.verdict as action,
  coalesce(v.reason ~* 'reliability[- ]test duplicate',false) as duplicate
 from public.decisions d join public.decision_verdicts v on v.decision_id=d.id
  and v.workspace_id=d.workspace_id and v.actor_id=p_owner and v.artifact_hash=d.artifact_hash and v.status=d.status
 where d.requested_by_run=r.id and d.workspace_id=p_workspace and d.owner_id=p_owner and d.kind in ('approval','review')
 and v.verdict in ('approve','edit_accept','request_changes')
 order by (v.verdict='request_changes') desc,v.created_at desc limit 1
) dec on true
order by h.at_time desc,h.id
$$;
revoke all on function public.beacon_quality(uuid,uuid) from public,anon,authenticated;
grant execute on function public.beacon_quality(uuid,uuid) to service_role;
commit;
