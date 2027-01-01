-- Apply after the base vinoteka-storage.sql (and reapply after any rerun of it).
-- Existing rows keep winery; no brand is inferred. No publication or grant changes.
begin;

alter table public.vinoteka_catalog_wines
  add column if not exists brand text not null default '' check (length(brand) <= 120);

create or replace function public.vinoteka_recommend_catalog_wine(wine_id uuid)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  caller uuid := auth.uid();
  selected public.vinoteka_catalog_wines%rowtype;
  current_journal jsonb;
  previous_status text;
  entry jsonb;
begin
  if caller is null then raise exception 'Sign in required' using errcode='42501'; end if;
  select * into selected from public.vinoteka_catalog_wines where id=wine_id and publication_state='published';
  if not found then raise exception 'Wine is not published' using errcode='P0002'; end if;
  insert into public.vinoteka_journals (owner_id) values (caller) on conflict (owner_id) do nothing;
  select journal into current_journal from public.vinoteka_journals where owner_id=caller for update;
  select e->>'status' into previous_status from pg_catalog.jsonb_array_elements(current_journal->'entries') e
    where e->>'catalogId'=wine_id::text
    order by case when e->>'status'='tasted' then 0 else 1 end limit 1;
  if found then return case when previous_status='tasted' then 'already_tasted' else 'already_recommended' end; end if;
  entry := pg_catalog.jsonb_build_object('id',pg_catalog.gen_random_uuid(),'catalogId',selected.id,
    'status','wish','name',selected.name,'winery',selected.winery,'country',selected.country,
    'region',selected.region,'year',selected.vintage,'style',selected.style,'wineType',selected.wine_type,
    'grape',selected.grape,'guide',selected.guide,'score',coalesce(selected.guide_score::text,''),'source',selected.guide_source);
  if btrim(selected.brand) <> '' then
    entry := entry || pg_catalog.jsonb_build_object('brand',selected.brand);
  end if;
  update public.vinoteka_journals set journal=pg_catalog.jsonb_set(current_journal,'{entries}',
    pg_catalog.jsonb_build_array(entry)||(current_journal->'entries')),revision=revision+1 where owner_id=caller;
  return 'added';
end;
$$;
revoke all on function public.vinoteka_recommend_catalog_wine(uuid) from public,anon,authenticated;
grant execute on function public.vinoteka_recommend_catalog_wine(uuid) to authenticated;

commit;
