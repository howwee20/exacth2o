-- Use the available lifetime of each request to complete more serial reads.
do $$declare def text:=pg_get_functiondef('public.dispatch_machine_probe_reads()'::regprocedure);
begin execute replace(replace(def,'100 seconds','118 seconds'),'105000','115000');end $$;
select cron.schedule('collect-unpaired-machine-probes','*/2 * * * *','select public.dispatch_machine_probe_reads()');
