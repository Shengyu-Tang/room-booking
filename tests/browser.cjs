// Run from the project root with Playwright on NODE_PATH: node tests/browser.cjs
// The two browsers share only a disposable local server and a random test code.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes, randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const screens = path.join(root, '.local', 'screens');
const database = path.join(root, '.local', 'browser-' + randomUUID() + '.sqlite3');
const code = randomBytes(10).toString('hex');
const admin = randomBytes(24).toString('hex');
const person = '顾老师';
const purpose = '项目讨论';
const contact = '+1 (202) 555-0148 转 123';
const dial = 'tel:+12025550148';
const room = 'a103';
const errors = [];

function startServer() {
  // Let the OS assign an available port so concurrent tests cannot collide.
  const child = spawn(process.env.PYTHON || 'python', [
    '-B', '-X', 'utf8', 'server.py', '--host', '127.0.0.1', '--port', '0', '--db', database
  ], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: {...process.env, ROOM_CODE: code, ROOM_ADMIN: admin}
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('本地测试服务启动超时')), 15000);
    let output = '';
    child.stdout.setEncoding('utf8').on('data', text => {
      output += text;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('exit', status => {
      clearTimeout(timer);
      reject(Error('本地测试服务意外退出 ' + status));
    });
  });
  return {child, ready};
}

async function openPage(browser, url, phone) {
  const ctx = await browser.newContext({
    viewport: phone ? {width: 390, height: 844} : {width: 1440, height: 1000},
    isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1,
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block'
  });
  // Even if the app's environment detection changes, never contact the live site.
  await ctx.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin === new URL(url).origin) return route.continue();
    errors.push('阻止非本地请求 ' + target.origin);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => errors.push(err.message));
  await page.goto(url);
  await capture(page, phone ? 'mobile-login' : 'desktop-login');
  await page.locator('#code').fill(code);
  await page.locator('#enter-btn').click();
  await page.locator('#shell .cards .card').first().waitFor();
  return page;
}

async function capture(page, name) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => {
    const nodes = document.querySelectorAll('html, body, main, dialog[open], #booking');
    return [...nodes].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map(el => [el.id || el.tagName, el.clientWidth, el.scrollWidth]);
  });
  const dialogOpen = await page.locator('dialog[open]').isVisible();
  await page.screenshot({
    path: path.join(screens, name + '.png'), fullPage: !dialogOpen, animations: 'disabled'
  });
  assert.deepEqual(overflow, [], name + ' 存在横向溢出 ' + JSON.stringify(overflow));
}

async function mutation(page, action, button) {
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === new URL('/api', page.url()).href &&
      res.request().method() === 'POST' && res.request().postDataJSON().action === action),
    button.click()
  ]);
  const result = await response.json();
  assert.ok(response.ok() && !result.error, action + ' 失败 ' + (result.error || response.status()));
  return result;
}

async function bookingForm(page) {
  await page.locator('[data-act="new"][data-id="' + room + '"]').click();
  const form = page.locator('dialog[open] #booking');
  await form.waitFor();
  assert.equal(await form.locator('[name="room"]').inputValue(), room);
  await form.getByRole('button', {name: '下午', exact: true}).click();
  return form;
}

async function checkContact(page) {
  const link = page.locator('dialog[open] a.phone-link');
  await link.waitFor();
  assert.equal(await link.innerText(), contact, '预约详情未显示完整联系电话');
  assert.equal(await link.getAttribute('href'), dial, '拨号链接应只含主号');
}

async function checkProfile(form, name, number, reason) {
  assert.equal(await form.locator('[name="name"]').inputValue(), name, reason + '（姓名）');
  assert.equal(await form.locator('[name="phone"]').inputValue(), number, reason + '（联系电话）');
}

async function checkNewProfile(page, name, number, reason) {
  await checkProfile(await bookingForm(page), name, number, reason);
  await page.locator('dialog .modal-head [data-act="close"]').click();
}

async function smoke(browser, url) {
  const desktop = await openPage(browser, url, false);
  const form = await bookingForm(desktop);
  await checkProfile(form, '', '', '首次预约不应预填个人资料');
  const date = await form.locator('[name="date"]').inputValue();
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  const start = Number(await form.locator('[name="start"]').inputValue());
  const end = Number(await form.locator('[name="end"]').inputValue());
  assert.ok(start >= 720 && end > start && end <= 1440, '下午时段无效');
  await form.locator('[name="name"]').fill(person);
  await form.locator('[name="purpose"]').fill(purpose);
  await form.locator('#availability.good').waitFor();
  const tel = form.locator('input[type="tel"][name="phone"]');
  assert.ok(await tel.evaluate(input => input.required), '联系电话应为必填项');
  const submit = form.getByRole('button', {name: '确认预约'});
  const saves = [];
  const trackSave = req => {
    if (req.method() === 'POST' && req.postDataJSON()?.action === 'save') saves.push(req.url());
  };
  desktop.on('request', trackSave);
  await submit.click();
  assert.ok(await tel.evaluate(input => input.validity.valueMissing), '应通过表单校验阻止空电话提交');
  assert.equal(saves.length, 0, '空电话不应发出保存请求');
  for (const bad of ['   ', '1234', '123456789012345678901', '12345.6789']) {
    await tel.fill(bad);
    await submit.click();
    await desktop.locator('dialog[open] #form-error').filter({hasText: /电话|号码/}).waitFor();
    assert.equal(saves.length, 0, '无效联系电话不应发出保存请求');
  }
  desktop.off('request', trackSave);
  await desktop.locator('dialog .modal-head [data-act="close"]').click();
  await checkNewProfile(desktop, '', '', '未保存的姓名和无效号码不应被记住');
  await desktop.reload();
  const retry = await bookingForm(desktop);
  await checkProfile(retry, '', '', '刷新后不应恢复未成功提交的资料');
  await retry.locator('[name="name"]').fill(person);
  await retry.locator('[name="purpose"]').fill(purpose);
  await tel.fill(contact);
  await retry.locator('#availability.good').waitFor();
  await capture(desktop, 'desktop-form');
  const saved = await mutation(desktop, 'save', submit);
  assert.ok(saved.id);
  const event = '.event[data-id="' + saved.id + '"]';
  await desktop.locator(event + '.mine').waitFor();
  await capture(desktop, 'desktop-day');
  await desktop.reload();
  await desktop.locator(event + '.mine').waitFor();
  await checkNewProfile(desktop, person, contact, '刷新后应预填上次成功预约的资料');

  const phone = await openPage(browser, url, true);
  await phone.locator(event + ':not(.mine)').waitFor();
  assert.match(await phone.locator(event).innerText(), new RegExp(person));
  assert.ok(!(await phone.locator('#shell').innerText()).includes(contact), '日程不应显示联系电话');
  await capture(phone, 'mobile-day');
  await phone.locator('[data-act="tab"][data-id="query"]').click();
  await phone.locator('[data-act="range"][data-id="0"]').click();
  await phone.locator('[data-change="queryRoom"]').selectOption('c204');
  await phone.locator('#results .empty').waitFor();
  await phone.locator('[data-change="queryRoom"]').selectOption(room);
  const found = phone.locator('.result[data-id="' + saved.id + '"]');
  await found.waitFor();
  const text = await found.innerText();
  assert.ok(!text.includes(contact), '查询列表不应显示联系电话');
  for (const value of [date, room.toUpperCase(), person, purpose]) {
    assert.ok(text.includes(value), '手机查询结果缺少 ' + value);
  }
  await capture(phone, 'mobile-query');
  await found.click();
  await phone.locator('dialog[open] .detail-room').waitFor();
  await checkContact(phone);
  await capture(phone, 'mobile-details');
  assert.equal(await phone.locator('dialog [data-act="cancel"], dialog [data-act="edit"]').count(), 0);
  await phone.locator('dialog .modal-head [data-act="close"]').click();
  await phone.locator('[data-act="tab"][data-id="day"]').click();
  const duplicate = await bookingForm(phone);
  assert.equal(await duplicate.locator('[name="date"]').inputValue(), date);
  await checkProfile(duplicate, '', '', '查看他人预约后不应将其资料填入自己的预约');
  await duplicate.locator('[name="name"]').fill('周老师');
  await phone.locator('#availability.bad').filter({hasText: person}).waitFor();
  assert.ok(await duplicate.locator('[type="submit"]').isDisabled(), '冲突时仍能提交');
  await capture(phone, 'mobile-conflict');

  await desktop.locator('[data-act="tab"][data-id="mine"]').click();
  await desktop.locator('.result[data-id="' + saved.id + '"]').click();
  await desktop.locator('dialog [data-act="edit"]').click();
  assert.equal(await tel.inputValue(), contact, '编辑预约时应回填原联系电话');
  await desktop.getByRole('button', {name:'全天', exact:true}).click();
  await desktop.locator('#availability.good').waitFor();
  await mutation(desktop, 'save', desktop.getByRole('button', {name:'保存修改'}));
  await desktop.locator(event).filter({hasText:'全天'}).waitFor();
  await desktop.locator(event).click();
  await checkContact(desktop);
  console.log('通过：无效号码拦截、跨浏览器查看联系电话、分机只拨主号、改约保留电话。');
  await desktop.locator('dialog [data-act="cancel"]').click();
  const cancelled = await mutation(desktop, 'cancel', desktop.locator('[data-act="confirmCancel"]'));
  assert.equal(cancelled.ok, true);
  await desktop.locator(event).waitFor({state: 'detached'});
  await phone.reload();
  await phone.locator('#shell .cards .card').first().waitFor();
  assert.equal(await phone.locator(event).count(), 0, '手机刷新后仍显示已取消的预约');
  await capture(phone, 'mobile-cancelled');

  // A distinct device creates a second booking for the desktop administrator to edit.
  const otherPerson = '周老师';
  const otherContact = '+1 (202) 555-0176';
  const otherForm = await bookingForm(phone);
  await checkProfile(otherForm, '', '', '另一浏览器刷新后不应继承预约人的资料');
  await otherForm.locator('[name="name"]').fill(otherPerson);
  await otherForm.locator('[name="phone"]').fill(otherContact);
  await otherForm.locator('#availability.good').waitFor();
  const other = await mutation(phone, 'save', otherForm.getByRole('button', {name: '确认预约'}));
  const otherEvent = '.event[data-id="' + other.id + '"]';
  await phone.locator(otherEvent + '.mine').waitFor();
  await phone.locator('[data-act="more"]').click();
  await phone.locator('[data-act="forgetContact"]').click();
  await phone.reload();
  await phone.locator(otherEvent + '.mine').waitFor();
  await checkNewProfile(phone, '', '', '手动清除自动填写后仍然保留自己的预约权限');
  await desktop.locator('#manage').click();
  await desktop.locator('#adminCode').fill(admin);
  await desktop.locator('#adminLogin button.primary').click();
  await desktop.locator('.actions [data-act="adminOut"]').waitFor();
  await desktop.locator('dialog .modal-head [data-act="close"]').click();
  await desktop.locator(otherEvent + ':not(.mine)').click();
  await desktop.locator('dialog [data-act="edit"]').click();
  await checkProfile(form, otherPerson, otherContact, '管理员代改须显示该预约的联系人');
  await form.locator('[name="purpose"]').fill('代改会议事由');
  await form.locator('#availability.good').waitFor();
  await mutation(desktop, 'save', form.getByRole('button', {name: '保存修改'}));
  await desktop.locator(otherEvent + ':not(.mine)').filter({hasText:'代改会议事由'}).waitFor();
  await checkNewProfile(desktop, person, contact, '管理员代改不应覆盖本人的资料');
  await desktop.locator('#manage').click();
  await desktop.locator('.actions [data-act="editRoom"]').click();
  await desktop.locator('[name="building"]').fill('测试楼');
  await desktop.locator('[name="number"]').fill('T101');
  await mutation(desktop,'room',desktop.locator('#roomForm button.primary'));
  await desktop.locator('.manage-list button').filter({hasText:'T101'}).click();
  await desktop.locator('[name="active"]').uncheck();
  await mutation(desktop,'room',desktop.locator('#roomForm button.primary'));
  await desktop.locator('.manage-list button').filter({hasText:'已停用'}).waitFor();
  await desktop.locator('[data-act="adminOut"]').click();
  await desktop.reload();
  await checkNewProfile(desktop, person, contact, '管理员代改后刷新仍应保留本人资料');
  await desktop.locator('[data-act="more"]').click();
  await desktop.locator('[data-act="logout"]').click();
  await desktop.goto(url+'#join='+code);
  await desktop.locator('#shell .card').first().waitFor();
  assert.equal(new URL(desktop.url()).hash,'');
  assert.equal(await desktop.locator('.cards .card').count(),4);
  await checkNewProfile(desktop, '', '', '退出再登录后应清空姓名和联系电话');
  console.log('通过：电话必填、仅记住成功预约的资料、浏览器隔离、管理员代改不覆盖与退出清除。');
  console.log('通过：我的预约、改约为全天、管理员增改与停用场地、群内链接登录。');
  assert.deepEqual(errors, []);
  console.log('通过：登录、桌面预约、手机按日期和房间查询、冲突提示、原设备取消、跨端刷新及横向溢出检查。');
}

async function main() {
  fs.mkdirSync(screens, {recursive: true});
  const {child, ready} = startServer();
  let browser;
  try {
    const url = await ready;
    const edge = process.env.EDGE_PATH ? {executablePath: process.env.EDGE_PATH} : {channel: 'msedge'};
    browser = await chromium.launch({...edge, headless: true});
    await smoke(browser, url);
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit');
        child.kill();
        await stopped;
      }
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        fs.rmSync(database + suffix, {force: true});
      }
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
