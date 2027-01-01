begin;
-- Substitute the SHA-256 hex digest of an independent 32-byte random token.
-- Hash the UTF-8 spelling of the token. Never put the token itself in SQL.
create table if not exists room_private.archive_access (
  singleton boolean primary key default true check (singleton),
  digest bytea not null check (octet_length(digest) = 32)
);
alter table room_private.archive_access enable row level security;
revoke all on room_private.archive_access from public, anon, authenticated;
insert into room_private.archive_access (digest) values (decode('__TOKEN_SHA256__','hex'))
  on conflict (singleton) do update set digest = excluded.digest;

-- A stable call sees a single database snapshot. There is no dynamic SQL or write path.
create or replace function room_private.read_archive(payload jsonb)
returns jsonb language plpgsql stable security definer
set search_path = ''
set timezone = 'UTC'
set datestyle = 'ISO, YMD'
as $function$
declare
  config jsonb;
  denied constant jsonb := '{"ok":false}';
begin
  if jsonb_typeof(payload->'token') is distinct from 'string'
     or octet_length(payload::text) > 512 or length(payload->>'token') <> 64
     or not exists (select from room_private.archive_access
          where singleton and digest = sha256(convert_to(payload->>'token','UTF8'))) then
    return denied;
  end if;
  select jsonb_build_object('group_hash',encode(s.group_hash,'hex'),'admin_hash',encode(s.admin_hash,'hex'))
    into strict config from room_private.settings s where s.singleton;
  if payload->>'mode' = 'health' then
    perform b.id from room_private.bookings b limit 1;
    return jsonb_build_object('ok',
      exists (select from room_private.rooms where active)
      and has_function_privilege('anon','public.room_api(jsonb)','execute')
      and has_function_privilege('anon','room_private.handle_request(jsonb)','execute')
      and not has_table_privilege('anon','room_private.bookings','select'));
  elsif payload->>'mode' = 'snapshot' then
    return jsonb_build_object(
      'version', 1, 'createdAt', statement_timestamp(), 'settings', config,
      'rooms', (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]') from room_private.rooms r),
      'bookings', (select coalesce(jsonb_agg(
        to_jsonb(b) || jsonb_build_object('device_hash',encode(b.device_hash,'hex')) order by b.id
      ), '[]') from room_private.bookings b)
    );
  end if;
  return denied;
end;
$function$;

create or replace function public.room_archive(payload jsonb)
returns jsonb language sql stable security invoker set search_path = ''
as $function$ select room_private.read_archive(payload); $function$;
revoke all on function room_private.read_archive(jsonb), public.room_archive(jsonb)
  from public, anon, authenticated;
grant execute on function room_private.read_archive(jsonb), public.room_archive(jsonb) to anon;
notify pgrst, 'reload schema';
commit;
