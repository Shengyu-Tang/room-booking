import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localDay, saveDaily } from './archive.mjs';
import { monitor, retry } from './monitor.mjs';

function storage() {
  return {
    meta:null, bytes:null, count:0,
    latest() { return this.meta; },
    get(path) { assert.equal(path,this.meta.path); return this.bytes; },
    put(path, data, meta) {
      assert.equal(path,meta.path);
      this.meta = meta;
      this.bytes = data;
      this.count++;
    }
  };
}

function sample(date) {
  return async () => ({
    version:1, createdAt:date.toISOString(),
    rooms:[{id:'synthetic',building:'房间测试',number:'C302',active:true}],
    bookings:[],settings:{group_hash:'1'.repeat(64),admin_hash:'2'.repeat(64)}
  });
}

test('Beijing calendar boundary, daily idempotence and manual extra archive',async () => {
  const db = storage();
  const before = new Date('2026-12-31T15:59:00Z');
  const after = new Date('2026-12-31T16:00:00Z');
  assert.equal(localDay(after),'2027-01-01');
  assert.equal(await saveDaily(db,sample(before),before),before.toISOString());
  assert.equal(db.bytes.includes('synthetic'),false);
  await saveDaily(db,() => assert.fail(),before);
  assert.equal(db.count,1);
  await saveDaily(db,sample(after),after);
  assert.equal(db.count,2);
  assert.match(db.meta.path,/^snapshots\/2027-01-01\//);
  const next = new Date(+after + 1000);
  await saveDaily(db,sample(next),next,true);
  assert.equal(db.count,3);
  db.bytes[20] ^= 1;
  await assert.rejects(saveDaily(db,sample(next),next));
  assert.equal(db.count,3);
});

test('invalid response is never archived, next check can catch up',async () => {
  const db = storage();
  await assert.rejects(saveDaily(db,async () => ({ok:false})));
  assert.equal(db.count,0);
  await saveDaily(db,sample(new Date()));
  assert.equal(db.count,1);
});

test('only explicitly allowed data is sent to status page, failures are independent',async () => {
  const fail = async () => { throw new Error('synthetic private failure'); };
  const success = async () => '2027-01-01T12:00:00.000Z';
  const report = await monitor(fail,success,success,'123');
  assert.equal(report.website,false);
  assert.equal(report.database,true);
  assert.equal(report.backup,true);
  assert.equal(report.lastBackupAt,await success());
  assert.ok(!JSON.stringify(report).includes('synthetic'));
  const noDb = await monitor(success,fail,fail,'124');
  assert.ok(noDb.website && !noDb.database && !noDb.backup && noDb.lastBackupAt===null);
});

test('transient probe failure recovers, persistent failure stops after three attempts',async () => {
  let i = 0;
  const fn = async () => { i++; if (i < 3) throw Error(); return 1; };
  assert.equal(await retry(fn,async()=>{}),1);
  assert.equal(i,3);
  i = 0;
  await assert.rejects(retry(async () => { i++; throw Error(); },async()=>{}));
  assert.equal(i,3);
});
