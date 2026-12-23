begin;
-- Export receipts first. Never silently strand a pilot or re-enable a queued job.
lock table public.task_runs in access exclusive mode;
do $$ begin
  if exists(select 1 from public.task_runs where builder_fence is not null
      and status not in ('succeeded','cancelled','failed')) then raise exception 'drain pilot first'; end if;
end $$;
drop function public.builder_vote_v1(uuid,uuid,uuid,text,uuid,text,text,text,boolean);
drop function public.builder_write_v1(uuid,uuid,uuid,text,text,jsonb);
drop policy builder_verdict_insert on public.decision_verdicts;
drop policy builder_card_delete on public.decisions;
drop policy builder_card_update on public.decisions;
drop policy builder_card_insert on public.decisions;
drop policy builder_run_delete on public.task_runs;
drop policy builder_run_update on public.task_runs;
drop policy builder_run_insert on public.task_runs;
alter table public.task_runs drop column builder_fence;
commit;
notify pgrst,'reload schema';
