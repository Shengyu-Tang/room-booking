const primary = 'https://raw.githubusercontent.com/Shengyu-Tang/room-booking/status/status.json';
const fallback = 'https://api.github.com/repos/Shengyu-Tang/room-booking/contents/status.json?ref=status';
const hour = 3600000;
const $ = selector => document.querySelector(selector);
const refresh = $('#refresh');
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hourCycle: 'h23', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit'
});
const symbols = {
  good: 'm5 12 5 5L19 7',
  bad: 'M6 6l12 12M6 18 18 6',
  warn: 'M12 5v8m0 5v.1',
  unknown: 'M12 6v6l4 2'
};
let report = null;
let failed = false;

function validTime(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function valid(data) {
  return data && validTime(data.checkedAt) && (data.lastBackupAt === null || validTime(data.lastBackupAt))
    && ['website', 'database', 'backup'].every(key => typeof data[key] === 'boolean')
    && typeof data.runId === 'string' && /^\d+$/.test(data.runId);
}

function stamp(selector, label, iso) {
  const time = document.createElement('time');
  time.dateTime = iso;
  time.textContent = clock.format(new Date(iso));
  $(selector).replaceChildren(label + ' ', time);
}

function badge(id, state, text) {
  const element = $('#' + id);
  element.dataset.state = state;
  element.textContent = text;
}

function summary(state, text) {
  $('.overview').dataset.state = state;
  $('#symbol').setAttribute('d', symbols[state]);
  $('#summary').textContent = text;
}

function render() {
  const error = $('#error');
  error.hidden = !failed;
  error.textContent = failed ? (report ? '刷新失败，以下保留上次读取的记录。' : '请检查网络后重试，或打开下方的 GitHub 巡检记录。') : '';
  if (!report) {
    summary('unknown', '暂时无法读取巡检结果');
    $('#checked').textContent = '当前服务状态未知';
    $('#last-backup').textContent = '暂无可用的备份时间';
    for (const id of ['website', 'database', 'backup']) badge(id, 'unknown', '未知');
    return;
  }

  const now = Date.now();
  const { checkedAt, lastBackupAt, website, database, backup } = report;
  const stale = now - Date.parse(checkedAt) > 14 * hour;
  const overdue = !lastBackupAt || now - Date.parse(lastBackupAt) > 32 * hour;
  const historical = stale || failed;
  stamp('#checked', '最近巡检（北京时间）', checkedAt);
  for (const id of ['website', 'database']) {
    if (!report[id]) badge(id, 'bad', historical ? '上次异常' : '异常');
    else badge(id, historical ? 'unknown' : 'good', historical ? '上次正常' : '正常');
  }
  if (lastBackupAt) stamp('#last-backup', '最近成功备份', lastBackupAt);
  else $('#last-backup').textContent = '尚无成功备份记录';
  if (!backup) badge('backup', 'bad', '备份异常');
  else if (overdue) badge('backup', 'warn', lastBackupAt ? '备份超时' : '暂无记录');
  else badge('backup', historical ? 'unknown' : 'good', historical ? '上次正常' : '正常');

  if (stale) summary('warn', '巡检记录已过期');
  else if (!website || !database || !backup) summary('bad', '最近一次巡检发现异常');
  else if (overdue) summary('warn', '请检查备份记录');
  else if (failed) summary('warn', '暂时无法更新巡检结果');
  else summary('good', '最近一次巡检正常');
}

async function fetchReport(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      headers: url === fallback ? { Accept: 'application/vnd.github.raw+json' } : {},
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal
    });
    if (!response.ok) return null;
    const data = await response.json();
    return valid(data) ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function load() {
  refresh.disabled = true;
  $('#refresh span').textContent = '读取中';
  $('.panel').setAttribute('aria-busy', 'true');
  const first = await fetchReport(primary);
  const next = first || await fetchReport(fallback);
  failed = !next;
  if (next) report = next;
  $('#fallback').hidden = failed || !!first;
  render();
  $('.panel').setAttribute('aria-busy', 'false');
  refresh.disabled = false;
  $('#refresh span').textContent = '刷新';
}

refresh.addEventListener('click', load);
// Reassess age locally, even when the page remains open overnight.
setInterval(() => { if (report) render(); }, 60000);
load();
