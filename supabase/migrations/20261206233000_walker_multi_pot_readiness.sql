-- A pattern limits explicit single-probe tests. The native multi-pot worker
-- inventories the machine itself, so it does not require a single-probe filter.
do $$
declare src text:=pg_get_functiondef('public.walker_study_setup_access()'::regprocedure);
begin
 if position('or machine.single_probe_pattern is null ' in src)=0 then raise exception 'Review current Walker setup readiness'; end if;
 execute replace(src,'or machine.single_probe_pattern is null ','');
end $$;
