-- Staff directory: one immutable source row per record. Reviews never rewrite the workbook.
-- A public research award is evidence for a prospect, never a sales proposal.
begin;
create table public.crm_prospects (
  project_id uuid not null references public.projects(id),
  id text not null,
  source text not null check(source in ('contacts','awards','faculty','moves','platform','papers','hiring')),
  row_num integer not null check(row_num > 0),
  source_url text not null,
  name text not null,
  institution text not null,
  email text,
  headline text not null,
  fields jsonb not null check(jsonb_typeof(fields) = 'object'),
  search_text text not null,
  score integer,
  flag text not null default '',
  contact_key text,
  match_kind text check(match_kind in ('exact','name','email','ambiguous')),
  review text not null default 'new' check(review in ('new','verify','shortlist','hold','exclude')),
  notes text not null default '' check(length(notes)<=4000),
  opportunity_id uuid,
  version integer not null default 1,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key(project_id,id),
  check(id=source||':'||row_num::text),
  foreign key(project_id,contact_key) references public.crm_prospects(project_id,id),
  foreign key(project_id,opportunity_id) references public.crm_opportunities(project_id,id)
);
create index crm_prospect_contact on public.crm_prospects(project_id,contact_key);
create index crm_prospect_source on public.crm_prospects(project_id,source,row_num);

create table public.crm_proposals (
  project_id uuid not null references public.projects(id),
  id uuid not null,
  reference text not null check(length(btrim(reference)) between 1 and 120),
  title text not null check(length(btrim(title)) between 1 and 240),
  institution text not null check(length(btrim(institution)) between 1 and 240),
  sponsor text not null check(length(btrim(sponsor)) between 1 and 160),
  cycle text not null check(length(btrim(cycle)) between 1 and 100),
  owner_id uuid references auth.users(id) on delete set null,
  status text not null check(status in ('draft','submitted','awarded','declined','withdrawn')),
  confirmed_on date,
  evidence text check(length(btrim(evidence)) between 1 and 800),
  submitted_on date,
  decision_on date,
  next_action text check(length(btrim(next_action)) between 1 and 400),
  due_on date,
  notes text not null default '' check(length(notes)<=4000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  version integer not null default 1,
  primary key(project_id,id),
  check((confirmed_on is null) = (evidence is null)),
  check((next_action is null) = (due_on is null)),
  check(submitted_on is null or status <> 'draft'),
  check(decision_on is null or status in ('awarded','declined','withdrawn')),
  check(submitted_on is null or decision_on is null or submitted_on<=decision_on)
);
create unique index crm_proposal_reference on public.crm_proposals(project_id, lower(btrim(reference)));
create unique index crm_proposal_identity on public.crm_proposals(project_id,lower(btrim(sponsor)),lower(btrim(cycle)),lower(btrim(institution)),lower(btrim(title)));
create table public.crm_proposal_links (
  project_id uuid not null,
  proposal_id uuid not null,
  prospect_id text,
  opportunity_id uuid,
  check(num_nonnulls(prospect_id,opportunity_id)=1),
  unique(project_id,proposal_id,prospect_id),
  unique(project_id,proposal_id,opportunity_id),
  foreign key(project_id,proposal_id) references public.crm_proposals(project_id,id) on delete cascade,
  foreign key(project_id,prospect_id) references public.crm_prospects(project_id,id),
  foreign key(project_id,opportunity_id) references public.crm_opportunities(project_id,id)
);
-- Only the checked routines below read or change these rows.
alter table public.crm_prospects enable row level security;
alter table public.crm_proposals enable row level security;
alter table public.crm_proposal_links enable row level security;
revoke all on public.crm_prospects,public.crm_proposals,public.crm_proposal_links from public,anon,authenticated;

create function public.crm_research_guard(p_project_id uuid)
returns void language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not coalesce(public.is_sales_support_staff(p_project_id),false) then
    raise exception 'Sales & Support access is required.' using errcode='42501';
  end if;
end $$;
revoke all on function public.crm_research_guard(uuid) from public,anon,authenticated;

-- Page only summary columns. Source data, contact addresses and notes never enter a URL.
create function public.crm_prospect_page(p_project_id uuid,p_search text,p_source text,p_filter text,p_offset int)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare words text[]:=regexp_split_to_array(lower(btrim(left(coalesce(p_search,''),180))),'[[:space:]]+');
begin
  perform public.crm_research_guard(p_project_id);
  return (
    with matches as materialized (
      select r.id,r.name,r.institution,r.source,r.row_num,r.headline,r.score,r.flag,r.review,r.opportunity_id,
        r.email,r.match_kind
      from public.crm_prospects r
      where r.project_id=p_project_id and (p_source='' or r.source=p_source)
        and case p_filter
          when '' then true when 'missing' then r.email is null
          when 'address' then r.fields->>'Email note' is not null and r.email is not null
          when 'repeat' then r.flag='Repeated name'
          when 'uncertain' then r.match_kind in ('name','email','ambiguous')
          when 'linked' then r.opportunity_id is not null
          else r.review=p_filter end
        and (p_search='' or not exists (
          select 1 from unnest(words) w where strpos(r.search_text||' '||lower(r.notes),w)=0))
    ), page as (
      select * from matches order by (source='contacts') desc,source,row_num
      offset greatest(0,p_offset) limit 40
    )
    select jsonb_build_object('total',(select count(*) from matches),
      'counts',(select jsonb_object_agg(source,n) from (select source,count(*) n from public.crm_prospects
        where project_id=p_project_id group by source) sums),
      'rows', coalesce((select jsonb_agg(to_jsonb(page) order by (source='contacts') desc,source,row_num) from page),'[]'))
  );
end $$;

create function public.crm_prospect_detail(p_project_id uuid,p_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform public.crm_research_guard(p_project_id);
  return (
    select (to_jsonb(r)-'search_text'-'project_id'-'updated_by') || jsonb_build_object(
      'related',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'source',s.source,'row_num',s.row_num,
        'name',s.name,'headline',s.headline,'match_kind',s.match_kind) order by s.source,s.row_num)
        from public.crm_prospects s where s.project_id=p_project_id and s.id<>r.id and
          (s.id=r.contact_key or (s.contact_key=r.id and r.source='contacts'))),'[]'),
      'proposals',coalesce((select jsonb_agg(g.reference order by g.reference) from public.crm_proposal_links l
        join public.crm_proposals g on (g.project_id,g.id)=(l.project_id,l.proposal_id)
        where l.project_id=p_project_id and l.prospect_id=r.id),'[]'))
    from public.crm_prospects r where r.project_id=p_project_id and r.id=p_id
  );
end $$;

create function public.crm_review_prospect(p_project_id uuid,p_id text,p_version int,p_review text,p_notes text)
returns integer language plpgsql security definer set search_path='' as $$
begin
  perform public.crm_research_guard(p_project_id);
  update public.crm_prospects set review=p_review,notes=btrim(p_notes),updated_at=now(),updated_by=auth.uid(),version=version+1
  where project_id=p_project_id and id=p_id and version=p_version;
  if not found then raise exception 'Reopen this prospect to see the latest changes.' using errcode='40001'; end if;
  return p_version+1;
end $$;

-- The existing pipeline editor still collects an owner, action and date. Creating a lead
-- and linking the contact are one transaction. Replaying a save cannot create a second lead.
create function public.crm_prospect_lead(p_project_id uuid,p_id text,p_version int,p_request_id uuid,p_lead jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare row_data public.crm_prospects; result jsonb;
begin
  perform public.crm_research_guard(p_project_id);
  select * into strict row_data from public.crm_prospects where project_id=p_project_id and id=p_id and source='contacts' for update;
  if row_data.opportunity_id is not null and exists(select 1 from public.crm_requests where project_id=p_project_id
    and request_id=p_request_id and actor_id=auth.uid() and crm_requests.result->>'opportunity_id'=row_data.opportunity_id::text) then
    return jsonb_build_object('opportunity_id',row_data.opportunity_id,'version',1);
  end if;
  if row_data.version is distinct from p_version or row_data.opportunity_id is not null then
    raise exception 'Reopen the contact before creating a lead.' using errcode='40001';
  end if;
  result:=public.crm_write_lead(p_project_id,p_request_id,'create',null,null,p_lead);
  if result ? 'replayed' or result->>'opportunity_id' is null then raise exception 'Request already used.' using errcode='23505'; end if;
  update public.crm_prospects set opportunity_id=(result->>'opportunity_id')::uuid,updated_by=auth.uid(),
    updated_at=now(),version=version+1 where project_id=p_project_id and id=p_id;
  return result;
end $$;

-- Links use project-scoped foreign keys and do not take part in the proposal counts.
create function public.crm_grant_page(p_project_id uuid,p_search text,p_status text,p_included boolean,p_offset int)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform public.crm_research_guard(p_project_id);
  return (
    with matching as materialized (
      select g.* from public.crm_proposals g
      where g.project_id=p_project_id and (p_status='' or g.status=p_status)
        and (not p_included or g.confirmed_on is not null)
        and (p_search='' or strpos(lower(concat_ws(' ',g.title,g.institution,g.reference,g.sponsor,g.cycle,g.notes,
           g.evidence,g.next_action,public.crm_staff_name(p_project_id,g.owner_id))),lower(btrim(p_search)))>0
          or exists (select 1 from public.crm_proposal_links l
            left join public.crm_prospects p on p.project_id=l.project_id and p.id=l.prospect_id
            left join public.crm_leads o on o.project_id=l.project_id and o.id=l.opportunity_id
            where l.project_id=p_project_id and l.proposal_id=g.id and
              strpos(lower(concat_ws(' ',p.name,p.institution,o.title,o.organization_name,o.contact_name)),lower(btrim(p_search)))>0))
    ), page as (
      select * from matching order by due_on nulls last,updated_at desc,id offset greatest(0,p_offset) limit 40
    )
    select jsonb_build_object('total',(select count(*) from matching),
      'all',count(*),'confirmed',count(confirmed_on),
      'submitted',count(*) filter(where status='submitted'),'awarded',count(*) filter(where status='awarded'),
      'rows',coalesce((select jsonb_agg((to_jsonb(g)-'project_id'-'updated_by') || jsonb_build_object('links',coalesce((
        select jsonb_agg(jsonb_build_object('kind',case when l.prospect_id is not null then 'prospect' else 'lead' end,
          'id',coalesce(l.prospect_id,l.opportunity_id::text),
          'label',coalesce(p.name||' · '||p.institution,o.title||' · '||o.organization_name)))
        from public.crm_proposal_links l
        left join public.crm_prospects p on p.project_id=l.project_id and p.id=l.prospect_id
        left join public.crm_leads o on o.project_id=l.project_id and o.id=l.opportunity_id
        where l.project_id=p_project_id and l.proposal_id=g.id),'[]'))
        order by g.due_on nulls last,g.updated_at desc,g.id) from page g),'[]'))
    from public.crm_proposals where project_id=p_project_id
  );
end $$;

create function public.crm_grant_options(p_project_id uuid,p_search text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q text:=lower(btrim(p_search));
begin
  perform public.crm_research_guard(p_project_id);
  return (
    select coalesce(jsonb_agg(to_jsonb(a)),'[]') from (
      (select 'lead' as kind,id::text,title||' · '||organization_name as label
        from public.crm_leads where project_id=p_project_id and strpos(lower(concat_ws(' ',title,organization_name,contact_name,contact_email)),q)>0
        order by updated_at desc,id limit 10)
      union all
      (select 'prospect',id,name||' · '||institution
        from public.crm_prospects where project_id=p_project_id and source='contacts' and length(q)>=2
          and strpos(lower(concat_ws(' ',name,institution,email)),q)>0 order by row_num limit 12)
    ) a
  );
end $$;

create function public.crm_save_proposal(p_project_id uuid,p_id uuid,p_version int,p_data jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare g public.crm_proposals; item jsonb;
begin
  perform public.crm_research_guard(p_project_id);
  if not coalesce(public.crm_is_eligible_owner(p_project_id,(p_data->>'owner_id')::uuid),false) then
    raise exception 'Choose a current sales owner.' using errcode='22023';
  end if;
  if jsonb_typeof(p_data->'links') is distinct from 'array' or jsonb_array_length(p_data->'links')>100 then
    raise exception 'Invalid proposal links.' using errcode='22023';
  end if;
  g.reference:=btrim(p_data->>'reference'); g.institution:=btrim(p_data->>'institution');
  g.sponsor:=btrim(p_data->>'sponsor'); g.cycle:=btrim(p_data->>'cycle'); g.title:=btrim(p_data->>'title');
  g.owner_id:=(p_data->>'owner_id')::uuid; g.status:=p_data->>'status';
  g.confirmed_on:=nullif(p_data->>'confirmed_on','')::date; g.evidence:=nullif(btrim(p_data->>'evidence'),'');
  g.submitted_on:=nullif(p_data->>'submitted_on','')::date; g.decision_on:=nullif(p_data->>'decision_on','')::date;
  g.next_action:=nullif(btrim(p_data->>'next_action'),''); g.due_on:=nullif(p_data->>'due_on','')::date;
  g.notes:=coalesce(btrim(p_data->>'notes'),'');
  if greatest(g.confirmed_on,g.submitted_on,g.decision_on)>public.crm_business_today() then
    raise exception 'Use actual event dates. Future dates belong in the next action.' using errcode='22023';
  end if;
  if p_version=0 then
    insert into public.crm_proposals(project_id,id,reference,title,institution,sponsor,cycle,owner_id,status,
      confirmed_on,evidence,submitted_on,decision_on,next_action,due_on,notes,updated_by)
    values(p_project_id,p_id,g.reference,g.title,g.institution,g.sponsor,g.cycle,g.owner_id,g.status,
      g.confirmed_on,g.evidence,g.submitted_on,g.decision_on,g.next_action,g.due_on,g.notes,auth.uid());
  else
    update public.crm_proposals set reference=g.reference,title=g.title,institution=g.institution,sponsor=g.sponsor,
      cycle=g.cycle,owner_id=g.owner_id,status=g.status,confirmed_on=g.confirmed_on,evidence=g.evidence,
      submitted_on=g.submitted_on,decision_on=g.decision_on,next_action=g.next_action,due_on=g.due_on,notes=g.notes,
      updated_by=auth.uid(),updated_at=now(),version=version+1
      where project_id=p_project_id and id=p_id and version=p_version;
    if not found then raise exception 'Reopen this proposal to see the latest changes.' using errcode='40001'; end if;
    delete from public.crm_proposal_links where project_id=p_project_id and proposal_id=p_id;
  end if;
  for item in select value from jsonb_array_elements(p_data->'links') loop
    insert into public.crm_proposal_links(project_id,proposal_id,prospect_id,opportunity_id)
    values(p_project_id,p_id,case when item->>'kind'='prospect' then item->>'id' end,
      case when item->>'kind'='lead' then (item->>'id')::uuid end);
  end loop;
  return p_id;
exception
  when unique_violation then raise exception 'This proposal or link already exists. Check the reference and linked records.' using errcode='23505';
  when check_violation or not_null_violation then raise exception 'Check required fields, dates and evidence.' using errcode='22023';
  when foreign_key_violation then raise exception 'Choose a valid contact or lead from this project.' using errcode='22023';
end $$;
revoke all on function public.crm_prospect_page(uuid,text,text,text,integer) from public,anon;
grant execute on function public.crm_prospect_page(uuid,text,text,text,integer) to authenticated;
revoke all on function public.crm_prospect_detail(uuid,text) from public,anon;
grant execute on function public.crm_prospect_detail(uuid,text) to authenticated;
revoke all on function public.crm_review_prospect(uuid,text,integer,text,text) from public,anon;
grant execute on function public.crm_review_prospect(uuid,text,integer,text,text) to authenticated;
revoke all on function public.crm_prospect_lead(uuid,text,integer,uuid,jsonb) from public,anon;
grant execute on function public.crm_prospect_lead(uuid,text,integer,uuid,jsonb) to authenticated;
revoke all on function public.crm_grant_page(uuid,text,text,boolean,integer) from public,anon;
grant execute on function public.crm_grant_page(uuid,text,text,boolean,integer) to authenticated;
revoke all on function public.crm_grant_options(uuid,text) from public,anon;
grant execute on function public.crm_grant_options(uuid,text) to authenticated;
revoke all on function public.crm_save_proposal(uuid,uuid,integer,jsonb) from public,anon;
grant execute on function public.crm_save_proposal(uuid,uuid,integer,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
