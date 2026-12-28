-- DELIBERATELY NOT IN db/migrations. Isolated private MCP pilot, disabled by default.
-- Apply only to a verified isolated database for rehearsal. No browser/anon grants.
-- Reuse workspace_agent_tokens for the stable report identity, hash and revocation.
begin;

create table public.mcp_report_oauth_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references public.users(id) on delete cascade,
  client_id text not null check (client_id in ('dock-chatgpt-private','dock-claude-private')),
  redirect_uri text not null,
  resource text not null,
  state text not null check (char_length(state) between 1 and 512),
  scope text not null check (scope in ('report','report offline_access')),
  challenge text not null check (challenge ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  decision boolean,
  code_hash text unique check (code_hash is null or code_hash ~ '^[a-f0-9]{64}$'),
  code_expires_at timestamptz,
  exchanged_at timestamptz,
  token_id uuid references public.workspace_agent_tokens(id) on delete set null
);
create index mcp_report_oauth_requests_owner on public.mcp_report_oauth_requests(owner_id, workspace_id, expires_at);
create table public.mcp_report_oauth_connections (
  token_id uuid primary key references public.workspace_agent_tokens(id) on delete cascade,
  client_id text not null check (client_id in ('dock-chatgpt-private','dock-claude-private')),
  resource text not null,
  scope text not null check (scope in ('report','report offline_access')),
  access_expires_at timestamptz not null,
  expires_at timestamptz not null
);
create table public.mcp_report_oauth_refreshes (
  digest text primary key check (digest ~ '^[a-f0-9]{64}$'),
  token_id uuid not null references public.mcp_report_oauth_connections(token_id) on delete cascade,
  used_at timestamptz
);
create index mcp_report_oauth_refreshes_token on public.mcp_report_oauth_refreshes(token_id);

alter table public.mcp_report_oauth_requests enable row level security;
alter table public.mcp_report_oauth_connections enable row level security;
alter table public.mcp_report_oauth_refreshes enable row level security;
revoke all on public.mcp_report_oauth_requests, public.mcp_report_oauth_connections, public.mcp_report_oauth_refreshes from public, anon, authenticated;
-- No direct table grants; only the restricted service-role functions below.

create function public.mcp_report_oauth_begin(
 p_owner uuid, p_workspace uuid, p_client text, p_redirect text, p_resource text, p_state text, p_scope text, p_challenge text
) returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare request_id uuid;
begin
  if not ((p_client='dock-chatgpt-private' and p_redirect='https://chatgpt.com/connector_platform_oauth_redirect')
       or (p_client='dock-claude-private' and p_redirect='https://claude.ai/api/mcp/auth_callback')) then return null; end if;
  if not exists(select 1 from public.workspaces where id=p_workspace and owner_id=p_owner for update) then return null; end if;
  delete from public.mcp_report_oauth_requests where owner_id=p_owner and workspace_id=p_workspace
    and coalesce(code_expires_at,expires_at)<now();
  if (select count(*) from public.mcp_report_oauth_requests where owner_id=p_owner and workspace_id=p_workspace) >= 20 then return null; end if;
  insert into public.mcp_report_oauth_requests(workspace_id,owner_id,client_id,redirect_uri,resource,state,scope,challenge)
    values(p_workspace,p_owner,p_client,p_redirect,p_resource,p_state,p_scope,p_challenge) returning id into request_id;
  return request_id;
end $$;

create function public.mcp_report_oauth_consent(
 p_request uuid, p_owner uuid, p_workspace uuid, p_resource text, p_approve boolean, p_code text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.mcp_report_oauth_requests%rowtype;
begin
  if not exists(select 1 from public.workspaces where id=p_workspace and owner_id=p_owner for share) then return null; end if;
  update public.mcp_report_oauth_requests
    set decision=p_approve, code_hash=case when p_approve then p_code end,
        code_expires_at=case when p_approve then now()+interval '90 seconds' end
    where id=p_request and owner_id=p_owner and workspace_id=p_workspace and resource=p_resource
      and decision is null and expires_at>now() returning * into r;
  if not found then return null; end if;
  return jsonb_build_object('client',r.client_id,'redirect',r.redirect_uri,'state',r.state);
end $$;

create function public.mcp_report_oauth_exchange(
 p_client text, p_resource text, p_code text, p_redirect text, p_challenge text, p_access text, p_refresh text
) returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare r public.mcp_report_oauth_requests%rowtype; tid uuid;
begin
  -- Read immutable binding, then take the workspace lock before the request lock.
  select * into r from public.mcp_report_oauth_requests where code_hash=p_code;
  if not found or not exists(select 1 from public.workspaces where id=r.workspace_id and owner_id=r.owner_id for share) then return null; end if;
  update public.mcp_report_oauth_requests set exchanged_at=now()
    where id=r.id and code_hash=p_code and client_id=p_client and resource=p_resource and redirect_uri=p_redirect
      and challenge=p_challenge and decision is true and exchanged_at is null and code_expires_at>now()
    returning * into r;
  if not found then
    -- A replay with the exact valid client, verifier and audience is evidence the
    -- one-time authorization code escaped. Revoke any family issued from it.
    update public.workspace_agent_tokens t set revoked_at=now()
      from public.mcp_report_oauth_requests q
      where q.code_hash=p_code and q.client_id=p_client and q.resource=p_resource
        and q.redirect_uri=p_redirect and q.challenge=p_challenge and q.exchanged_at is not null
        and q.code_expires_at>now() and q.token_id=t.id and t.revoked_at is null;
    return null;
  end if;
  insert into public.workspace_agent_tokens(workspace_id,created_by,label,token_hash,scopes)
    values(r.workspace_id,r.owner_id,case p_client when 'dock-chatgpt-private' then 'ChatGPT (MCP)' else 'Claude (MCP)' end,
      p_access,array['report']) returning id into tid;
  insert into public.mcp_report_oauth_connections(token_id,client_id,resource,scope,access_expires_at,expires_at)
    values(tid,p_client,p_resource,r.scope,now()+interval '15 minutes',now()+interval '30 days');
  insert into public.mcp_report_oauth_refreshes(digest,token_id) values(p_refresh,tid);
  update public.mcp_report_oauth_requests set token_id=tid where id=r.id;
  return r.scope;
end $$;

create function public.mcp_report_oauth_refresh(
 p_client text, p_resource text, p_old text, p_scope text, p_access text, p_refresh text
) returns text language plpgsql security definer set search_path = pg_catalog, public as $$
declare tid uuid; conn public.mcp_report_oauth_connections%rowtype;
  tok public.workspace_agent_tokens%rowtype; used timestamptz;
begin
  select token_id into tid from public.mcp_report_oauth_refreshes where digest=p_old;
  if not found then return null; end if;
  select * into conn from public.mcp_report_oauth_connections where token_id=tid and client_id=p_client and resource=p_resource for update;
  if not found or conn.expires_at<=now()+interval '15 minutes' or (p_scope<>'' and p_scope<>conn.scope) then return null; end if;
  select * into tok from public.workspace_agent_tokens where id=tid for update;
  if not found or tok.revoked_at is not null or tok.scopes<>array['report'] or
     not exists(select 1 from public.workspaces where id=tok.workspace_id and owner_id=tok.created_by for share) then return null; end if;
  select used_at into used from public.mcp_report_oauth_refreshes where digest=p_old and token_id=tid for update;
  if not found then return null; end if;
  if used is not null then
    -- Reused rotated refresh means the connection is compromised; revoke the family.
    update public.workspace_agent_tokens set revoked_at=now() where id=tid;
    return null;
  end if;
  update public.mcp_report_oauth_refreshes set used_at=now() where digest=p_old;
  insert into public.mcp_report_oauth_refreshes(digest,token_id) values(p_refresh,tid);
  update public.workspace_agent_tokens set token_hash=p_access where id=tid;
  update public.mcp_report_oauth_connections set access_expires_at=least(now()+interval '15 minutes',expires_at) where token_id=tid;
  return conn.scope;
end $$;

create function public.mcp_report_oauth_revoke(p_client text, p_resource text, p_hash text)
 returns void language sql security definer set search_path = pg_catalog, public as $$
  update public.workspace_agent_tokens t set revoked_at=now()
    from public.mcp_report_oauth_connections c where t.id=c.token_id and c.client_id=p_client and c.resource=p_resource
      and t.revoked_at is null and (t.token_hash=p_hash or exists(
        select 1 from public.mcp_report_oauth_refreshes r where r.token_id=t.id and r.digest=p_hash));
$$;

create function public.mcp_report_oauth_authenticate(p_resource text, p_hash text)
 returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare tok public.workspace_agent_tokens%rowtype;
begin
  update public.workspace_agent_tokens t set last_used_at=now()
    from public.mcp_report_oauth_connections c, public.workspaces w
    where t.token_hash=p_hash and t.id=c.token_id and c.resource=p_resource
      and c.access_expires_at>now() and c.expires_at>now()
      and t.workspace_id=w.id and t.created_by=w.owner_id
      and t.revoked_at is null and t.scopes=array['report']
    returning t.* into tok;
  if not found then return null; end if;
  return jsonb_build_object('id',tok.id,'workspace_id',tok.workspace_id,'created_by',tok.created_by,'label',tok.label);
end $$;

revoke all on function public.mcp_report_oauth_begin(uuid,uuid,text,text,text,text,text,text),
 public.mcp_report_oauth_consent(uuid,uuid,uuid,text,boolean,text),
 public.mcp_report_oauth_exchange(text,text,text,text,text,text,text),
 public.mcp_report_oauth_refresh(text,text,text,text,text,text),
 public.mcp_report_oauth_revoke(text,text,text),
 public.mcp_report_oauth_authenticate(text,text) from public, anon, authenticated;
grant execute on function public.mcp_report_oauth_begin(uuid,uuid,text,text,text,text,text,text),
 public.mcp_report_oauth_consent(uuid,uuid,uuid,text,boolean,text),
 public.mcp_report_oauth_exchange(text,text,text,text,text,text,text),
 public.mcp_report_oauth_refresh(text,text,text,text,text,text),
 public.mcp_report_oauth_revoke(text,text,text),
 public.mcp_report_oauth_authenticate(text,text) to service_role;
commit;
