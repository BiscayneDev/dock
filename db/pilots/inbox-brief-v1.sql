-- Local integration only, after migrations 0007, 0008_connector and 0009_task_assignments.
-- A trusted fixture operator binds a specific opt-in. The caller cannot create grants.
begin;
create table public.inbox_brief_grants (
  watch uuid primary key,
  connection_id uuid not null references public.dock_connections on delete cascade,
  dinghy_owner uuid not null,
  account text not null check (account = 'fixture-inbox'),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
-- Keep tombstones even after the proposal or grant is removed.
create table public.inbox_brief_receipts (
  occurrence uuid primary key,
  watch uuid not null,
  connection_id uuid not null,
  workspace_id uuid not null,
  owner_id uuid not null,
  dinghy_owner uuid not null,
  account text not null,
  brief_id uuid unique references public.project_briefs on delete set null
);
alter table public.inbox_brief_grants enable row level security;
alter table public.inbox_brief_receipts enable row level security;
revoke all on public.inbox_brief_grants,public.inbox_brief_receipts from public,anon,authenticated;

create function public.stage_inbox_brief_v1(
  p_connection uuid, p_owner uuid, p_hash text, p_event jsonb, p_proposal jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  event_id uuid := (p_event->>'occurrence')::uuid;
  watch_id uuid := (p_event->>'watch')::uuid;
  workspace uuid := (p_event->>'workspace')::uuid;
  sender uuid := (p_event->>'owner')::uuid;
  receipt public.inbox_brief_receipts;
  proposal_id uuid;
  replay boolean;
begin
  -- Fence token rotation, unlink, grant cancellation and workspace transfer until commit.
  perform 1 from public.dock_connections c
    join public.workspaces w on w.id=c.workspace_id and w.owner_id=c.owner_id
    join public.inbox_brief_grants g on g.connection_id=c.id
    where c.id=p_connection and c.owner_id=p_owner and c.workspace_id=workspace
      and c.link_ref=p_event->>'link' and c.token_hash=p_hash and c.revoked_at is null
      and (c.dinghy_user_ref is null or c.dinghy_user_ref=sender::text)
      and g.watch=watch_id and g.dinghy_owner=sender and g.account=p_event->>'account'
      and g.revoked_at is null and g.expires_at>clock_timestamp()
    for share of c,w,g;
  if not found then raise exception 'inactive grant' using errcode='42501'; end if;

  insert into public.inbox_brief_receipts(occurrence,watch,connection_id,workspace_id,owner_id,dinghy_owner,account)
    values(event_id,watch_id,p_connection,workspace,p_owner,sender,p_event->>'account')
    on conflict(occurrence) do nothing;
  replay := not found;
  if replay then
    select * into strict receipt from public.inbox_brief_receipts
      where occurrence=event_id and watch=watch_id and connection_id=p_connection
        and workspace_id=workspace and owner_id=p_owner and dinghy_owner=sender and account=p_event->>'account';
    select id into strict proposal_id from public.project_briefs
      where id=receipt.brief_id and workspace_id=workspace and owner_id=p_owner and state='proposed'
        and run_id is null for share;
  else
    -- Same proposal and ledger shape as createBriefs, committed with the idempotency record.
    insert into public.project_briefs(workspace_id,owner_id,agent_key,goal,context,deliverables,
        assignments,budget_cents,risk_flags,state)
      values(workspace,p_owner,p_proposal->>'agentKey',p_proposal->>'goal',p_proposal->>'context',
        p_proposal->'deliverables',p_proposal->'assignments',(p_proposal->>'budgetCents')::integer,
        array(select jsonb_array_elements_text(p_proposal->'riskFlags')),'proposed')
      returning id into proposal_id;
    insert into public.ledger_entries(workspace_id,owner_id,brief_id,kind,agent_key,summary)
      values(workspace,p_owner,proposal_id,'brief_proposed',p_proposal->>'agentKey',p_proposal->>'goal');
    update public.inbox_brief_receipts set brief_id=proposal_id where occurrence=event_id;
  end if;
  return jsonb_build_object('workspace',workspace,'occurrence',event_id,'briefId',proposal_id,
    'state','proposed','spentCents',0,'replayed',replay);
end $$;
revoke all on function public.stage_inbox_brief_v1(uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.stage_inbox_brief_v1(uuid,uuid,text,jsonb,jsonb) to service_role;
commit;
