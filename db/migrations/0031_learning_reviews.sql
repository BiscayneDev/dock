-- Owner review is separate from machine-readable run events. Only the latest
-- revision matching the current output may be shared. Withdrawal retains history.
begin;

create table if not exists public.learning_reviews (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  run_id uuid not null references public.task_runs(id) on delete cascade,
  revision integer not null check (revision > 0),
  actor_id uuid not null,
  output_hash text,
  rating text not null check (rating in ('useful', 'change', 'withdraw')),
  lesson text check (char_length(lesson) <= 500),
  share boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, run_id, revision),
  check (case when rating = 'withdraw' then
    output_hash is null and lesson is null and not share
  else
    output_hash is not null and output_hash ~ '^[0-9a-f]{64}$'
    and ((rating = 'useful' and not share) or coalesce(char_length(lesson), 0) >= 6)
  end)
);

alter table public.learning_reviews enable row level security;
revoke all on public.learning_reviews from public, anon, authenticated, service_role;
grant select on public.learning_reviews to authenticated;

drop policy if exists learning_reviews_owner on public.learning_reviews;
create policy learning_reviews_owner on public.learning_reviews for select to authenticated
using (
  actor_id = (select auth.uid()) and exists (
    select 1 from public.task_runs r join public.workspaces w on w.id = r.workspace_id
    where r.id = learning_reviews.run_id and w.id = learning_reviews.workspace_id
      and r.owner_id = (select auth.uid()) and w.owner_id = (select auth.uid())
  )
);

create or replace function public.review_run_learning(
  p_workspace_id uuid, p_run_id uuid, p_output_hash text, p_revision int,
  p_rating text, p_lesson text, p_share boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  current_output text;
  current_status text;
  previous int;
  fingerprint text;
  note text;
begin
  -- Serialize revisions per run and prevent concurrent ownership changes.
  select r.output, r.status into current_output, current_status
    from public.task_runs r join public.workspaces w on w.id = r.workspace_id
    where w.id = p_workspace_id and r.id = p_run_id
      and r.owner_id = actor and w.owner_id = actor
    for update of r for share of w;
  if not found then
    raise exception 'Review unavailable' using errcode = '42501';
  end if;

  select coalesce(max(revision), 0) into previous from public.learning_reviews
    where workspace_id = p_workspace_id and run_id = p_run_id;
  if previous is distinct from p_revision then
    raise exception 'Reload review' using errcode = '40001';
  end if;

  if p_rating = 'withdraw' then
    if previous = 0 or p_share is distinct from false then
      raise exception 'Invalid withdrawal' using errcode = '22023';
    end if;
  else
    if current_status is distinct from 'succeeded' or current_output is null
       or current_output !~ '[^[:space:]]'
       or encode(sha256(convert_to(current_output, 'UTF8')), 'hex') is distinct from p_output_hash then
      raise exception 'Reload run' using errcode = '40001';
    end if;
    note := nullif(regexp_replace(p_lesson, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
    if p_rating is null or p_rating not in ('useful','change') or p_share is null
       or char_length(note) > 500
       or ((p_share or p_rating = 'change') and coalesce(char_length(note),0) < 6) then
      raise exception 'Invalid review' using errcode = '22023';
    end if;
    fingerprint := p_output_hash;
  end if;

  insert into public.learning_reviews
    (workspace_id,run_id,revision,actor_id,output_hash,rating,lesson,share)
    values (p_workspace_id,p_run_id,previous+1,actor,fingerprint,p_rating,note,p_share);
  return jsonb_build_object('revision',previous+1,'rating',p_rating,'lesson',note,'share',p_share);
end;
$$;

revoke all on function public.review_run_learning(uuid,uuid,text,int,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.review_run_learning(uuid,uuid,text,int,text,text,boolean)
  to authenticated;

-- One snapshot for the current run and latest visible review. Stale reviews
-- retain the recorded choice for the owner but cannot authorize sharing.
create or replace function public.read_run_learning(p_workspace_id uuid, p_run_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'revision', coalesce(latest.revision, 0),
    'rating', latest.rating,
    'lesson', latest.lesson,
    'share', coalesce(latest.share, false),
    'outputHash', current_run.fingerprint,
    'stale', latest.revision is not null and latest.rating <> 'withdraw'
             and latest.output_hash is distinct from current_run.fingerprint
  )
  from (
    select r.id, r.workspace_id,
      case when r.status = 'succeeded' and r.output ~ '[^[:space:]]'
        then encode(sha256(convert_to(r.output, 'UTF8')), 'hex') end as fingerprint
    from public.task_runs r join public.workspaces w on w.id = r.workspace_id
    where r.id = p_run_id and w.id = p_workspace_id
      and r.owner_id = auth.uid() and w.owner_id = auth.uid()
  ) current_run
  left join lateral (
    select revision, rating, lesson, share, output_hash
    from public.learning_reviews
    where workspace_id = current_run.workspace_id and run_id = current_run.id
    order by revision desc limit 1
  ) latest on true
$$;

revoke all on function public.read_run_learning(uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.read_run_learning(uuid,uuid) to authenticated;

commit;
