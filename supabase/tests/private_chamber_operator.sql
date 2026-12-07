do $verify$
declare p constant uuid:='44444444-4444-4444-8444-444444444441'; owner constant uuid:='3f3338d4-c3c1-4dcb-ad75-6932c9036c2f'; u record; n int:=0; denied int:=0; admins int:=0; fn text; ok boolean; t text; granted boolean; saved_count int;
begin
for u in select id,email,exists(select from public.portal_access a where a.user_id=v.id and role='admin' and access_scope='project') as admin from auth.users v where deleted_at is null loop
 perform set_config('request.jwt.claim.sub',u.id::text,true);
 execute 'set local role authenticated';
 foreach t in array array['remote_view','remote_control'] loop
 if public.has_gas_mixer_native_access(p,'gas-mixer:b827eb548a44',t)<>(u.id=owner) or public.has_gas_mixer_module_access(p,'lighting:beagle',t)<>(u.id=owner) then raise exception 'unexpected access for %',u.id;end if;
 end loop;
 if u.id<>owner and (exists(select from public.portal_access a where project_id=p and a.user_id=u.id) or exists(select from public.projects where id=p) or exists(select from public.devices where project_id=p)) then raise exception 'private project visible %',u.id;end if;
 foreach fn in array array['gas_mixer_native_status','lighting_native_status','gas_mixer_remote_status','chamber_schedule_overview'] loop
 ok:=true;
 begin
 if fn='chamber_schedule_overview' then execute format('select public.%I()',fn);else execute format('select public.%I($1,$2)',fn) using p,case when fn='lighting_native_status' then 'lighting:beagle' else 'gas-mixer:b827eb548a44' end;end if;
 exception when insufficient_privilege then ok:=false;end;
 if ok<>(u.id=owner) then raise exception 'Unexpected direct RPC % for %',fn,u.id;end if;
 end loop;
 if u.admin then
 select count(*) into saved_count from public.devices d where d.project_id<>p and public.has_system_admin_installation_access(d.project_id,d.id,'observe');
 if saved_count<>3 then raise exception 'Expected three irrigation devices for admin %, got %',u.id,saved_count;end if;admins:=admins+1;
 end if;
 if u.id=owner then n:=n+1;else denied:=denied+1;end if;execute 'set local role postgres';
end loop;
if n<>1 or admins<4 then raise exception 'Unexpected enrollment counts';end if;
raise notice 'Verified % owner allowed, % other accounts denied, % irrigation admins retained.',n,denied,admins;
end $verify$;
