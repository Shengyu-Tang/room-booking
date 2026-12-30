// With Playwright on NODE_PATH: node tests/week-swipe.cjs
// Uses Edge's native touch input against an isolated, temporary local schedule.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes, randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

const root = path.resolve(__dirname, '..');
const db = path.join(root, '.local', 'week-' + randomUUID() + '.sqlite3');
const code = randomBytes(10).toString('hex');
const dateSelector = '.agenda input[data-change="date"]';
const filterSelector = '.agenda select[data-change="filter"]';

function localServer() {
  const child = spawn(process.env.PYTHON || 'python', [
    '-B', '-X', 'utf8', 'server.py', '--host', '127.0.0.1', '--port', '0', '--db', db
  ], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: {...process.env, ROOM_CODE: code, ROOM_ADMIN: randomBytes(24).toString('hex')}
  });
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('本地服务启动超时')), 15000);
    let output = '';
    child.stdout.setEncoding('utf8').on('data', text => {
      output += text;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (match) { clearTimeout(timeout); resolve(match[0]); }
    });
    child.once('error', err => { clearTimeout(timeout); reject(err); });
    child.once('exit', status => {
      clearTimeout(timeout);
      reject(Error('本地服务提前退出 ' + status));
    });
  });
  return {child, ready};
}

async function testWidth(browser, url, width, height) {
  const ctx = await browser.newContext({
    viewport: {width, height}, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    locale: 'zh-CN', timezoneId: 'Asia/Shanghai', serviceWorkers: 'block'
  });
  const errors = [];
  await ctx.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    errors.push('阻止非本地请求');
    return route.abort();
  });
  const page = await ctx.newPage();
  const touch = await ctx.newCDPSession(page);
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(5000);
  const week = page.locator('.agenda .week');
  const date = page.locator(dateSelector);
  const filter = page.locator(filterSelector);
  const dayButton = d => week.getByRole('button', {name: d, exact: true});

  // Check the user-facing date, the physically visible selected button and the
  // filtered room. A stale adjacent week rendered off-screen cannot pass.
  async function checkDay(expected, label) {
    const what = width + 'px ' + label;
    assert.equal(await date.inputValue(), expected, what + '：日期错误');
    assert.equal(await filter.inputValue(), 'a104', what + '：筛选条件丢失');
    assert.deepEqual(await page.locator('.cards .room-title button').allTextContents(), ['A104'], what);
    const selected = await dayButton(expected).evaluate(button => {
      const box = button.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return {
        pressed: button.getAttribute('aria-pressed'),
        visible: button.contains(document.elementFromPoint(x, y)),
        x
      };
    });
    assert.equal(selected.pressed, 'true', what + '：日期没有被选中');
    assert.ok(selected.visible, what + '：选中日期不在可点击区域内');
    return selected.x;
  }

  async function jump(target) {
    await date.fill(target);
    await page.waitForFunction(d => document.querySelector(
      '.week button[aria-pressed="true"][aria-label="' + d + '"]'
    ), target);
    return checkDay(target, '跳转');
  }

  async function drag(dx, dy = 0) {
    await week.scrollIntoViewIfNeeded();
    const box = await week.boundingBox();
    const highlighted = week.locator('button[aria-pressed="true"]');
    const startX = (await highlighted.boundingBox()).x;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const send = (type, progress) => touch.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{
        id: 1, x: x + dx * progress, y: y + dy * progress, radiusX: 4, radiusY: 4, force: 0.8
      }]
    });
    await send('touchStart', 0);
    for (let i = 1; i <= 7; i++) {
      await page.waitForTimeout(18);
      await send('touchMove', i / 7);
      if (i === 5 && Math.abs(dx) > 80) {
        const moved = (await highlighted.boundingBox()).x - startX;
        assert.ok(moved / dx > 0.35 && moved / dx < 0.9, '松手前日期条应跟随手指');
      }
    }
    await send('touchEnd', 1);
    // Allow a snap-back/slide animation and any delayed synthetic click to settle.
    await page.waitForTimeout(550);
  }

  async function swipeTo(direction, expected, originalX, label) {
    const original = await date.inputValue();
    const distance = (Date.parse(expected) - Date.parse(original)) / 86400000;
    assert.equal(distance, direction === 'left' ? 7 : -7);
    await drag((direction === 'left' ? -1 : 1) * Math.round(width * 0.34), 3);
    const x = await checkDay(expected, label);
    assert.ok(Math.abs(x - originalX) < 2, label + '：选中日期偏离原星期列');
  }

  try {
    await page.goto(url);
    await page.locator('#code').fill(code);
    await page.locator('#enter-btn').tap();
    await week.waitFor();
    await filter.selectOption('a104');
    const wed = await jump('2031-12-31');
    await swipeTo('left', '2032-01-07', wed, '左滑跨年');
    await swipeTo('right', '2031-12-31', wed, '右滑返回原周');

    // Start on Thursday while Wednesday is selected. A click leaking through
    // after a short drag would change the date even without changing the week.
    await drag(-18);
    const after = await checkDay('2031-12-31', '短拖回弹');
    assert.ok(Math.abs(after - wed) < 2, '短拖后日期未回到原位');
    await dayButton('2032-01-02').tap();
    await page.waitForTimeout(300);
    await checkDay('2032-01-02', '轻触跨年选日');
    await week.getByRole('button', {name: '下一周'}).tap();
    await page.waitForTimeout(450);
    await checkDay('2032-01-09', '下一周箭头');
    await week.getByRole('button', {name: '上一周'}).tap();
    await page.waitForTimeout(450);
    await checkDay('2032-01-02', '上一周箭头');

    const leap = await jump('2032-02-25');
    await swipeTo('left', '2032-03-03', leap, '跨过闰年二月');
    await drag(8, -92);
    await checkDay('2032-03-03', '纵向上滑');
    await drag(-8, 92);
    await checkDay('2032-03-03', '纵向下滑');
    assert.deepEqual(errors, []);
    console.log(width + 'px 通过：左右滑周、跨月跨年、短拖回弹、点按、箭头、纵向滚动和保留房间筛选。');
  } finally {
    await ctx.close();
  }
}

async function run() {
  const {child, ready} = localServer();
  let browser;
  try {
    const url = await ready;
    const edge = process.env.EDGE_PATH ? {executablePath: process.env.EDGE_PATH} : {channel: 'msedge'};
    browser = await chromium.launch({...edge, headless: true});
    await testWidth(browser, url, 390, 844);
    await testWidth(browser, url, 320, 640);
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const stopped = once(child, 'exit');
        child.kill();
        await stopped;
      }
      for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(db + suffix, {force: true});
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
