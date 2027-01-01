begin;

-- Expose only a boolean; the worker does not receive account IDs or diary data.
create or replace function vinoteka_pairing.photo_preview_allowed(p_chat bigint)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_chat is not null and p_chat > 0 and exists (
    select 1 from vinoteka_pairing.links
    where telegram_user_id = p_chat and telegram_chat_id = p_chat
  );
$$;
revoke all on function vinoteka_pairing.photo_preview_allowed(bigint)
  from public, anon, authenticated, service_role;
grant execute on function vinoteka_pairing.photo_preview_allowed(bigint) to vinoteka_pairing_bot;

commit;
select 'vinoteka_photo_preview_ready' as migration_status;
