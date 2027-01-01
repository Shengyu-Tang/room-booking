import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

function check(condition) {
  if (!condition) throw new Error('备份数据未通过完整性校验。');
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, min, max = Infinity) => typeof value === 'string' &&
  !/[\0\uD800-\uDFFF]/u.test(value) && [...value].length >= min && [...value].length <= max;
const hash = value => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);

function isDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function timestamp(value) {
  return typeof value === 'string' && isDay(value.slice(0, 10)) &&
    /^.{10}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

export function validateSnapshot(snapshot) {
  check(record(snapshot) && snapshot.version === 1 && timestamp(snapshot.createdAt));
  const { settings, rooms, bookings } = snapshot;
  check(record(settings) && hash(settings.group_hash) && hash(settings.admin_hash));
  check(Array.isArray(rooms) && Array.isArray(bookings));
  const roomIds = new Set();
  const locations = new Set();
  for (const room of rooms) {
    check(record(room) && text(room.id, 1) && !roomIds.has(room.id));
    check(text(room.building, 1, 24) && text(room.number, 1, 24) && typeof room.active === 'boolean');
    const location = JSON.stringify([room.building, room.number]);
    check(!locations.has(location));
    locations.add(location);
    roomIds.add(room.id);
  }

  const ids = new Set();
  const days = new Map();
  for (const row of bookings) {
    check(record(row) && text(row.id, 1) && !ids.has(row.id));
    check(roomIds.has(row.room) && isDay(row.day) && timestamp(row.created) && hash(row.device_hash));
    check(Number.isInteger(row.starts) && Number.isInteger(row.ends) &&
      row.starts >= 0 && row.starts < row.ends && row.ends <= 1440);
    check(text(row.name, 1, 24) && text(row.purpose, 0, 60) && text(row.phone, 0, 32));
    // Historical bookings may predate the phone requirement.
    if (row.phone) {
      const digits = row.phone.replace(/[^0-9]/g, '').length;
      check(/^[0-9+() #转xX-]+$/.test(row.phone) && digits >= 5 && digits <= 20);
    }
    ids.add(row.id);
    const key = JSON.stringify([row.room, row.day]);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(row);
  }
  for (const slots of days.values()) {
    slots.sort((a, b) => a.starts - b.starts);
    for (let i = 1; i < slots.length; i++) check(slots[i - 1].ends <= slots[i].starts);
  }
}

export function buildRestoreSql(snapshot) {
  validateSnapshot(snapshot);
  const source = readFileSync(new URL('../deploy/supabase.sql', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  // Reuse the production schema and RPC. Omit default rooms and initial code generation.
  const body = source.match(/^begin;\n([\s\S]*?)^commit;\s*select \* from room_private\.rotate_keys\('initial'\);\s*$/m);
  const seeds = /^insert into room_private\.rooms \(id, building, number\) values\n[\s\S]*?^on conflict do nothing;$/m;
  if (!body || !seeds.test(body[1]) || !body[1].includes('create schema if not exists room_private;')) {
    throw new Error('数据库安装脚本结构已变化，请核对恢复模板。');
  }
  const schema = body[1].replace(seeds, '').replace('create schema if not exists room_private;', 'create schema room_private;');
  // Base64 prevents values becoming SQL syntax. The resulting file is NOT encrypted.
  const encoded = Buffer.from(JSON.stringify(snapshot), 'utf8').toString('base64');
  return `-- 敏感数据，未加密。仅限在新建的空 Supabase 项目中整段执行。
begin;
do $guard$
begin
  if pg_catalog.to_regnamespace('room_private') is not null
     or exists (select 1 from pg_catalog.pg_class where relnamespace = 'public'::regnamespace)
     or exists (select 1 from pg_catalog.pg_proc where pronamespace = 'public'::regnamespace and proname = 'room_api')
  then raise exception '目标项目非空，恢复已中止。';
  end if;
end;
$guard$;
${schema}
do $restore$
declare
  snapshot jsonb := convert_from(decode('${encoded}','base64'), 'UTF8')::jsonb;
begin
  insert into room_private.settings (group_hash, admin_hash)
    values (decode(snapshot #>> '{settings,group_hash}', 'hex'), decode(snapshot #>> '{settings,admin_hash}', 'hex'));
  insert into room_private.rooms (id, building, number, active)
    select id, building, number, active from jsonb_to_recordset(snapshot->'rooms')
      as r(id text, building text, number text, active boolean);
  insert into room_private.bookings (id, room, day, starts, ends, name, purpose, device_hash, created, phone)
    select id, room, day, starts, ends, name, purpose, decode(device_hash, 'hex'), created, phone
    from jsonb_to_recordset(snapshot->'bookings')
      as b(id text, room text, day date, starts integer, ends integer, name text,
           purpose text, device_hash text, created timestamptz, phone text);
end;
$restore$;
commit;
`;
}

async function main(args) {
  if (args.length !== 2 && !(args.length === 4 && args[2] === '--out')) {
    console.error('用法 node ops/restore.mjs FILE KEY.pem [--out FILE]');
    process.exitCode = 2;
    return;
  }
  const { unseal } = await import('./crypto.mjs');
  const snapshot = await unseal(readFileSync(args[0]), readFileSync(args[1], 'utf8'));
  if (args.length === 4) {
    writeFileSync(args[3], buildRestoreSql(snapshot), { flag: 'wx', mode: 0o600 });
    console.log('已写出含个人信息的未加密 SQL，请妥善保管。');
  } else {
    validateSnapshot(snapshot);
  }
  console.log('校验通过。房间数', snapshot.rooms.length, '预约数', snapshot.bookings.length);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.code === 'EEXIST' ? '输出文件已存在，未覆盖。' : '恢复失败，请检查备份、私钥、数据格式与文件权限。');
    process.exitCode = 1;
  });
}
