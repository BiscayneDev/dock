-- Dashboard-only extension of Beacon's owner-scoped trace projection.
-- Never return prompts or outputs. Only the current opted-in review of the
-- exact output is projected for server-side Loft validation.
begin;
create or replace function public.beacon_comparisons(p_workspace uuid,p_owner uuid)
returns table(id uuid,agent text,at_time timestamptz,status text,surface text,events jsonb,negative boolean,
  task text, cohort bigint, review jsonb)
language sql stable security definer set search_path='' set statement_timeout='5s' as $$
with history as materialized (
  select * from public.beacon_evidence(p_workspace,p_owner)
), facts as (
  select h.*,r.project_id as project,r.payload->>'prompt' as prompt,r.output,
    case when r.model='dock/tracker-v1' then 'Instant tracker'
         when h.surface='Tinker' and r.payload#>>'{tinker,parentRunId}' is not null then 'Revise app'
         when h.surface='Tinker' then 'Create app'
         when r.payload->>'requiresProposal'='true' then 'Code proposal'
         when r.payload?'connector' then 'Connector task'
         when r.payload->>'mode'='plan' then 'Plan'
         when r.payload->>'mode'='explore' then 'Explore'
         else 'Build' end as workflow,
    r.payload->>'mode' as mode
  from history h join public.task_runs r on h.surface<>'Chat' and r.id=h.id
  where r.workspace_id=p_workspace and r.owner_id=p_owner
  union all
  select h.*,c.project_id,q.content,m.content,'Chat','chat'
  from history h join public.messages m on h.surface='Chat' and m.id=h.id
  join public.conversations c on c.id=m.conversation_id
  left join lateral (
    select u.content from public.messages u where u.conversation_id=c.id and u.role='user'
     and u.meta->>'runId'=m.meta->>'runId' and u.created_at<=m.created_at
    order by u.created_at desc limit 1
  ) q on true
  where c.owner_id=p_owner and c.workspace_id=p_workspace
), typed as (
  select f.*,case
    when prompt ~* '\m(github|commits?|pull requests?|repos?|repositories|repository)\M' then 'GitHub'
    when prompt ~* '\m(crm|pipeline|tracker|contacts?|leads?)\M' then 'Tracking'
    when prompt ~* '\m(estimate|pricing|calculator|quotes?|invoice|deposit)\M' then 'Pricing'
    when prompt ~* '\m(game|games|score|playable)\M' then 'Games'
    when prompt ~* '\m(research|competitors?|market|search)\M' then 'Research'
    when prompt ~* '\m(knowledge|memory|documentation|docs)\M' then 'Knowledge'
    when prompt ~* '\m(calendar|schedule|meetings?)\M' then 'Calendar'
    when prompt ~* '\m(email|gmail|inbox)\M' then 'Email'
    when prompt ~* '\m(webpage|website|landing page|homepage)\M' then 'Website'
    end as topic,
    case when prompt ~* '\m(fix|repair|debug)\M' then 'Fix'
         when prompt ~* '\m(add|implement|change|update|build|make|create)\M' then 'Create or change'
         when prompt ~* '\m(summarize|summary|recap)\M' then 'Summarize'
         when prompt ~* '\m(compare|analyze|assess|review)\M' then 'Analyze'
         else 'Lookup' end as intent
  from facts f
)
select t.id,t.agent,t.at_time,t.status,t.surface,t.events,t.negative,
 concat_ws(' · ',workflow,case when workflow='Chat' then intent end,coalesce(topic,'Same request')),
 dense_rank() over(order by t.agent,t.surface,project,workflow,mode,intent,topic,
    floor(log(2,greatest(length(prompt),1)::numeric)),
    case when nullif(trim(prompt),'') is null then t.id::text
         when topic is null then encode(sha256(convert_to(lower(trim(prompt)),'UTF8')),'hex') end),
 case when v.share and v.rating in ('useful','change') and t.status='succeeded'
   and v.output_hash=encode(sha256(convert_to(t.output,'UTF8')),'hex')
   then jsonb_build_object('rating',v.rating,'revision',v.revision,'lesson',v.lesson,'output_hash',v.output_hash) end
from typed t
left join lateral (
  select revision,rating,lesson,output_hash,share from (
    select revision,rating,lesson,output_hash,share from public.learning_reviews
     where t.surface<>'Chat' and workspace_id=p_workspace and actor_id=p_owner and run_id=t.id
    union all
    select revision,rating,lesson,output_hash,share from public.chat_learning_reviews
     where t.surface='Chat' and workspace_id=p_workspace and actor_id=p_owner and message_id=t.id
  ) versions order by revision desc limit 1
) v on true
order by t.at_time desc,t.id
$$;
revoke all on function public.beacon_comparisons(uuid,uuid) from public,anon,authenticated;
grant execute on function public.beacon_comparisons(uuid,uuid) to service_role;
commit;
