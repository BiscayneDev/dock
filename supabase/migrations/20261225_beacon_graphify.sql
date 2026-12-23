begin;
-- Only enrolled repositories are checked. A failed job leaves the last
-- successful revision available. New rows are invisible until pointer swap.
create table public.beacon_targets (
 workspace_id uuid references public.workspaces(id) on delete cascade,
 repo_id bigint not null, repo text not null, owner_id uuid not null,
 checked_at timestamptz, head text, lease uuid, lease_until timestamptz,
 status text not null default 'pending' check(status in ('pending','ready','failed','empty','running')),
 primary key(workspace_id,repo_id)
);
create table public.beacon_repos (
 workspace_id uuid, repo_id bigint, repo text not null, sha text not null,
 version uuid not null, indexed_at timestamptz not null default now(),
 packages text[] not null, imports text[] not null,
 files integer not null, parsed integer not null, skipped integer not null, errors integer not null,
 symbol_count integer not null, edge_count integer not null,
 primary key(workspace_id,repo_id),
 foreign key(workspace_id,repo_id) references public.beacon_targets on delete cascade
);
create table public.beacon_files (
 workspace_id uuid, repo_id bigint, version uuid, path text,
 terms text not null, symbols jsonb not null, edges jsonb not null,
 primary key(workspace_id,repo_id,version,path),
 foreign key(workspace_id,repo_id) references public.beacon_targets on delete cascade
);
alter table public.beacon_targets enable row level security;
alter table public.beacon_repos enable row level security;
alter table public.beacon_files enable row level security;
revoke all on public.beacon_targets,public.beacon_repos,public.beacon_files from public,anon,authenticated;
grant select,insert,update,delete on public.beacon_targets,public.beacon_repos,public.beacon_files to service_role;

create function public.beacon_commit(p_workspace uuid,p_repo bigint,p_version uuid,p_meta jsonb)
returns boolean language plpgsql set search_path = public as $$
declare t beacon_targets%rowtype;
begin
 select * into t from beacon_targets where workspace_id=p_workspace and repo_id=p_repo for update;
 if not found or t.lease is distinct from p_version or t.head is distinct from (p_meta->>'sha')
    or t.lease_until < now() or not exists(select 1 from workspaces where id=p_workspace and owner_id=t.owner_id)
 then return false; end if;
 if (select count(*) from beacon_files where workspace_id=p_workspace and repo_id=p_repo and version=p_version)
   <> (p_meta->>'rows')::int then raise exception 'partial source index'; end if;
 insert into beacon_repos(workspace_id,repo_id,repo,sha,version,packages,imports,files,parsed,skipped,errors,symbol_count,edge_count)
 values(p_workspace,p_repo,t.repo,t.head,p_version,array(select jsonb_array_elements_text(p_meta->'packages')),
 array(select jsonb_array_elements_text(p_meta->'imports')),(p_meta->>'files')::int,(p_meta->>'parsed')::int,
 (p_meta->>'skipped')::int,(p_meta->>'errors')::int,(p_meta->>'symbol_count')::int,(p_meta->>'edge_count')::int)
 on conflict(workspace_id,repo_id) do update set repo=excluded.repo,sha=excluded.sha,version=excluded.version,
 indexed_at=now(),packages=excluded.packages,imports=excluded.imports,files=excluded.files,parsed=excluded.parsed,
 skipped=excluded.skipped,errors=excluded.errors,symbol_count=excluded.symbol_count,edge_count=excluded.edge_count;
 update beacon_targets set status='ready',lease=null,lease_until=null where workspace_id=p_workspace and repo_id=p_repo;
 delete from beacon_files where workspace_id=p_workspace and repo_id=p_repo and version<>p_version;
 return true;
end $$;

-- Graphify rows use compact arrays. Only expand a bounded set of candidate
-- files, then rank exact symbols ahead of path matches and attach local edges.
create function public.beacon_recall(p_workspace uuid,p_query text)
returns table(repo text,sha text,path text,line int,name text,kind text,links jsonb)
language sql stable set search_path=public as $$
with words as materialized (
 select distinct w from regexp_split_to_table(lower(left(p_query,256)), '[^a-z0-9_$]+') w
 where length(w)>1 and w not in ('the','of','and','for','from','how','does','this','what','with','that','are','our','can','use','where','which','in','to','me','is') limit 10
), candidates as materialized (
 select f.path,r.repo,r.sha,f.symbols,f.edges,
  sum(case when strpos(f.terms,' '||w||' ')>0 then 12 when strpos(lower(f.path),w)>0 then 5 else 1 end) as weight
 from beacon_files f join beacon_repos r using(workspace_id,repo_id,version)
 join words on strpos(f.terms,w)>0
 where f.workspace_id=p_workspace group by f.workspace_id,f.repo_id,f.version,f.path,r.repo,r.sha
 order by weight desc, length(f.path),f.path limit 50
), hits as (
 select c.*,s->>1 as n,s->>2 as k,(s->>0)::int as l,
   coalesce((select sum(case when lower(s->>1)=w then 50 when strpos(lower(s->>1),w)>0 then 8 else 0 end) from words),0) as rank
 from candidates c cross join lateral jsonb_array_elements(c.symbols) s
 order by rank desc,weight desc,(s->>2='file') desc,c.path,l limit 12
)
select h.repo,h.sha,h.path,h.l,h.n,h.k,
 coalesce((select jsonb_agg(jsonb_build_object('source',e->>1,'target',e->>2,'relation',e->>3,
 'confidence',e->>4,'line',(e->>0)::int,'path',h.path,'source_path',e->>5,'target_path',e->>6))
 from (select e from jsonb_array_elements(h.edges) e where e->>1=h.n or e->>2=h.n
 order by (e->>3='contains'),abs((e->>0)::int-h.l) limit 6) matches),'[]'::jsonb)
from hits h order by h.rank desc,h.weight desc,h.path,h.l
$$;
revoke execute on function public.beacon_recall(uuid,text), public.beacon_commit(uuid,bigint,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.beacon_recall(uuid,text), public.beacon_commit(uuid,bigint,uuid,jsonb) to service_role;
commit;
