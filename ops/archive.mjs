import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint, seal } from './crypto.mjs';
import { validateSnapshot } from './restore.mjs';

const remote = 'git@github.com:Shengyu-Tang/room-booking-ops.git';
const host = 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl';
const publicKey = readFileSync(new URL('./recipient.pem', import.meta.url), 'utf8');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const localDay = date => new Date(+date + 8 * 3600000).toISOString().slice(0,10);
const check = ok => { if (!ok) throw new Error('Archive check failed'); };

// Use a bare index. Nothing from the remote is ever checked out or executed.
// Fetch trees first, then only the latest ciphertext, even after many years.
function connect(dir, url) {
  const env = {
    PATH: process.env.PATH, HOME: dir, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Room booking archives', GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
    GIT_SSH_COMMAND: 'ssh -F /dev/null -i "' + join(dir,'key') + '" -o BatchMode=yes' +
      ' -o ConnectTimeout=10 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes' +
      ' -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile="' + join(dir,'known_hosts') + '"',
  };
  env.GIT_COMMITTER_NAME = env.GIT_AUTHOR_NAME;
  env.GIT_COMMITTER_EMAIL = env.GIT_AUTHOR_EMAIL;
  const git = (args, input) => execFileSync('git', args, {
    cwd: dir, env, input, timeout: 30000, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe','pipe','pipe'],
  });
  const id = (...args) => git(args).toString().trim();
  git(['init','--bare','-q']);
  git(['remote','add','origin',url]);
  git(['fetch','--no-tags','--depth=1','--filter=blob:none','origin','refs/heads/main']);
  const head = id('rev-parse','FETCH_HEAD');
  return {
    get: path => git(['show',head + ':' + path]),
    latest: () => id('ls-tree','--name-only',head,'latest.json') === 'latest.json'
      ? JSON.parse(git(['show',head + ':latest.json']).toString()) : null,
    put(path, bytes, meta) {
      check(!id('ls-tree','--name-only',head,path));
      git(['read-tree',head]);
      for (const [name, content] of [[path,bytes],['latest.json',Buffer.from(JSON.stringify(meta))]]) {
        const blob = git(['hash-object','-w','--stdin'],content).toString().trim();
        git(['update-index','--add','--cacheinfo','100644',blob,name]);
      }
      const commit = id('commit-tree',id('write-tree'),'-p',head,'-m','Encrypted archive ' + meta.at);
      git(['push','origin',commit + ':refs/heads/main']);
      check(id('ls-remote','origin','refs/heads/main').split(/\s/)[0] === commit);
    },
  };
}

export async function saveDaily(store, readSnapshot, now = new Date(), force = false) {
  const latest = store.latest();
  if (latest) {
    check(/^snapshots\/\d{4}-\d{2}-\d{2}\/\d{13}\.room$/.test(latest.path));
    const previous = new Date(latest.at);
    check(Number.isFinite(+previous) && +previous <= +now + 120000);
    const data = store.get(latest.path);
    check(sha(data) === latest.sha256 && JSON.parse(data.toString()).kid === fingerprint(publicKey));
    if (!force && localDay(previous) === localDay(now)) return latest.at;
  }
  const snapshot = await readSnapshot();
  validateSnapshot(snapshot);
  const created = new Date(snapshot.createdAt);
  check(Math.abs(+created - +now) < 5 * 60000);
  const bytes = seal(snapshot, publicKey);
  const path = `snapshots/${localDay(created)}/${+created}.room`;
  const meta = { path, at: created.toISOString(), sha256: sha(bytes) };
  store.put(path, bytes, meta);
  return meta.at;
}

export async function archive(readSnapshot, force = false) {
  check(process.env.ROOM_ARCHIVE_SSH?.includes('BEGIN OPENSSH PRIVATE KEY'));
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP,'room-archive-'));
  const key = join(dir,'key');
  try {
    writeFileSync(key, process.env.ROOM_ARCHIVE_SSH.trim() + '\n', {flag:'wx', mode:0o600});
    writeFileSync(join(dir,'known_hosts'), host + '\n', {flag:'wx', mode:0o600});
    return await saveDaily(connect(dir,remote),readSnapshot,new Date(),force);
  } finally {
    unlinkSync(key);
  }
}
