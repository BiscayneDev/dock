-- 0022_workspace_members.sql
-- Workspaces become multi-user at the database level.
--
-- Today every app table is scoped by workspaces.owner_id, so two people cannot share a
-- workspace. This migration introduces public.workspace_members as the source of truth for
-- membership and re-scopes RLS from "owner of the workspace" to "member of the workspace".
--
-- Invariants:
--   * workspace_members is the source of truth. (workspace_id, user_id) is the PK; role is
--     owner|admin|member. workspaces.owner_id stays as a compatibility column (it is no longer
--     unique) and is used only as a fallback in is_workspace_member()/workspace_role().
--   * Backfill and the AFTER INSERT trigger on workspaces are idempotent (on conflict do nothing),
--     so existing workspaces and newly created ones always have exactly one 'owner' row.
--   * is_workspace_member(p_workspace) is the single RLS predicate for workspace-scoped tables.
--     It is SECURITY DEFINER so policy evaluation never recurses through RLS on workspace_members.
--   * workspace_role(p_workspace) returns the caller's role, used to gate membership management.
--   * Tables whose client policies were read-only or append-only keep exactly those command sets;
--     only the ownership predicate is replaced with the membership one. Credential tables that
--     had no authenticated policy (service-role only) are untouched.
--   * invites.workspace_id is nullable so existing/legacy invites keep working.
--
-- Idempotent: every object is created or replaced conditionally, and every policy is dropped
-- before it is recreated. Safe to re-run.

begin;

-- ---------------------------------------------------------------------------
-- 1. Membership table
-- ---------------------------------------------------------------------------

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  invited_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index if not exists workspace_members_user_idx
  on public.workspace_members (user_id);

alter table public.workspace_members enable row level security;
revoke all on public.workspace_members from anon;
grant select, insert, update, delete on public.workspace_members to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Helper functions (created before the policies that reference them)
-- ---------------------------------------------------------------------------

-- True when auth.uid() is a member of the workspace, or (fallback, for rows that predate the
-- membership table / a workspace created outside the trigger) the workspace owner.
create or replace function public.is_workspace_member(p_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.workspace_members m
     where m.workspace_id = p_workspace
       and m.user_id = (select auth.uid())
  )
  or exists (
    select 1
      from public.workspaces w
     where w.id = p_workspace
       and w.owner_id = (select auth.uid())
  )
$$;

revoke all on function public.is_workspace_member(uuid) from public;
revoke all on function public.is_workspace_member(uuid) from anon;
grant execute on function public.is_workspace_member(uuid) to authenticated;

-- Caller's role in the workspace: 'owner' | 'admin' | 'member', or null when not a member.
-- Membership wins over the owner_id fallback so the table stays the source of truth.
create or replace function public.workspace_role(p_workspace uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select m.role
        from public.workspace_members m
       where m.workspace_id = p_workspace
         and m.user_id = (select auth.uid())
       limit 1
    ),
    case
      when exists (
        select 1
          from public.workspaces w
         where w.id = p_workspace
           and w.owner_id = (select auth.uid())
      ) then 'owner'
    end
  )
$$;

revoke all on function public.workspace_role(uuid) from public;
revoke all on function public.workspace_role(uuid) from anon;
grant execute on function public.workspace_role(uuid) to authenticated;

-- Membership is visible to other members. Only owners/admins may add, change or remove
-- members; a member may always remove their own row (leave the workspace).
drop policy if exists workspace_members_select_member on public.workspace_members;
create policy workspace_members_select_member on public.workspace_members
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

drop policy if exists workspace_members_insert_admin on public.workspace_members;
create policy workspace_members_insert_admin on public.workspace_members
  for insert to authenticated
  with check (public.workspace_role(workspace_id) in ('owner', 'admin'));

drop policy if exists workspace_members_update_admin on public.workspace_members;
create policy workspace_members_update_admin on public.workspace_members
  for update to authenticated
  using (public.workspace_role(workspace_id) in ('owner', 'admin'))
  with check (public.workspace_role(workspace_id) in ('owner', 'admin'));

drop policy if exists workspace_members_delete_admin on public.workspace_members;
create policy workspace_members_delete_admin on public.workspace_members
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    or public.workspace_role(workspace_id) in ('owner', 'admin')
  );

-- ---------------------------------------------------------------------------
-- 3. Backfill: one 'owner' row per existing workspace
-- ---------------------------------------------------------------------------

insert into public.workspace_members (workspace_id, user_id, role)
select w.id, w.owner_id, 'owner'
  from public.workspaces w
on conflict (workspace_id, user_id) do nothing;

-- ---------------------------------------------------------------------------
-- 4. Trigger: every new workspace gets its owner membership row
-- ---------------------------------------------------------------------------

create or replace function public.add_workspace_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.workspace_members (workspace_id, user_id, role)
  values (new.id, new.owner_id, 'owner')
  on conflict (workspace_id, user_id) do nothing;
  return new;
end;
$$;

revoke all on function public.add_workspace_owner_membership() from public;
revoke all on function public.add_workspace_owner_membership() from anon;
revoke all on function public.add_workspace_owner_membership() from authenticated;

drop trigger if exists add_workspace_owner_membership on public.workspaces;
create trigger add_workspace_owner_membership
  after insert on public.workspaces
  for each row execute function public.add_workspace_owner_membership();

-- ---------------------------------------------------------------------------
-- 5. workspaces.owner_id: keep the column, drop the one-workspace-per-user constraint
-- ---------------------------------------------------------------------------

alter table public.workspaces
  drop constraint if exists workspaces_owner_id_key;

-- ---------------------------------------------------------------------------
-- 6. invites: target workspace (nullable so legacy invites keep working)
-- ---------------------------------------------------------------------------

alter table public.invites add column if not exists workspace_id uuid;

alter table public.invites drop constraint if exists invites_workspace_id_fkey;
alter table public.invites
  add constraint invites_workspace_id_fkey
  foreign key (workspace_id) references public.workspaces(id) on delete set null;

create index if not exists invites_workspace_idx on public.invites (workspace_id);

-- ---------------------------------------------------------------------------
-- 7. Membership-scoped RLS for every workspace-scoped table
--    (drop old owner policies, recreate scoped to is_workspace_member(workspace_id))
-- ---------------------------------------------------------------------------

-- agents
drop policy if exists agents_all_owner on public.agents;
drop policy if exists agents_select_member on public.agents;
drop policy if exists agents_insert_member on public.agents;
drop policy if exists agents_update_member on public.agents;
drop policy if exists agents_delete_member on public.agents;
create policy agents_select_member on public.agents
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy agents_insert_member on public.agents
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy agents_update_member on public.agents
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy agents_delete_member on public.agents
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- projects
drop policy if exists projects_all_owner on public.projects;
drop policy if exists projects_select_member on public.projects;
drop policy if exists projects_insert_member on public.projects;
drop policy if exists projects_update_member on public.projects;
drop policy if exists projects_delete_member on public.projects;
create policy projects_select_member on public.projects
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy projects_insert_member on public.projects
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy projects_update_member on public.projects
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy projects_delete_member on public.projects
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- workspace_profile
drop policy if exists workspace_profile_all_owner on public.workspace_profile;
drop policy if exists workspace_profile_select_member on public.workspace_profile;
drop policy if exists workspace_profile_insert_member on public.workspace_profile;
drop policy if exists workspace_profile_update_member on public.workspace_profile;
drop policy if exists workspace_profile_delete_member on public.workspace_profile;
create policy workspace_profile_select_member on public.workspace_profile
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy workspace_profile_insert_member on public.workspace_profile
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy workspace_profile_update_member on public.workspace_profile
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy workspace_profile_delete_member on public.workspace_profile
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- workspace_rules
drop policy if exists workspace_rules_all_owner on public.workspace_rules;
drop policy if exists workspace_rules_select_member on public.workspace_rules;
drop policy if exists workspace_rules_insert_member on public.workspace_rules;
drop policy if exists workspace_rules_update_member on public.workspace_rules;
drop policy if exists workspace_rules_delete_member on public.workspace_rules;
create policy workspace_rules_select_member on public.workspace_rules
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy workspace_rules_insert_member on public.workspace_rules
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy workspace_rules_update_member on public.workspace_rules
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy workspace_rules_delete_member on public.workspace_rules
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- venture_profile
drop policy if exists venture_profile_all_owner on public.venture_profile;
drop policy if exists venture_profile_select_member on public.venture_profile;
drop policy if exists venture_profile_insert_member on public.venture_profile;
drop policy if exists venture_profile_update_member on public.venture_profile;
drop policy if exists venture_profile_delete_member on public.venture_profile;
create policy venture_profile_select_member on public.venture_profile
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy venture_profile_insert_member on public.venture_profile
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy venture_profile_update_member on public.venture_profile
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy venture_profile_delete_member on public.venture_profile
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- conversations
drop policy if exists conversations_all_owner on public.conversations;
drop policy if exists conversations_select_member on public.conversations;
drop policy if exists conversations_insert_member on public.conversations;
drop policy if exists conversations_update_member on public.conversations;
drop policy if exists conversations_delete_member on public.conversations;
create policy conversations_select_member on public.conversations
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy conversations_insert_member on public.conversations
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.conversations.workspace_id)));
create policy conversations_update_member on public.conversations
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.conversations.workspace_id)));
create policy conversations_delete_member on public.conversations
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- task_runs
drop policy if exists task_runs_all_owner on public.task_runs;
drop policy if exists task_runs_select_member on public.task_runs;
drop policy if exists task_runs_insert_member on public.task_runs;
drop policy if exists task_runs_update_member on public.task_runs;
drop policy if exists task_runs_delete_member on public.task_runs;
create policy task_runs_select_member on public.task_runs
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy task_runs_insert_member on public.task_runs
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.task_runs.workspace_id)));
create policy task_runs_update_member on public.task_runs
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.task_runs.workspace_id)));
create policy task_runs_delete_member on public.task_runs
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- devices
drop policy if exists devices_all_owner on public.devices;
drop policy if exists devices_select_member on public.devices;
drop policy if exists devices_insert_member on public.devices;
drop policy if exists devices_update_member on public.devices;
drop policy if exists devices_delete_member on public.devices;
create policy devices_select_member on public.devices
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy devices_insert_member on public.devices
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy devices_update_member on public.devices
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy devices_delete_member on public.devices
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- project_briefs
drop policy if exists project_briefs_all_owner on public.project_briefs;
drop policy if exists project_briefs_select_member on public.project_briefs;
drop policy if exists project_briefs_insert_member on public.project_briefs;
drop policy if exists project_briefs_update_member on public.project_briefs;
drop policy if exists project_briefs_delete_member on public.project_briefs;
create policy project_briefs_select_member on public.project_briefs
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy project_briefs_insert_member on public.project_briefs
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.project_briefs.workspace_id)));
create policy project_briefs_update_member on public.project_briefs
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id) and (project_id is null or project_id in (select p.id from public.projects p where p.workspace_id = public.project_briefs.workspace_id)));
create policy project_briefs_delete_member on public.project_briefs
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- ledger_entries (append-only ledger: select + insert only)
drop policy if exists ledger_entries_select_owner on public.ledger_entries;
drop policy if exists ledger_entries_insert_owner on public.ledger_entries;
drop policy if exists ledger_entries_select_member on public.ledger_entries;
drop policy if exists ledger_entries_insert_member on public.ledger_entries;
create policy ledger_entries_select_member on public.ledger_entries
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy ledger_entries_insert_member on public.ledger_entries
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));

-- dock_connections (read-only for clients; writes are service-role)
drop policy if exists dock_connections_select_owner on public.dock_connections;
drop policy if exists dock_connections_select_member on public.dock_connections;
create policy dock_connections_select_member on public.dock_connections
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- connector_pairings (read-only for clients; writes are service-role)
drop policy if exists connector_pairings_select_owner on public.connector_pairings;
drop policy if exists connector_pairings_select_member on public.connector_pairings;
create policy connector_pairings_select_member on public.connector_pairings
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- connector_approvals (read-only for clients; writes are service-role)
drop policy if exists connector_approvals_select_owner on public.connector_approvals;
drop policy if exists connector_approvals_select_member on public.connector_approvals;
create policy connector_approvals_select_member on public.connector_approvals
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- watermarks
drop policy if exists watermarks_all_owner on public.watermarks;
drop policy if exists watermarks_select_member on public.watermarks;
drop policy if exists watermarks_insert_member on public.watermarks;
drop policy if exists watermarks_update_member on public.watermarks;
drop policy if exists watermarks_delete_member on public.watermarks;
create policy watermarks_select_member on public.watermarks
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy watermarks_insert_member on public.watermarks
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy watermarks_update_member on public.watermarks
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy watermarks_delete_member on public.watermarks
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- decisions
drop policy if exists decisions_all_owner on public.decisions;
drop policy if exists decisions_select_member on public.decisions;
drop policy if exists decisions_insert_member on public.decisions;
drop policy if exists decisions_update_member on public.decisions;
drop policy if exists decisions_delete_member on public.decisions;
create policy decisions_select_member on public.decisions
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy decisions_insert_member on public.decisions
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy decisions_update_member on public.decisions
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy decisions_delete_member on public.decisions
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- decision_verdicts (append-only audit: select + insert only)
drop policy if exists decision_verdicts_select_owner on public.decision_verdicts;
drop policy if exists decision_verdicts_insert_owner on public.decision_verdicts;
drop policy if exists decision_verdicts_select_member on public.decision_verdicts;
drop policy if exists decision_verdicts_insert_member on public.decision_verdicts;
create policy decision_verdicts_select_member on public.decision_verdicts
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy decision_verdicts_insert_member on public.decision_verdicts
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (actor_id is null or actor_id = (select auth.uid())));

-- knowledge_documents
drop policy if exists knowledge_documents_all_owner on public.knowledge_documents;
drop policy if exists knowledge_documents_select_member on public.knowledge_documents;
drop policy if exists knowledge_documents_insert_member on public.knowledge_documents;
drop policy if exists knowledge_documents_update_member on public.knowledge_documents;
drop policy if exists knowledge_documents_delete_member on public.knowledge_documents;
create policy knowledge_documents_select_member on public.knowledge_documents
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy knowledge_documents_insert_member on public.knowledge_documents
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_documents_update_member on public.knowledge_documents
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_documents_delete_member on public.knowledge_documents
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- knowledge_flags
drop policy if exists knowledge_flags_all_owner on public.knowledge_flags;
drop policy if exists knowledge_flags_select_member on public.knowledge_flags;
drop policy if exists knowledge_flags_insert_member on public.knowledge_flags;
drop policy if exists knowledge_flags_update_member on public.knowledge_flags;
drop policy if exists knowledge_flags_delete_member on public.knowledge_flags;
create policy knowledge_flags_select_member on public.knowledge_flags
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy knowledge_flags_insert_member on public.knowledge_flags
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_flags_update_member on public.knowledge_flags
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_flags_delete_member on public.knowledge_flags
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- knowledge_proposals
drop policy if exists knowledge_proposals_all_owner on public.knowledge_proposals;
drop policy if exists knowledge_proposals_select_member on public.knowledge_proposals;
drop policy if exists knowledge_proposals_insert_member on public.knowledge_proposals;
drop policy if exists knowledge_proposals_update_member on public.knowledge_proposals;
drop policy if exists knowledge_proposals_delete_member on public.knowledge_proposals;
create policy knowledge_proposals_select_member on public.knowledge_proposals
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy knowledge_proposals_insert_member on public.knowledge_proposals
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_proposals_update_member on public.knowledge_proposals
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy knowledge_proposals_delete_member on public.knowledge_proposals
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- knowledge_proposal_events (append-only audit: select + insert only)
drop policy if exists knowledge_proposal_events_select_owner on public.knowledge_proposal_events;
drop policy if exists knowledge_proposal_events_insert_owner on public.knowledge_proposal_events;
drop policy if exists knowledge_proposal_events_select_member on public.knowledge_proposal_events;
drop policy if exists knowledge_proposal_events_insert_member on public.knowledge_proposal_events;
create policy knowledge_proposal_events_select_member on public.knowledge_proposal_events
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy knowledge_proposal_events_insert_member on public.knowledge_proposal_events
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (actor_id is null or actor_id = (select auth.uid())));

-- listeners
drop policy if exists listeners_all_owner on public.listeners;
drop policy if exists listeners_select_member on public.listeners;
drop policy if exists listeners_insert_member on public.listeners;
drop policy if exists listeners_update_member on public.listeners;
drop policy if exists listeners_delete_member on public.listeners;
create policy listeners_select_member on public.listeners
  for select to authenticated
  using (public.is_workspace_member(workspace_id));
create policy listeners_insert_member on public.listeners
  for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
create policy listeners_update_member on public.listeners
  for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
create policy listeners_delete_member on public.listeners
  for delete to authenticated
  using (public.is_workspace_member(workspace_id));

-- listener_deliveries (read-only audit; inserts are service-role)
drop policy if exists listener_deliveries_select_owner on public.listener_deliveries;
drop policy if exists listener_deliveries_select_member on public.listener_deliveries;
create policy listener_deliveries_select_member on public.listener_deliveries
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- x402_product_endpoints (read-only for clients; writes are service-role)
drop policy if exists x402_product_endpoints_owner_read on public.x402_product_endpoints;
drop policy if exists x402_product_endpoints_select_member on public.x402_product_endpoints;
create policy x402_product_endpoints_select_member on public.x402_product_endpoints
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- workspace_revenue_events (read-only ledger; writes are service-role)
drop policy if exists workspace_revenue_events_owner_read on public.workspace_revenue_events;
drop policy if exists workspace_revenue_events_select_member on public.workspace_revenue_events;
create policy workspace_revenue_events_select_member on public.workspace_revenue_events
  for select to authenticated
  using (public.is_workspace_member(workspace_id));

-- ---------------------------------------------------------------------------
-- 8. Child tables and the workspace row itself
--    These have no workspace_id column, so they are scoped through their parent.
-- ---------------------------------------------------------------------------

-- workspaces: any member may read the workspace; owner/admin may update it.
drop policy if exists workspaces_select_owner on public.workspaces;
drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member on public.workspaces
  for select to authenticated
  using (public.is_workspace_member(id));

drop policy if exists workspaces_update_owner on public.workspaces;
drop policy if exists workspaces_update_admin on public.workspaces;
create policy workspaces_update_admin on public.workspaces
  for update to authenticated
  using (public.workspace_role(id) in ('owner', 'admin'))
  with check (public.workspace_role(id) in ('owner', 'admin'));

-- task_run_events: run telemetry follows the run's workspace, not the run's owner.
drop policy if exists task_run_events_select_owner on public.task_run_events;
drop policy if exists task_run_events_select_member on public.task_run_events;
create policy task_run_events_select_member on public.task_run_events
  for select to authenticated
  using (
    run_id in (
      select r.id from public.task_runs r
       where public.is_workspace_member(r.workspace_id)
    )
  );

-- messages: conversation threads follow the conversation's workspace.
drop policy if exists messages_all_owner on public.messages;
drop policy if exists messages_select_member on public.messages;
drop policy if exists messages_insert_member on public.messages;
drop policy if exists messages_update_member on public.messages;
create policy messages_select_member on public.messages
  for select to authenticated
  using (
    conversation_id in (
      select c.id from public.conversations c
       where public.is_workspace_member(c.workspace_id)
    )
  );
create policy messages_insert_member on public.messages
  for insert to authenticated
  with check (
    conversation_id in (
      select c.id from public.conversations c
       where public.is_workspace_member(c.workspace_id)
    )
  );
create policy messages_update_member on public.messages
  for update to authenticated
  using (
    conversation_id in (
      select c.id from public.conversations c
       where public.is_workspace_member(c.workspace_id)
    )
  )
  with check (
    conversation_id in (
      select c.id from public.conversations c
       where public.is_workspace_member(c.workspace_id)
    )
  );

commit;

notify pgrst, 'reload schema';
