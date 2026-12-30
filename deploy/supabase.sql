-- 在专用 Supabase 项目的 SQL Editor 中整段执行。首次结果的两列口令请分别妥善保管。
-- 重复执行不会改变已有口令、预约和房间。room_private 不应加入 Exposed schemas。
begin;
create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
set local search_path = pg_catalog, extensions;
create schema if not exists room_private;
revoke all on schema room_private from public, anon, authenticated;

create table if not exists room_private.settings (
  singleton boolean primary key default true check (singleton),
  group_hash bytea not null,
  admin_hash bytea not null
);

create table if not exists room_private.rooms (
  id text primary key default gen_random_uuid()::text,
  building text not null check (char_length(building) between 1 and 24),
  number text not null check (char_length(number) between 1 and 24),
  active boolean not null default true,
  unique (building, number)
);

insert into room_private.rooms (id, building, number) values
  ('a103', '信息北楼', 'A103'),
  ('a104', '信息北楼', 'A104'),
  ('a106', '信息北楼', 'A106'),
  ('c204', '信息南楼', 'C204')
on conflict do nothing;

create table if not exists room_private.bookings (
  id text primary key default gen_random_uuid()::text,
  room text not null references room_private.rooms(id),
  day date not null,
  starts integer not null check (starts >= 0),
  ends integer not null check (ends <= 1440 and starts < ends),
  name text not null check (char_length(name) between 1 and 24),
  purpose text not null default '' check (char_length(purpose) <= 60),
  device_hash bytea not null,
  created timestamptz not null default now(),
  -- 右端点不包括在内。两个客户端同时写入时，由索引保证同一时段只能成功一次。
  constraint room_no_overlap exclude using gist (
    room with =, day with =, int4range(starts, ends, '[)') with &&
  )
);
create index if not exists booking_day_idx on room_private.bookings (day, starts);
-- 旧预约保留空号码。只在通过群口令验证后按单条预约 ID 读取。
alter table room_private.bookings add column if not exists phone text not null default ''
  check (char_length(phone) <= 32);

alter table room_private.settings enable row level security;
alter table room_private.rooms enable row level security;
alter table room_private.bookings enable row level security;
revoke all on all tables in schema room_private from public, anon, authenticated;

-- 仅限项目所有者在 SQL Editor 中调用。表里只保留随机口令的摘要。
create or replace function room_private.rotate_keys(which text)
returns table(group_code text, admin_code text)
language plpgsql security invoker set search_path = ''
as $$
begin
  group_code := left(replace(gen_random_uuid()::text, '-', ''), 20);
  admin_code := replace(gen_random_uuid()::text, '-', '');
  if which = 'initial' then
    insert into room_private.settings (group_hash, admin_hash)
    values (sha256(convert_to(group_code, 'UTF8')), sha256(convert_to(admin_code, 'UTF8')))
    on conflict do nothing;
  elsif which = 'group' then
    update room_private.settings set group_hash = sha256(convert_to(group_code, 'UTF8'));
    admin_code := null;
  elsif which = 'admin' then
    update room_private.settings set admin_hash = sha256(convert_to(admin_code, 'UTF8'));
    group_code := null;
  else
    raise exception '请选择 initial、group 或 admin';
  end if;
  if found then return next; end if;
end;
$$;
revoke all on function room_private.rotate_keys(text) from public, anon, authenticated;

-- 私有函数校验完整请求，仅返回受控字段。不信任客户端提交的 mine、管理员标志或姓名。
create or replace function room_private.handle_request(payload jsonb)
returns jsonb language plpgsql security definer
set search_path = ''
set timezone = 'UTC'
set datestyle = 'ISO, YMD'
as $$
declare
  op text := payload->>'action';
  admin_code text := coalesce(payload->>'admin', '');
  is_admin boolean := admin_code <> '';
  config room_private.settings%rowtype;
  token bytea;
  item_id text := nullif(payload->>'id', '');
  room_id text := nullif(payload->>'room', '');
  first_day date;
  last_day date;
  start_min integer;
  end_min integer;
  person text;
  reason text;
  contact_number text;
  building_name text;
  room_number text;
  denied constant jsonb := '{"error":"没有操作权限或记录已不存在","kind":"permission"}';
  invalid constant jsonb := '{"error":"请检查提交的日期、时间和填写内容","kind":"validation"}';
begin
  if jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text) > 8192 then
    return invalid;
  end if;
  select * into config from room_private.settings where singleton;
  if not found or jsonb_typeof(payload->'code') is distinct from 'string'
     or sha256(convert_to(payload->>'code', 'UTF8')) is distinct from config.group_hash then
    return '{"error":"群口令不正确，请重新输入","kind":"access"}';
  end if;
  if is_admin and (jsonb_typeof(payload->'admin') is distinct from 'string'
     or sha256(convert_to(admin_code, 'UTF8')) is distinct from config.admin_hash) then
    return '{"error":"管理员口令不正确","kind":"permission"}';
  end if;
  if jsonb_typeof(payload->'device') is distinct from 'string'
     or payload->>'device' !~ '^[0-9a-fA-F]{64}$' then
    return '{"error":"设备凭据无效，请重新打开页面","kind":"validation"}';
  end if;
  token := sha256(decode(payload->>'device', 'hex'));

  if op = 'list' then
    if coalesce(payload->>'from', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(payload->>'to', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      return invalid;
    end if;
    first_day := (payload->>'from')::date;
    last_day := (payload->>'to')::date;
    if last_day - first_day not between 0 and 92 then
      return '{"error":"查询范围须为 1 至 93 天","kind":"validation"}';
    end if;
    return jsonb_build_object(
      'admin', is_admin,
      'rooms', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', r.id, 'building', r.building, 'number', r.number, 'active', r.active
        ) order by r.building, r.number) from room_private.rooms r
      ), '[]'::jsonb),
      'bookings', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', b.id, 'room', b.room, 'date', b.day, 'start', b.starts, 'end', b.ends,
          'name', b.name, 'purpose', b.purpose, 'mine', b.device_hash = token, 'created', b.created,
          'hasPhone', b.phone <> ''
        ) order by b.day, b.starts, b.room)
        from room_private.bookings b
        where b.day between first_day and last_day and (room_id is null or b.room = room_id)
      ), '[]'::jsonb)
    );
  elsif op = 'contact' then
    select b.phone into contact_number from room_private.bookings b where b.id = item_id;
    if not found then return denied; end if;
    return jsonb_build_object('phone',contact_number);
  elsif op = 'cancel' then
    delete from room_private.bookings b
    where b.id = item_id and (is_admin or b.device_hash = token);
    if not found then return denied; end if;
    return '{"ok":true}';
  elsif op = 'room' then
    if not is_admin then return denied; end if;
    building_name := regexp_replace(payload->>'building', '^[[:space:]　]+|[[:space:]　]+$', '', 'g');
    room_number := upper(regexp_replace(payload->>'number', '^[[:space:]　]+|[[:space:]　]+$', '', 'g'));
    if jsonb_typeof(payload->'building') is distinct from 'string'
       or jsonb_typeof(payload->'number') is distinct from 'string'
       or jsonb_typeof(payload->'active') is distinct from 'boolean'
       or char_length(building_name) not between 1 and 24 or char_length(room_number) not between 1 and 24
       or building_name ~ '[[:cntrl:]]' or room_number ~ '[[:cntrl:]]' then
      return '{"error":"请填写楼名和房号，每项限 1 至 24 字","kind":"validation"}';
    end if;
    if item_id is null then
      insert into room_private.rooms (building, number, active)
      values (building_name, room_number, (payload->>'active')::boolean) returning id into item_id;
    else
      update room_private.rooms r set building = building_name, number = room_number,
        active = (payload->>'active')::boolean where r.id = item_id;
      if not found then return '{"error":"房间不存在","kind":"validation"}'; end if;
    end if;
    return jsonb_build_object('id', item_id);
  elsif op = 'save' then
    if coalesce(payload->>'date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or jsonb_typeof(payload->'start') is distinct from 'number'
       or jsonb_typeof(payload->'end') is distinct from 'number'
       or payload->>'start' !~ '^[0-9]{1,4}$' or payload->>'end' !~ '^[0-9]{1,4}$' then
      return invalid;
    end if;
    first_day := (payload->>'date')::date;
    start_min := (payload->>'start')::integer;
    end_min := (payload->>'end')::integer;
    if first_day < (now() at time zone 'Asia/Shanghai')::date then
      return '{"error":"不能预约过去的日期","kind":"validation"}';
    end if;
    if start_min >= end_min or end_min > 1440 then
      return '{"error":"结束时间须晚于开始时间且不能超过当天","kind":"validation"}';
    end if;
    person := regexp_replace(payload->>'name', '^[[:space:]　]+|[[:space:]　]+$', '', 'g');
    reason := regexp_replace(coalesce(payload->>'purpose', ''), '^[[:space:]　]+|[[:space:]　]+$', '', 'g');
    if jsonb_typeof(payload->'name') is distinct from 'string'
       or coalesce(jsonb_typeof(payload->'purpose'), 'string') <> 'string'
       or char_length(person) not between 1 and 24 or char_length(reason) > 60
       or person ~ '[[:cntrl:]]' or reason ~ '[[:cntrl:]]' then
      return '{"error":"预约人限 1 至 24 字，事由最多 60 字","kind":"validation"}';
    end if;
    -- 旧版客户端不传 phone，改约时保留。传空字符串表示主动清除。
    if payload ? 'phone' then
      contact_number := regexp_replace(payload->>'phone', '^[[:space:]　]+|[[:space:]　]+$', '', 'g');
      if jsonb_typeof(payload->'phone') is distinct from 'string'
         or char_length(contact_number) > 32 or contact_number ~ '[^0-9+() #转xX-]'
         or (contact_number <> '' and char_length(regexp_replace(contact_number, '[^0-9]', '', 'g')) not between 5 and 20) then
        return '{"error":"联系电话须含 5 至 20 位数字，也可留空","kind":"validation"}';
      end if;
    end if;
    perform 1 from room_private.rooms r where r.id = room_id and r.active for share;
    if not found then return '{"error":"房间不存在或已停用","kind":"validation"}'; end if;
    if item_id is null then
      insert into room_private.bookings (room, day, starts, ends, name, purpose, phone, device_hash)
      values (room_id, first_day, start_min, end_min, person, reason, coalesce(contact_number,''), token) returning id into item_id;
    else
      update room_private.bookings b set room = room_id, day = first_day, starts = start_min,
        ends = end_min, name = person, purpose = reason, phone = coalesce(contact_number,b.phone)
      where b.id = item_id and b.day >= (now() at time zone 'Asia/Shanghai')::date
        and (is_admin or b.device_hash = token);
      if not found then return denied; end if;
    end if;
    return jsonb_build_object('id', item_id);
  end if;
  return invalid;
exception
  when exclusion_violation then return '{"error":"该时段已有预约，请刷新日程并选择其他时段","kind":"conflict"}';
  when unique_violation then return '{"error":"该楼已有同名房间","kind":"conflict"}';
  when data_exception or check_violation then return invalid;
  when deadlock_detected or serialization_failure then
    return '{"error":"日程正在变更，请刷新后重试","kind":"conflict"}';
end;
$$;

create or replace function public.room_api(payload jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select room_private.handle_request(payload); $$;

revoke all on function room_private.handle_request(jsonb) from public, anon, authenticated;
revoke all on function public.room_api(jsonb) from public, anon, authenticated;
grant usage on schema room_private to anon;
grant execute on function room_private.handle_request(jsonb), public.room_api(jsonb) to anon;
notify pgrst, 'reload schema';
commit;

select * from room_private.rotate_keys('initial');
