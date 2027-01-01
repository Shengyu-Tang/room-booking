import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { fingerprint, generateKeys, seal, unseal } from './crypto.mjs';

// Throwaway, memory-only test keys. No environment variables or files needed.
const { publicKey, privateKey } = generateKeys();
const snapshot = {
  rooms: [{ id: 't101', building: '测试楼', number: 'T101', active: true }],
  bookings: [{ name: '测试预约人', purpose: '试验记录 “中文”\n🌊', start: 0, end: 1440 }],
  extra: [null, false, 0, ''],
};
const bytes = seal(snapshot, publicKey);
const asObject = () => JSON.parse(bytes.toString('utf8'));
const encode = obj => Buffer.from(JSON.stringify(obj));
const rejected = /备份校验失败或私钥不匹配/;

test('RSA 3072, SPKI/PKCS8 PEM and stable SHA-256 public key identifier', () => {
  assert.match(publicKey, /^-----BEGIN PUBLIC KEY-----/);
  assert.match(privateKey, /^-----BEGIN PRIVATE KEY-----/);
  const key = createPrivateKey(privateKey);
  assert.equal(key.asymmetricKeyType, 'rsa');
  assert.equal(key.asymmetricKeyDetails.modulusLength, 3072);
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' });
  const digest = createHash('sha256').update(der).digest('hex');
  assert.equal(fingerprint(publicKey), digest);
  assert.equal(fingerprint(publicKey.replaceAll('\n', '\r\n')), digest);
  assert.equal(asObject().kid, digest);
  assert.throws(() => seal(snapshot, privateKey));
});

test('Chinese and nested JSON round trip with a versioned envelope', () => {
  assert.ok(Buffer.isBuffer(bytes));
  const packet = asObject();
  assert.equal(packet.version, 1);
  assert.equal(Buffer.from(packet.wrappedKey, 'base64').length, 384);
  assert.equal(Buffer.from(packet.iv, 'base64').length, 12);
  assert.equal(Buffer.from(packet.tag, 'base64').length, 16);
  assert.ok(!bytes.includes('测试预约人') && !bytes.includes('测试楼'));
  assert.ok(!bytes.includes('PRIVATE KEY'));
  assert.deepEqual(unseal(bytes, privateKey), snapshot);
  for (const input of [null, false, [], {}, '中文']) {
    assert.deepEqual(unseal(seal(input, publicKey), privateKey), input);
  }
});

test('compression precedes encryption and repeats receive fresh keys and IVs', () => {
  const input = { sample: '可压缩测试'.repeat(4096) };
  const first = seal(input, publicKey);
  const second = seal(input, publicKey);
  assert.ok(first.length < encode(input).length / 4);
  assert.deepEqual(unseal(first, privateKey), input);
  const a = JSON.parse(first), b = JSON.parse(second);
  for (const field of ['iv', 'wrappedKey', 'ciphertext', 'tag']) {
    assert.notEqual(a[field], b[field]);
  }
});

test('corrupted binary fields are rejected', () => {
  for (const field of ['wrappedKey', 'iv', 'tag', 'ciphertext']) {
    const packet = asObject();
    const data = Buffer.from(packet[field], 'base64');
    data[0] ^= 1;
    packet[field] = data.toString('base64');
    assert.throws(() => unseal(encode(packet), privateKey), rejected, field);
  }
});

test('changed metadata, incomplete, ambiguous or malformed envelopes are rejected', () => {
  for (const changes of [
    { version: 2 }, { alg: 'other' }, { enc: 'other' }, { zip: 'other' },
    { kid: '0'.repeat(64) }, { iv: undefined }, { tag: 'x' },
    { ciphertext: asObject().ciphertext + '!' }, { extra: 1 },
  ]) {
    assert.throws(() => unseal(encode({ ...asObject(), ...changes }), privateKey), rejected);
  }
  for (const broken of [Buffer.alloc(0), bytes.subarray(0, -1), Buffer.from('{"version":1,"version":1}')]) {
    assert.throws(() => unseal(broken, privateKey), rejected);
  }
});

test('a different private key cannot restore a snapshot', () => {
  const other = generateKeys();
  assert.throws(() => unseal(bytes, other.privateKey), rejected);
  assert.throws(() => unseal(bytes, publicKey), rejected);
});

test('lossy JSON and serialization errors are rejected without exposing data', () => {
  const circular = {};
  circular.self = circular;
  const throws = { toJSON() { throw new Error('测试私密内容'); } };
  for (const input of [circular, { missing: undefined }, { value: NaN }, 1n, throws]) {
    assert.throws(() => seal(input, publicKey),
      err => /快照加密/.test(err.message) && !err.message.includes('测试私密内容'));
  }
  assert.throws(() => unseal(Buffer.from('测试私密内容'), privateKey), rejected);
});
