import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { generateKeys, seal } from './crypto.mjs';
import { buildRestoreSql, validateSnapshot } from './restore.mjs';

const snapshot = {
  version: 1,
  createdAt: '2028-04-12T02:00:00.001Z',
  settings: { group_hash: 'aa'.repeat(32), admin_hash: 'bb'.repeat(32) },
  rooms: [
    { id: 'one', building: '模拟楼', number: 'T01', active: false },
    { id: 'two', building: '模拟楼', number: 'T02', active: true },
  ],
  bookings: [{
    id: 'sample', room: 'one', day: '2028-02-29', starts: 60, ends: 120,
    name: "测试员'🌊", purpose: "'; $$ $restore$ \\ SELECT 1; --", phone: '',
    created: '2028-01-01T07:01:02.123456+08:00', device_hash: 'cd'.repeat(32),
  }],
};
const booking = snapshot.bookings[0];
const pair = extra => ({ ...snapshot, bookings: [booking, { ...booking, id: 'second', ...extra }] });
const invalid = { message: '备份数据未通过完整性校验。' };

test('accepts historical bookings, adjacent times, other rooms, other dates and full days', () => {
  for (const row of [snapshot, { ...snapshot, bookings: [] },
    pair({ starts: 0, ends: 60 }), pair({ starts: 120, ends: 1440, phone: '+86 (0)12345 转1' }),
    pair({ room: 'two' }), pair({ day: '2028-03-01', starts: 0, ends: 1440 })]) {
    validateSnapshot(row);
  }
});

test('rejects malformed snapshots without including record contents in errors', () => {
  const room = snapshot.rooms[0];
  for (const bad of [null, [], {}, { ...snapshot, version: '1' }, { ...snapshot, createdAt: 'bad' },
    { ...snapshot, settings: null }, { ...snapshot, settings: { ...snapshot.settings, group_hash: '0' } },
    { ...snapshot, rooms: null }, { ...snapshot, bookings: {} }, { ...snapshot, rooms: [{ ...room, active: 1 }] },
    { ...snapshot, rooms: [{ ...room, building: '' }] }, { ...snapshot, rooms: [{ ...room, number: 'a'.repeat(25) }] },
    { ...snapshot, rooms: [room, { ...room, number: 'xyz' }] }, { ...snapshot, rooms: [room, { ...room, id: 'diff' }] },
    pair({ id: booking.id, room: 'two' }), pair({ starts: 119, ends: 222 }), pair({ starts: 0, ends: 1440 })]) {
    assert.throws(() => validateSnapshot(bad), invalid);
    assert.throws(() => buildRestoreSql(bad), invalid);
  }
  for (const row of [
    { room: 'unknown' }, { id: '' }, { day: '2027-02-29' }, { day: '2028-04-31' },
    { created: '2028-12-31T24:01:00Z' }, { device_hash: 'x'.repeat(64) }, { name: '🌊'.repeat(25) },
    { phone: null }, { phone: 'invalid' }, { phone: '-'.repeat(33) }, { purpose: 'a'.repeat(61) },
    { name: 'a\0b' }, { purpose: '\ud888' }, { starts: 1.1 }, { starts: -1 }, { ends: 1441 },
    { starts: 120 }, { ends: '120' },
  ]) {
    assert.throws(() => validateSnapshot({ ...snapshot, bookings: [{ ...booking, ...row }] }), invalid);
  }
});

test('generated SQL uses a guarded transaction and omits seed rooms and key rotation', () => {
  const sql = buildRestoreSql(snapshot);
  assert.match(sql, /begin;\s+do \$guard\$/);
  assert.match(sql, /create schema room_private;/);
  assert.match(sql, /commit;\s*$/);
  assert.doesNotMatch(sql, /rotate_keys\('initial'\)|'a103'|truncate|drop schema/i);
  assert.ok(!sql.includes(booking.name) && !sql.includes(booking.purpose));
  const encoded = sql.match(/convert_from\(decode\('([a-zA-Z0-9+/=]+)','base64'/)[1];
  assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64').toString()), snapshot);
});

test('CLI validates by default, keeps output private and refuses to overwrite', t => {
  const folder = mkdtempSync(join(tmpdir(), 'room-restore-test-'));
  t.after(() => {
    for (const name of readdirSync(folder)) unlinkSync(join(folder, name));
    rmdirSync(folder);
  });
  const { privateKey, publicKey } = generateKeys();
  writeFileSync(join(folder, 'sample.pem'), privateKey, { mode: 0o600 });
  writeFileSync(join(folder, 'sample.enc'), seal(snapshot, publicKey));
  const run = (...args) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./restore.mjs', import.meta.url)), 'sample.enc', 'sample.pem', ...args,
  ], { cwd: folder, encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0);
  assert.match(result.stdout, /房间数 2 预约数 1/);
  assert.ok(!result.stdout.includes(booking.name));
  assert.equal(readdirSync(folder).length, 2);
  assert.equal(run('--out', 'out.sql').status, 0);
  const output = join(folder, 'out.sql');
  assert.equal(readFileSync(output, 'utf8'), buildRestoreSql(snapshot));
  if (process.platform !== 'win32') assert.equal(statSync(output).mode & 0o777, 0o600);
  writeFileSync(output, 'existing');
  assert.notEqual(run('--out', 'out.sql').status, 0);
  assert.equal(readFileSync(output, 'utf8'), 'existing');
  writeFileSync(join(folder, 'sample.enc'), 'invalid');
  assert.notEqual(run().status, 0);
});

// Optional offline integration. No live database credentials or network calls.
const require = createRequire(import.meta.url);
let engine;
try {
  engine = require.resolve('@electric-sql/pglite');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
test('in-memory PostgreSQL restores exact synthetic data once and protects existing projects',
  { skip: !engine && 'PGlite not installed' }, async () => {
    const { PGlite } = require(engine);
    const { btree_gist } = require('@electric-sql/pglite/contrib/btree_gist');
    const db = new PGlite({ extensions: { btree_gist } });
    const sql = buildRestoreSql(pair({ room: 'two', phone: '12345#12' }));
    try {
      await db.exec('create role anon; create role authenticated;');
      await db.exec('begin; create table public.existing (id int)');
      await assert.rejects(db.exec(sql), /目标项目非空/);
      await db.exec('rollback;');
      await db.exec(sql);
      await assert.rejects(db.exec(sql), /目标项目非空/);
      await db.exec('rollback;');
      const rooms = await db.query('select * from room_private.rooms order by id');
      assert.deepEqual(rooms.rows, snapshot.rooms);
      const rows = await db.query("select name, purpose, phone, encode(device_hash,'hex') as hash from room_private.bookings order by id");
      assert.equal(rows.rows.length, 2);
      assert.deepEqual(rows.rows[0], { name: booking.name, purpose: booking.purpose, phone: '', hash: booking.device_hash });
      assert.equal(rows.rows[1].phone, '12345#12');
      const settings = await db.query("select encode(group_hash,'hex') as group_hash, encode(admin_hash,'hex') as admin_hash from room_private.settings");
      assert.deepEqual(settings.rows, [snapshot.settings]);
      await db.exec('set role anon;');
      await assert.rejects(db.query('select * from room_private.bookings'), { code: '42501' });
      const rpc = await db.query("select public.room_api('{}'::jsonb)->>'kind' as kind");
      assert.equal(rpc.rows[0].kind, 'access');
    } finally {
      await db.close();
    }
  });
