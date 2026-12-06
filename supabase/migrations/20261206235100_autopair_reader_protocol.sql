-- Existing installations migrate with their reader. New installations use the fleet protocol.
alter table public.machine_installations add column autopair_reader_version smallint not null default 1 check(autopair_reader_version in (1,2));
alter table public.machine_installations alter column autopair_reader_version set default 2;
update public.machine_installations set autopair_reader_version=2 where project_id='33333333-3333-4333-8333-333333333331' and device_id='balena:a1c4ace2b367fbee8521f1aff6a6329b';
