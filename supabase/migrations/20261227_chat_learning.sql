-- Chat reviews are scoped to the assistant reply, never to a task run.
-- Keep only the output fingerprint and review, with no transcript copy.
begin;

create table if not exists public.chat_learning_reviews (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid not null references public.messages(id) on delete cascade,
  revision integer not null check (revision > 0),
  actor_id uuid not null,
  output_hash text,
  rating text not null check (rating in ('useful', 'change', 'withdraw')),
  lesson text check (char_length(lesson) <= 500),
  share boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, message_id, revision),
  check (case when rating = 'withdraw' then
    output_hash is null and lesson is null and not share
  else
    output_hash is not null and output_hash ~ '^[0-9a-f]{64}$'
    and ((rating = 'useful' and not share) or coalesce(char_length(lesson), 0) >= 6)
  end)
);
alter table public.chat_learning_reviews enable row level security;
revoke all on public.chat_learning_reviews from public, anon, authenticated, service_role;

-- Only the two owner-checked functions below access the review history from
-- the browser. Beacon's definer function can project the latest consent.
create or replace function public.read_chat_learning(p_workspace_id uuid, p_message_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'revision', coalesce(latest.revision, 0),
    'rating', latest.rating,
    'lesson', latest.lesson,
    'share', coalesce(latest.share, false),
    'outputHash', reply.fingerprint,
    'stale', latest.revision is not null and latest.rating <> 'withdraw'
             and latest.output_hash is distinct from reply.fingerprint
  )
  from (
    select m.id, encode(sha256(convert_to(m.content, 'UTF8')), 'hex') as fingerprint
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.workspaces w on w.id = c.workspace_id
    where m.id = p_message_id and w.id = p_workspace_id
      and c.owner_id = auth.uid() and w.owner_id = auth.uid()
      and m.role = 'assistant' and m.meta #>> '{trace,run,status}' = 'completed'
      and m.content ~ '[^[:space:]]'
  ) reply
  left join lateral (
    select revision, rating, lesson, share, output_hash
    from public.chat_learning_reviews
    where workspace_id = p_workspace_id and message_id = reply.id and actor_id = auth.uid()
    order by revision desc limit 1
  ) latest on true
$$;

create or replace function public.review_chat_learning(
  p_workspace_id uuid, p_message_id uuid, p_output_hash text, p_revision int,
  p_rating text, p_lesson text, p_share boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  fingerprint text;
  previous int;
  last_rating text;
  note text;
begin
  -- Serialize revisions and prevent a simultaneous message or ownership change.
  select encode(sha256(convert_to(m.content, 'UTF8')), 'hex') into fingerprint
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.workspaces w on w.id = c.workspace_id
    where m.id = p_message_id and w.id = p_workspace_id
      and c.owner_id = actor and w.owner_id = actor
      and m.role = 'assistant' and m.meta #>> '{trace,run,status}' = 'completed'
      and m.content ~ '[^[:space:]]'
    for update of m for share of c, w;
  if not found then
    raise exception 'Review unavailable' using errcode = '42501';
  end if;

  select revision, rating into previous, last_rating from public.chat_learning_reviews
    where workspace_id = p_workspace_id and message_id = p_message_id and actor_id = actor
    order by revision desc limit 1;
  previous := coalesce(previous, 0);
  if previous is distinct from p_revision then
    raise exception 'Reload review' using errcode = '40001';
  end if;

  if p_rating = 'withdraw' then
    if previous = 0 or last_rating = 'withdraw' or p_share is distinct from false
       or p_lesson is not null or p_output_hash is not null then
      raise exception 'Invalid withdrawal' using errcode = '22023';
    end if;
  else
    if fingerprint is distinct from p_output_hash then
      raise exception 'Reload reply' using errcode = '40001';
    end if;
    note := nullif(regexp_replace(p_lesson, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
    if p_rating is null or p_rating not in ('useful','change') or p_share is null
       or char_length(note) > 500
       or ((p_share or p_rating = 'change') and coalesce(char_length(note),0) < 6) then
      raise exception 'Invalid review' using errcode = '22023';
    end if;
  end if;

  insert into public.chat_learning_reviews
    (workspace_id,message_id,revision,actor_id,output_hash,rating,lesson,share)
    values (p_workspace_id,p_message_id,previous+1,actor,p_output_hash,p_rating,note,p_share);
  return jsonb_build_object('revision',previous+1,'rating',p_rating,'lesson',note,'share',p_share);
end;
$$;

revoke all on function public.read_chat_learning(uuid,uuid),
  public.review_chat_learning(uuid,uuid,text,int,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.read_chat_learning(uuid,uuid),
  public.review_chat_learning(uuid,uuid,text,int,text,text,boolean) to authenticated;
commit;
