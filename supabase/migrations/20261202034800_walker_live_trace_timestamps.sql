-- Keep individual measurements for the live end of the graph. Older history keeps
-- the existing bucket size, point budget and installation access rules.
do $$
declare
  definition text := pg_get_functiondef('public.walker_live_observation_snapshot(uuid,text,integer,integer)'::regprocedure);
  previous text := $fragment$to_timestamp(
        floor(extract(epoch from reading.device_recorded_at) / bucket_seconds) *
        bucket_seconds
      ) as point_at$fragment$;
  replacement text := $fragment$case when reading.device_recorded_at >= range_end - interval '2 hours'
        then reading.device_recorded_at
        else to_timestamp(floor(extract(epoch from reading.device_recorded_at) / bucket_seconds) * bucket_seconds)
      end as point_at$fragment$;
begin
  if array_length(string_to_array(definition,previous),1) <> 2 then
    raise exception 'Unexpected Walker trace time aggregation';
  end if;
  execute replace(definition,previous,replacement);
end $$;
