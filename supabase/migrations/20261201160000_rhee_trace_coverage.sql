-- A trace saved when a run is stopped mid-pot keeps the same coverage record as one the worker archives:
-- every eligible identity, the outcome of its last read, and any recorded board decision.
-- Forward-only. Older traces keep their shape and are reported as "coverage not recorded".
create or replace function public.archive_rhee_discovery_trace() returns trigger language plpgsql
set search_path=pg_catalog,public as $$
declare t jsonb:=new.progress->'archive'; oldpot integer;
begin
  if t is null and old.progress->>'command' is distinct from new.progress->>'command'
     and coalesce((old.progress->>'pulseAt')::bigint,0)>0 and old.progress->'baseline'<>'{}'::jsonb then
    oldpot:=(old.setup->'pots'->((old.progress->>'potIndex')::int)->>'pot')::int;
    if oldpot is not null then
      t:=jsonb_strip_nulls(jsonb_build_object('pot',oldpot,'seconds',case when old.progress->>'singlePot' is null then 3 else 10 end,
          'command',old.progress->>'command','before',old.progress->'baseline','after',old.progress->'after',
          'queuedAt',old.progress->'pulseAt','openedAt',old.progress->'openedAt','acknowledgedAt',old.progress->'acknowledgedAt',
          'eligible',(select jsonb_agg(p->'key') from jsonb_array_elements(coalesce(old.progress->'probes','[]'::jsonb)) p),
          'reads',old.progress->'reads','decisions',old.progress->'decisions'));
    end if;
  end if;
  if t is not null and nullif(t->>'command','') is not null then
    insert into public.rhee_discovery_traces(run_id,command_id,pot,trace)
      values(new.id,(t->>'command')::uuid,(t->>'pot')::int,t)
      on conflict(run_id,command_id) do update set trace=excluded.trace,saved_at=now();
  end if;
  if new.progress ? 'archive' then new.progress:=new.progress-'archive'; end if;
  return new;
end $$;
