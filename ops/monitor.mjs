import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { cloud } from '../public/config.js';
import { archive } from './archive.mjs';

const site = 'https://shengyu-tang.github.io/room-booking/';
const repo = 'Shengyu-Tang/room-booking';
const statusUrl = 'https://api.github.com/repos/' + repo + '/contents/status.json';
const ensure = ok => { if (!ok) throw new Error('Check failed'); };

async function request(url, options = {}) {
  const res = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
  ensure(res.ok);
  return res;
}

export async function retry(fn, delay = sleep) {
  for (let n = 0; n < 3; n++) {
    try { return await fn(); } catch {
      if (n === 2) throw new Error('Check failed after retries');
      await delay(3000 * (n+1));
    }
  }
}

async function rpc(name, payload) {
  ensure(cloud.url === 'https://kxpyytiefrtzaosfpdst.supabase.co');
  return (await request(cloud.url + '/rest/v1/rpc/' + name, {
    method: 'POST', headers: { apikey: cloud.key, 'Content-Type':'application/json' },
    body: JSON.stringify({ payload }),
  })).json();
}
function read(mode) {
  ensure(/^[0-9a-f]{64}$/.test(process.env.ROOM_ARCHIVE_READ));
  return rpc('room_archive', {mode,token:process.env.ROOM_ARCHIVE_READ});
}
export async function checkWebsite() {
  const [html, script, config] = await Promise.all(['','app.js','config.js'].map(async path =>
    (await request(site + path)).text()));
  ensure(html.includes('<title>西海岸场地预约</title>') && html.includes('./app.js') &&
    script.includes('./data.js') && config.includes(cloud.url) && config.includes(cloud.key));
}
export async function checkDatabase() {
  // Check the actual public entry point's access control as well as an authorized database read.
  const [guest, health] = await Promise.all([rpc('room_api',{action:'list'}),read('health')]);
  ensure(guest.kind === 'access' && !guest.bookings && health.ok === true);
}

async function publish(report) {
  const headers = {Authorization:'Bearer ' + process.env.GITHUB_TOKEN, 'Content-Type':'application/json'};
  const response = await fetch(statusUrl + '?ref=status',{headers, redirect:'error',signal:AbortSignal.timeout(12000)});
  ensure(response.ok || response.status === 404);
  const previous = response.ok ? await response.json() : {};
  const sha = previous.sha;
  if (!report.backup && previous.content) {
    try {
      const last = JSON.parse(Buffer.from(previous.content,'base64').toString()).lastBackupAt;
      if (typeof last === 'string') report.lastBackupAt = new Date(last).toISOString();
    } catch { /* Still publish the current failure if the previous report was malformed. */ }
  }
  await request(statusUrl,{
    headers, method:'PUT', body:JSON.stringify({
      message:'Service checks ' + report.checkedAt, branch:'status', sha,
      content:Buffer.from(JSON.stringify(report,null,2) + '\n').toString('base64'),
    }),
  });
}

export async function monitor(website, database, backup, runId) {
  const [web, db, copy] = await Promise.allSettled([website(),database(),backup()]);
  return {
    checkedAt:new Date().toISOString(),
    website:web.status === 'fulfilled',
    database:db.status === 'fulfilled',
    backup:copy.status === 'fulfilled',
    lastBackupAt:copy.status === 'fulfilled' ? new Date(copy.value).toISOString() : null,
    runId,
  };
}

async function main() {
  ensure(process.env.GITHUB_REPOSITORY === repo && process.env.GITHUB_REF === 'refs/heads/main');
  const report = await monitor(
    () => retry(checkWebsite), () => retry(checkDatabase),
    () => retry(() => archive(() => read('snapshot'),process.env.EXTRA_COPY === 'true')),
    process.env.GITHUB_RUN_ID,
  );
  // Never write API bodies, caught errors, booking data or archive details to public logs.
  for (const key of ['website','database','backup']) {
    console.log(key + (report[key] ? ' OK' : ' failed'));
    if (!report[key]) process.exitCode = 1;
  }
  await retry(() => publish(report));
  console.log('Published health report');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch(() => {
  console.error('::error::Could not complete the health report');
  process.exitCode = 1;
});
