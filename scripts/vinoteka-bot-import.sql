-- Apply in the Vinoteka project SQL Editor before enabling bot import.
begin;
create table if not exists vinoteka_pairing.import_receipts (
 owner_id uuid not null references auth.users(id) on delete cascade,
 request_id uuid not null,
 primary key(owner_id, request_id)
);
alter table vinoteka_pairing.import_receipts enable row level security;
revoke all on vinoteka_pairing.import_receipts from public, anon, authenticated, service_role, vinoteka_pairing_bot;

create or replace function vinoteka_pairing.import_wine(p_chat bigint,p_request uuid,p_card jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
 owner uuid;
 doc jsonb;
 item jsonb;
 existing jsonb;
 result text;
 matches int;
 label text := btrim(p_card->>'name');
 maker text := btrim(p_card->>'winery');
 year text := btrim(p_card->>'year');
begin
 if p_chat is null or p_chat<=0 or p_request is null or p_card is null or jsonb_typeof(p_card)<>'object' or octet_length(p_card::text)>4096 or coalesce(length(label),0) not between 1 and 160 or coalesce(length(maker),0) not between 1 and 120 or coalesce(year,'') !~ '^(18|19|20)[0-9]{2}$' then return 'invalid'; end if;
 select owner_id into owner from vinoteka_pairing.links where telegram_chat_id=p_chat and telegram_user_id=p_chat for share;
 if not found then return 'unlinked'; end if;
 insert into public.vinoteka_journals(owner_id) values(owner) on conflict do nothing;
 select journal into doc from public.vinoteka_journals where owner_id=owner for update;
 if exists(select 1 from vinoteka_pairing.import_receipts where owner_id=owner and request_id=p_request) then return 'already_saved'; end if;
 select count(*) into matches from jsonb_array_elements(doc->'entries') e where lower(btrim(e->>'name'))=lower(label) and lower(btrim(e->>'winery'))=lower(maker) and e->>'year'=year;
 if matches>1 then return 'ambiguous'; end if;
 if matches=1 then
  select e into existing from jsonb_array_elements(doc->'entries') e where lower(btrim(e->>'name'))=lower(label) and lower(btrim(e->>'winery'))=lower(maker) and e->>'year'=year;
  if existing->>'status'='tasted' then return 'already_tasted'; end if;
  if existing->>'status'<>'wish' then return 'ambiguous'; end if;
  select jsonb_agg(case when e=existing then e||jsonb_build_object('status','tasted','tastedAt',to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')) else e end order by ordinal) into item from jsonb_array_elements(doc->'entries') with ordinality t(e,ordinal);
  result:='moved';
 else
  -- A plausible matching card with incomplete identity needs manual resolution.
  if exists(select 1 from jsonb_array_elements(doc->'entries') e where lower(btrim(e->>'name'))=lower(label) and (coalesce(btrim(e->>'winery'),'')='' or lower(btrim(e->>'winery'))=lower(maker)) and coalesce(e->>'year','') in ('',year)) then return 'ambiguous'; end if;
  item:=jsonb_build_array(jsonb_build_object('id',p_request,'status','wish','name',label,'winery',maker,'year',year,'country',left(coalesce(p_card->>'country',''),80),'region',left(coalesce(p_card->>'region',''),120),'grape',left(coalesce(p_card->>'grape',''),120),'alcohol',left(coalesce(p_card->>'alcohol',''),20),'style',case p_card->>'style' when 'Красное' then 'Красное' when 'Белое' then 'Белое' when 'Розовое' then 'Розовое' when 'Игристое' then 'Игристое' else '' end,'wineType',left(coalesce(p_card->>'wineType',''),80),'source',case when p_card->>'source' ~ '^https://' then left(p_card->>'source',600) else '' end)) || (doc->'entries');
  result:='added';
 end if;
 update public.vinoteka_journals set journal=jsonb_set(doc,'{entries}',item),revision=revision+1 where owner_id=owner;
 insert into vinoteka_pairing.import_receipts values(owner,p_request);
 return result;
end;
$$;
revoke all on function vinoteka_pairing.import_wine(bigint,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function vinoteka_pairing.import_wine(bigint,uuid,jsonb) to vinoteka_pairing_bot;
commit;
select 'vinoteka_bot_import_ready' as migration_status;
