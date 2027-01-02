begin;

create table if not exists public.vinoteka_grapes (
  id text primary key default gen_random_uuid()::text,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  aliases text[] not null default array[]::text[],
  review_aliases text[] not null default array[]::text[], -- disputed source names; never matched
  source_url text
);

alter table public.vinoteka_grapes enable row level security;
revoke all on public.vinoteka_grapes from public, anon, authenticated;

create or replace function public.vinoteka_grape_key(value text)
returns text language sql immutable strict set search_path = pg_catalog
as $$ select lower(btrim(regexp_replace(normalize(value, NFKC), '[[:space:]]+', ' ', 'g'))) $$;
revoke all on function public.vinoteka_grape_key(text) from public, anon, authenticated;

create unique index if not exists vinoteka_grapes_name_key
on public.vinoteka_grapes (public.vinoteka_grape_key(name));

create or replace function public.vinoteka_grape_prefix(prefix text)
returns table(name text) language sql stable security definer set search_path = pg_catalog
as $$
  with q as (select public.vinoteka_grape_key(prefix) as key)
  select g.name
  from public.vinoteka_grapes g cross join q
  where char_length(prefix) <= 120 and q.key <> ''
    and exists (select 1 from unnest(array_prepend(g.name, g.aliases)) n(value)
                where starts_with(public.vinoteka_grape_key(n.value), q.key))
  order by (public.vinoteka_grape_key(g.name) = q.key) desc,
    starts_with(public.vinoteka_grape_key(g.name), q.key) desc,
    public.vinoteka_grape_key(g.name), g.id
  limit 8
$$;

create or replace function public.vinoteka_grape_exact(names text[])
returns text[] language sql stable security definer set search_path = pg_catalog
as $$
  select case when cardinality(names) between 1 and 32 then coalesce((
    select array_agg(match.name order by n.ord)
    from unnest(names) with ordinality as n(value, ord)
    cross join lateral (select public.vinoteka_grape_key(n.value) as key) q
    cross join lateral (
      select case when count(*) = 1 then min(g.name) end as name
      from public.vinoteka_grapes g
      where char_length(n.value) <= 120 and q.key <> ''
        and exists (select 1 from unnest(array_prepend(g.name, g.aliases)) term(value)
                    where public.vinoteka_grape_key(term.value) = q.key)
    ) match
  ), array[]::text[]) else array[]::text[] end
$$;

revoke all on function public.vinoteka_grape_prefix(text), public.vinoteka_grape_exact(text[]) from public, anon, authenticated;
grant execute on function public.vinoteka_grape_prefix(text), public.vinoteka_grape_exact(text[]) to anon, authenticated;
-- Existing restricted Telegram worker role. No table access or prefix RPC.
revoke all on public.vinoteka_grapes from vinoteka_pairing_bot;
revoke all on function public.vinoteka_grape_prefix(text), public.vinoteka_grape_key(text), public.vinoteka_grape_exact(text[]) from vinoteka_pairing_bot;
create or replace function vinoteka_pairing.grape_exact(names text[])
returns text[] language sql stable security definer set search_path = pg_catalog
as $$ select public.vinoteka_grape_exact(names) $$;
revoke all on function vinoteka_pairing.grape_exact(text[]) from public, anon, authenticated;
grant execute on function vinoteka_pairing.grape_exact(text[]) to vinoteka_pairing_bot;

commit;
