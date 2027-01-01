// Version 1. Keep the private key off the backup runner. Each backup has an
// independent AES key, wrapped with the recipient's RSA public key.
import {
  constants, createCipheriv, createDecipheriv, createHash, createPrivateKey,
  createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes,
} from 'node:crypto';
import { constants as bufferLimits } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';

const format = { version: 1, alg: 'RSA-OAEP-256', enc: 'A256GCM', zip: 'gzip' };
const oaep = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
const json = value => Buffer.from(JSON.stringify(value), 'utf8');
const b64 = bytes => bytes.toString('base64');

export function generateKeys() {
  return generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function checkKey(key) {
  if (key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength !== 3072) {
    throw new Error('需要 RSA 3072 位密钥。');
  }
  return key;
}

function keyId(key) {
  const der = key.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

function recipient(pem) {
  if (typeof pem !== 'string' || !pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Error('请使用 SPKI PEM 公钥。');
  }
  return checkKey(createPublicKey(pem));
}

export function fingerprint(publicKey) {
  return keyId(recipient(publicKey));
}

function decode(text, size) {
  if (typeof text !== 'string' || !text.length) throw new Error();
  const bytes = Buffer.from(text, 'base64');
  if ((size && bytes.length !== size) || b64(bytes) !== text) throw new Error();
  return bytes;
}

function parse(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new Error();
  const { kid, wrappedKey, iv, ciphertext, tag } = JSON.parse(bytes.toString('utf8'));
  const header = { ...format, kid, wrappedKey, iv };
  // Require the exact compact UTF-8 representation emitted by seal. Reject
  // duplicate/unknown fields, changed algorithm labels and unsupported versions.
  if (typeof kid !== 'string' || !/^[0-9a-f]{64}$/.test(kid) ||
      !json({ ...header, ciphertext, tag }).equals(bytes)) throw new Error();
  return {
    kid, aad: json(header), wrappedKey: decode(wrappedKey, 384),
    iv: decode(iv, 12), ciphertext: decode(ciphertext), tag: decode(tag, 16),
  };
}

function decrypt(packet, key) {
  if (key.length !== 32) throw new Error();
  const cipher = createDecipheriv('aes-256-gcm', key, packet.iv, { authTagLength: 16 });
  cipher.setAAD(packet.aad);
  cipher.setAuthTag(packet.tag);
  const compressed = cipher.update(packet.ciphertext);
  try {
    // Do not decompress or parse until authentication has succeeded.
    cipher.final();
    const bytes = gunzipSync(compressed, { maxOutputLength: bufferLimits.MAX_STRING_LENGTH });
    try {
      return JSON.parse(bytes.toString('utf8'));
    } finally {
      bytes.fill(0);
    }
  } finally {
    compressed.fill(0);
  }
}

export function seal(snapshot, publicKey) {
  const recipientKey = recipient(publicKey);
  const key = randomBytes(32);
  const iv = randomBytes(12);
  let source, compressed;
  try {
    const wrappedKey = publicEncrypt({ ...oaep, key: recipientKey }, key);
    const header = { ...format, kid: keyId(recipientKey), wrappedKey: b64(wrappedKey), iv: b64(iv) };
    source = json(snapshot);
    compressed = gzipSync(source);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(json(header));
    const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const bytes = json({ ...header, ciphertext: b64(ciphertext), tag: b64(cipher.getAuthTag()) });
    // Test the exact bytes to be stored, including compression and JSON fidelity.
    if (!isDeepStrictEqual(decrypt(parse(bytes), key), snapshot)) throw new Error();
    return bytes;
  } catch {
    throw new Error('快照加密或回读校验失败，请检查数据是否为无损 JSON。');
  } finally {
    key.fill(0);
    source?.fill(0);
    compressed?.fill(0);
  }
}

export function unseal(buffer, privateKey) {
  let key;
  try {
    const packet = parse(buffer);
    const secret = checkKey(createPrivateKey(privateKey));
    if (packet.kid !== keyId(createPublicKey(secret))) throw new Error();
    key = privateDecrypt({ ...oaep, key: secret }, packet.wrappedKey);
    return decrypt(packet, key);
  } catch {
    // Keep provider diagnostics, parsing context and potentially sensitive
    // input out of CI logs and errors returned to callers.
    throw new Error('备份校验失败或私钥不匹配。');
  } finally {
    key?.fill(0);
  }
}
