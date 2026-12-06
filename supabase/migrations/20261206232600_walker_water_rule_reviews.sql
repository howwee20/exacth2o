-- Operator decisions are durable and personal. Saving a review cannot enqueue
-- a control command, pause a study, or alter settings on another machine.
create table public.walker_water_rule_reviews(
 reviewer uuid not null default auth.uid() references auth.users(id) on delete cascade,
 rule_id text not null check(rule_id ~ '^[a-z0-9._-]{1,100}$'),
 revision text not null check(length(revision) between 1 and 1000),
 decision text not null check(decision in ('approve','remove')),
 primary key(reviewer,rule_id)
);
alter table public.walker_water_rule_reviews enable row level security;
revoke all on public.walker_water_rule_reviews from public,anon,authenticated;
grant select, insert(rule_id,revision,decision), update(rule_id,revision,decision), delete on public.walker_water_rule_reviews to authenticated;
create policy own_walker_rule_review on public.walker_water_rule_reviews for all to authenticated using(
 reviewer=(select auth.uid()) and public.has_walker_observation_access('33333333-3333-4333-8333-333333333331','balena:a1c4ace2b367fbee8521f1aff6a6329b','observe')
) with check(
 reviewer=(select auth.uid()) and public.has_walker_observation_access('33333333-3333-4333-8333-333333333331','balena:a1c4ace2b367fbee8521f1aff6a6329b','observe')
);
