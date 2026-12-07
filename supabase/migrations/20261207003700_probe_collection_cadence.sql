-- Batch reads per machine behind one invocation per minute while work is due.
select cron.schedule('collect-unpaired-machine-probes','* * * * *','select public.dispatch_machine_probe_reads()');
alter table public.machine_probe_samples add column source text not null default 'background' check(source in ('background','direct_check'));
