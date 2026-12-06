-- DAG claim readiness: a queued run may only be leased once every task_run referenced by
-- payload.dependsOnRunIds has status = 'succeeded'. Rows without that key (legacy and
-- dependency-free roots) stay immediately claimable.
--
-- Replaces the 0006 cloud-claim definition: same signature, SECURITY DEFINER, search_path,
-- expired-lease recovery and FOR UPDATE SKIP LOCKED behavior. Grants are re-asserted below.

begin;

create or replace function public.claim_task_run(p_worker text, p_lease_seconds integer default 120)
returns setof public.task_runs
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.task_runs;
begin
  if p_worker is null or char_length(p_worker) = 0 or char_length(p_worker) > 200 then
    raise exception 'invalid worker id';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 10 or p_lease_seconds > 900 then
    raise exception 'lease must be 10..900 seconds';
  end if;

  with recovered as (
    update public.task_runs t
       set status = case when t.attempts >= t.max_attempts then 'failed' else 'queued' end,
           error = case when t.attempts >= t.max_attempts then 'lease expired' else t.error end,
           finished_at = case when t.attempts >= t.max_attempts then now() else t.finished_at end,
           lease_owner = null,
           lease_until = null,
           updated_at = now()
     where t.status in ('leased', 'running') and t.lease_until < now()
    returning t.id, t.status, t.attempts, t.lease_owner
  )
  insert into public.task_run_events (run_id, kind, data)
  select id, 'lease_expired',
         jsonb_build_object('next_status', status, 'attempts', attempts, 'previous_worker', lease_owner)
    from recovered;

  update public.task_runs t
     set status = 'leased',
         lease_owner = p_worker,
         lease_until = now() + make_interval(secs => p_lease_seconds),
         attempts = t.attempts + 1,
         started_at = coalesce(t.started_at, now()),
         updated_at = now()
   where t.id = (
           select q.id from public.task_runs q
            where q.status = 'queued' and q.target = 'cloud'
              -- Every declared upstream run must have succeeded. Missing rows fail closed.
              and not exists (
                select 1
                  from jsonb_array_elements_text(
                         case
                           when jsonb_typeof(q.payload -> 'dependsOnRunIds') = 'array'
                             then q.payload -> 'dependsOnRunIds'
                           else '[]'::jsonb
                         end
                       ) as dep(run_id)
                  left join public.task_runs d on d.id::text = dep.run_id
                 where d.status is distinct from 'succeeded'
              )
            order by q.created_at
            for update skip locked
            limit 1
         )
     and t.status = 'queued'
  returning t.* into r;

  if found then
    insert into public.task_run_events (run_id, kind, data)
    values (r.id, 'leased', jsonb_build_object('worker', p_worker, 'attempt', r.attempts));
    return next r;
  end if;
  return;
end;
$$;

revoke all on function public.claim_task_run(text, integer) from public;
revoke all on function public.claim_task_run(text, integer) from anon;
revoke all on function public.claim_task_run(text, integer) from authenticated;
grant execute on function public.claim_task_run(text, integer) to service_role;

notify pgrst, 'reload schema';

commit;
