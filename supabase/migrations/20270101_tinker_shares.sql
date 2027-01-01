-- One revocable capability per saved run per board. No HTML, prompt, progress,
-- tracker data or reusable bearer value is copied into this table.
create table public.tinker_shares (
  share_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  conversation_id uuid not null references public.tinker_boards(conversation_id) on delete cascade,
  run_id uuid not null references public.task_runs(id) on delete cascade,
  card_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  html_hash text not null check (html_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null,
  expires_at timestamptz not null check (expires_at = created_at + interval '168 hours'),
  unique (conversation_id, run_id, workspace_id, owner_id)
);
alter table public.tinker_shares enable row level security;
revoke all on public.tinker_shares from public, anon, authenticated;
grant select, insert, update, delete on public.tinker_shares to service_role;

-- Synchronize publication against board saves. Undoing a card removal must
-- not silently republish it. Changes to private state or layout are harmless.
create function public.tinker_share_matches(items jsonb, link public.tinker_shares)
returns boolean language sql immutable set search_path = '' as $$
  select count(*) = 1 and coalesce(bool_and(
    item->>'kind' = 'html' and item->>'id' = link.card_id::text and
    encode(sha256(convert_to(item->>'html', 'UTF8')), 'hex') = link.html_hash
  ), false)
  from jsonb_array_elements(items) item
  where item->>'runId' = link.run_id::text
$$;

create function public.tinker_share_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  perform 1 from public.tinker_boards b
    where b.conversation_id = new.conversation_id and b.owner_id = new.owner_id
      and b.workspace_id = new.workspace_id
      and public.tinker_share_matches(b.snapshot->'items', new)
    for share;
  if not found then raise exception 'Saved version unavailable'; end if;
  return new;
end
$$;

create function public.tinker_prune_shares()
returns trigger language plpgsql set search_path = '' as $$
begin
  delete from public.tinker_shares s where s.conversation_id = old.conversation_id
    and (s.owner_id <> new.owner_id or s.workspace_id <> new.workspace_id
      or not public.tinker_share_matches(new.snapshot->'items', s));
  return new;
end
$$;

revoke all on function public.tinker_share_matches(jsonb, public.tinker_shares),
  public.tinker_share_guard(), public.tinker_prune_shares() from public, anon, authenticated;
grant execute on function public.tinker_share_matches(jsonb, public.tinker_shares) to service_role;
create trigger verify_tinker_share before insert or update on public.tinker_shares
  for each row execute function public.tinker_share_guard();
create trigger remove_stale_tinker_shares after update on public.tinker_boards
  for each row execute function public.tinker_prune_shares();
