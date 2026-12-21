-- Disable research endpoints and keep imported rows, reviews, proposals and leads.
begin;
revoke execute on function public.crm_prospect_page(uuid,text,text,text,integer) from authenticated;
revoke execute on function public.crm_prospect_detail(uuid,text) from authenticated;
revoke execute on function public.crm_review_prospect(uuid,text,integer,text,text) from authenticated;
revoke execute on function public.crm_prospect_lead(uuid,text,integer,uuid,jsonb) from authenticated;
revoke execute on function public.crm_grant_page(uuid,text,text,boolean,integer) from authenticated;
revoke execute on function public.crm_grant_options(uuid,text) from authenticated;
revoke execute on function public.crm_save_proposal(uuid,uuid,integer,jsonb) from authenticated;
notify pgrst,'reload schema';
commit;
