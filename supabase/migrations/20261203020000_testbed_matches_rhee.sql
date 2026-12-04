alter table public.machine_installations
  add column if not exists reports_address boolean not null default false,
  add column if not exists output_limit integer check (output_limit between 1 and 100);
comment on column public.machine_installations.reports_address is
  'The machine has no fixed outside address and reports its current one with its health.';
comment on column public.machine_installations.output_limit is
  'How many pots and valve outputs this machine has, when fewer than its boards could carry.';

-- Express the existing testbed connection and four-output boundary in the shared schema.
-- Its pulse settings and reader stay on the old controller contract until cutover.
update public.machine_installations set reports_address = true, output_limit = 4
where project_id = 'ef09cfa5-2efe-49bb-b628-3272300092f7'::uuid
  and device_id = 'a3aff410ae08406cbf6a3545df4c7472';
