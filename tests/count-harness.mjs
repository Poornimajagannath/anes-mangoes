/**
 * Phone harness for Ane's mangoes.
 *
 * Chromium at 390×844 and 320×700. Every level counts to 5/5.
 * Speech is recorded, not heard.
 *
 *   node tests/count-harness.mjs
 */
import { chromium } from 'playwright';
import { createServer } from 'http';
import { readFile, mkdir, copyFile, readdir } from 'fs/promises';
import { fileURLToPath } from 'url';
import { dirname, join, extname } from 'path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const artifacts = '/opt/cursor/artifacts';
const shots = join(artifacts, 'bubbles');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const bannedWord = ['sp', 'oon'].join('');
for (const rel of ['index.html', 'css/game.css', 'js/game.js', 'README.md', 'tests/audio-iphone.mjs', 'tests/count-harness.mjs']) {
  assert(!(await readFile(join(root, rel), 'utf8')).toLowerCase().includes(bannedWord), 'banned word in ' + rel);
}
const css = await readFile(join(root, 'css/game.css'), 'utf8');
const sizes = [...css.matchAll(/--text-(?:label|body|display):\s*([^;]+)/g)].map((m) => m[1].trim());
assert(sizes.join(',') === '16px,22px,26px' && css.includes('font-family: Nunito') && (css.match(/@font-face/g) || []).length === 1, 'type lock');
assert(!/font-size:\s*\d+px/.test(css), 'raw font-size');
const gameJs = await readFile(join(root, 'js/game.js'), 'utf8');
assert(!gameJs.includes('ziggy-stand') && gameJs.includes("win: 'assets/ziggy-cheer.webp'") && gameJs.includes("cheer: 'assets/kapi-cheer.webp'"), 'poses');
try { await readFile(join(root, 'assets/ziggy-stand.webp')); assert(false, 'stand file'); }
catch (err) { if (!err || err.code !== 'ENOENT') throw err; }

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.mp3': 'audio/mpeg',
};

const server = createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = (urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, ''));
  if (rel.includes('..')) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }
  const file = join(root, rel);
  if (!file.startsWith(root)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  hasTouch: true,
  recordVideo: { dir: '/tmp/count-video', size: { width: 390, height: 844 } },
});
const page = await context.newPage();
const consoleErrors = [];
const pageErrors = [];
const requests = [];
const failed = [];
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
page.on('pageerror', (err) => pageErrors.push(String(err)));
page.on('request', (req) => requests.push(req.url()));
page.on('response', (res) => { if (res.status() >= 400) failed.push(res.status() + ' ' + res.url()); });

await page.addInitScript(() => {
  window.__utters = [];
  window.__plays = [];
  window.__overlaps = [];
  window.__audioResumes = 0;
  const origPlay = HTMLAudioElement.prototype.play;
  HTMLAudioElement.prototype.play = function () {
    const rec = {
      line: this.getAttribute('data-line'),
      muted: this.muted,
      volume: this.volume,
      during: !!(window.event && /^(click|pointerup|pointerdown|touchend|touchstart)$/.test(window.event.type)),
      settled: 'pending'
    };
    window.__plays.push(rec);
    if (!this.muted && this.volume > 0) {
      const others = [...document.querySelectorAll('audio')].filter((a) => a !== this && !a.paused && !a.muted && a.volume > 0 && !a.ended);
      if (others.length) window.__overlaps.push([rec.line, ...others.map((a) => a.getAttribute('data-line'))]);
    }
    let pendingPlay;
    try {
      pendingPlay = origPlay.apply(this, arguments);
    } catch (err) {
      rec.settled = 'throw ' + (err && err.name);
      throw err;
    }
    if (pendingPlay && pendingPlay.then) {
      pendingPlay.then(function () { rec.settled = 'ok'; }, function (err) {
        rec.settled = 'err ' + (err && err.name);
      });
    } else rec.settled = 'ok';
    return pendingPlay;
  };
  const Orig = window.AudioContext || window.webkitAudioContext;
  if (Orig) {
    const Wrapped = function AudioContextWrapped() {
      const ctx = new Orig();
      window.__audioContexts = window.__audioContexts || [];
      window.__audioContexts.push(ctx);
      const resume = ctx.resume.bind(ctx);
      ctx.resume = () => {
        window.__audioResumes += 1;
        return resume();
      };
      return ctx;
    };
    Wrapped.prototype = Orig.prototype;
    window.AudioContext = Wrapped;
    window.webkitAudioContext = Wrapped;
  }
  const synth = window.speechSynthesis;
  if (synth && !synth.__wrapped) {
    const orig = synth.speak.bind(synth);
    synth.speak = function (utterance) {
      window.__utters.push({ text: utterance.text, lang: utterance.lang });
      try { return orig(utterance); } catch (err) { /* speaker is optional */ }
    };
    synth.__wrapped = true;
  }
});

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function utters() {
  return page.evaluate(() => window.__utters.map((u) => u.text));
}
async function heard() {
  return page.evaluate(() => window.__plays.filter((p) => !p.muted && p.line).map((p) => p.line));
}
function hearWin(p, line) {
  return p.waitForFunction((text) => {
    const plays = window.__plays.filter((x) => x.line === text);
    const el = [...document.querySelectorAll('audio')].find((a) => a.getAttribute('data-line') === text);
    const other = [...document.querySelectorAll('audio')].some((a) => a !== el && !a.paused && !a.muted && !a.ended);
    return plays.some((x) => x.during && x.settled === 'ok') && plays.some((x) => !x.muted && x.settled === 'ok') && el && !el.paused && !el.muted && !other;
  }, line);
}
async function shot(name) {
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, name) });
}
async function assertWinFit(p, id) {
  const b = await p.evaluate(() => {
    const g = (el) => {
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height, r.right, r.bottom];
    };
    return {
      vw: innerWidth, vh: innerHeight,
      parts: ['win-line', 'again', 'another', 'win-character'].map((n) => g(document.getElementById(n))),
      basket: g(document.getElementById('win-basket')),
      hide: document.getElementById('win-basket').hidden,
      src: document.getElementById('win-character').getAttribute('src') || '',
      line: document.getElementById('win-line').textContent,
    };
  });
  for (const r of b.parts) assert(r[2] > 0 && r[3] > 0 && r[0] >= -1 && r[1] >= -1 && r[4] <= b.vw + 1 && r[5] <= b.vh + 1, id + ' clipped');
  assert(b.parts[1][3] >= 88 && b.parts[2][3] >= 88 && b.parts[3][3] >= 80, id + ' win size');
  assert(b.line === WINS[id], id + ' line ' + b.line);
  assert(id === 'ane' ? b.hide : !b.hide, id + ' basket');
  if (id !== 'ane') assert(b.basket[2] > 0 && b.basket[5] <= b.vh + 1, id + ' basket clip');
  if (id === 'ziggy') assert(b.src.includes('ziggy-cheer.webp') && !b.src.includes('ziggy-chase') && !b.src.includes('ziggy-stand'), b.src);
}
const STORY = "Ane's mangoes are up in the tree. Let's count them into her basket!";
const WINS = {
  ane: 'Five mangoes! Shabhash!',
  myna: 'Five apples! Shabhash!',
  kapi: 'Five bananas! Shabhash!',
  ziggy: 'Five balls! Shabhash!',
};
const POSES = {
  ane: { play: 'ane-idle', win: 'ane-win' },
  myna: { play: 'myna-idle', win: 'myna-cheer' },
  kapi: { play: 'kapi-idle', win: 'kapi-cheer' },
  ziggy: { play: 'ziggy-idle', win: 'ziggy-cheer' },
};

async function assertPlayPose(pageUnderTest, id) {
  const pose = await pageUnderTest.evaluate(() => {
    const img = document.getElementById('character');
    const basket = document.getElementById('basket');
    const box = basket.getBoundingClientRect();
    return {
      src: img.getAttribute('src'),
      pose: img.getAttribute('data-pose'),
      anim: getComputedStyle(img).animationName,
      basketH: box.height,
      basketHidden: basket.hidden,
    };
  });
  assert(pose.pose === 'idle', id + ' pose ' + pose.pose);
  assert(pose.src.includes(POSES[id].play), id + ' play src ' + pose.src);
  assert(!pose.src.includes(POSES[id].win), id + ' yay during play ' + pose.src);
  assert(pose.anim === 'bob', id + ' not animating ' + pose.anim);
  assert(!pose.basketHidden && pose.basketH >= 40, id + ' basket ' + pose.basketH);
}

async function openLevel(id) {
  await page.locator('.level[data-level="' + id + '"]').click();
  await page.waitForFunction((levelId) => {
    const play = document.getElementById('play');
    return play && !play.hidden && play.getAttribute('data-level') === levelId && play.getAttribute('data-found') === '0';
  }, id);
}

async function countAll(pageUnderTest) {
  for (let n = 1; n <= 5; n++) {
    await pageUnderTest.locator('.fruit:not([disabled])').first().click();
    await pageUnderTest.waitForFunction((want) => {
      const play = document.getElementById('play');
      const win = document.getElementById('win');
      const found = play && play.getAttribute('data-found');
      return found === String(want) || (want === 5 && win && !win.hidden);
    }, n, { timeout: 8000 });
  }
  await pageUnderTest.waitForFunction(() => !document.getElementById('win').hidden);
}

try {
  await page.goto(origin + '/', { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  assert(await page.locator('#story').isVisible(), 'story hidden');
  assert((await page.locator('#story-text').textContent()) === STORY, 'story copy');
  assert((await utters()).length === 0, 'spoke before a tap');
  assert((await heard()).length === 0, 'played before a tap');
  assert(await page.evaluate(() => (window.__audioContexts || []).length) === 0, 'audio context before a tap');
  const storyImg = await page.locator('.story-ane').evaluate((el) => el.complete && el.naturalWidth > 0);
  assert(storyImg, 'sad Ane did not load');
  const go = await page.locator('#story-go').boundingBox();
  assert(go && go.height >= 88 && go.width >= 88, 'story button small');
  const start = await page.locator('#tap-start').boundingBox();
  assert(start && start.height >= 112 && start.width >= 200, 'start button small');
  await shot('story.png');

  await page.locator('#tap-start').click();
  await page.waitForFunction((line) => {
    const plays = window.__plays;
    if (!plays.length || plays.some((p) => p.settled === 'pending')) return false;
    if (plays.some((p) => p.settled.indexOf('err') === 0 || p.settled.indexOf('throw') === 0)) return false;
    return plays.some((p) => p.line === line && !p.muted && p.during);
  }, STORY);
  await page.waitForFunction(() => {
    const ctx = (window.__audioContexts || [])[0];
    return ctx && ctx.state === 'running';
  });
  const firstTap = await page.evaluate(() => window.__plays.map((p) => ({ line: p.line, muted: p.muted })));
  assert(firstTap.length === 1 && firstTap[0].line === STORY && !firstTap[0].muted, 'first tap started ' + JSON.stringify(firstTap));

  await page.locator('#story-go').click();
  await pause(150);
  assert(await page.locator('#pick').isVisible(), 'level select hidden');
  assert(await page.locator('.level').count() === 4, 'not four levels');
  const names = await page.locator('.level').evaluateAll((els) => els.map((el) => el.getAttribute('data-level')));
  assert(names.join(',') === 'ane,myna,kapi,ziggy', 'levels ' + names.join(','));
  for (const card of await page.locator('.level').all()) {
    const r = await card.boundingBox();
    assert(r && r.width >= 88 && r.height >= 88, 'level card small');
  }
  await shot('levels.png');
  assert((await page.evaluate(() => window.__audioResumes)) >= 1, 'audio not unlocked');

  await openLevel('ane');
  await assertPlayPose(page, 'ane');
  assert(await page.locator('.fruit').count() === 5, 'ane objects');
  const kinds = await page.locator('.fruit').evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
  assert(kinds.every((k) => k === 'mango'), 'ane kinds ' + kinds.join(','));
  for (const fruit of await page.locator('.fruit').all()) {
    const r = await fruit.boundingBox();
    assert(r && r.width >= 88 && r.height >= 88, 'mango target ' + (r && r.width));
  }
  await page.locator('.fruit').first().click();
  assert(await page.locator('.fruit:not([disabled])').count() === 4, 'other fruits locked');
  await page.waitForFunction(() => document.getElementById('character').getAttribute('data-pose') === 'cheer');
  await page.waitForFunction(() => document.getElementById('play').getAttribute('data-found') === '1');
  await page.locator('.fruit:not([disabled])').first().click();
  await page.waitForFunction(() => document.getElementById('play').getAttribute('data-found') === '2');
  assert((await page.locator('#count').textContent()) === '2/5', 'mid count');
  await page.waitForFunction(() => {
    const said = window.__plays.filter((p) => !p.muted).map((p) => p.line);
    return said.indexOf('One!') !== -1 && said.indexOf('Two!') !== -1;
  });
  const said = await heard();
  assert(said.includes('One!') && said.includes('Two!'), 'count words ' + said.join(' | '));
  await shot('ane-count.png');
  await page.locator('.fruit:not([disabled])').first().click();
  await page.waitForFunction(() => document.getElementById('play').getAttribute('data-found') === '3');
  await page.locator('.fruit:not([disabled])').first().click();
  await page.waitForFunction(() => document.getElementById('play').getAttribute('data-found') === '4');
  await page.locator('.fruit:not([disabled])').first().click();
  await page.waitForFunction(() => !document.getElementById('win').hidden);
  assert((await page.locator('#win-line').textContent()) === WINS.ane, 'ane win line');
  await hearWin(page, WINS.ane);
  const winSrc = await page.locator('#win-character').getAttribute('src');
  assert(winSrc && winSrc.includes(POSES.ane.win), 'win pose ' + winSrc);
  await assertWinFit(page, 'ane');
  await shot('win-ane-390.png');
  const again = await page.locator('#again').boundingBox();
  const another = await page.locator('#another').boundingBox();
  assert(again && again.height >= 88, 'play again small');
  assert(another && another.height >= 88, 'another friend small');
  await shot('win.png');

  await page.locator('#again').click();
  await page.waitForFunction(() => {
    const play = document.getElementById('play');
    return play && !play.hidden && play.getAttribute('data-found') === '0';
  });
  assert(await page.locator('.fruit:not([disabled])').count() === 5, 'play again did not reset');
  await page.locator('#back').click();
  await page.waitForFunction(() => !document.getElementById('pick').hidden);

  for (const id of ['myna', 'kapi', 'ziggy']) {
    await openLevel(id);
    await assertPlayPose(page, id);
    if (id === 'kapi') await shot('kapi-play.png');
    const levelKinds = await page.locator('.fruit').evaluateAll((els) => els.map((el) => el.getAttribute('data-kind')));
    const expectKind = id === 'myna' ? 'apple' : id === 'kapi' ? 'banana' : 'ball';
    assert(levelKinds.every((k) => k === expectKind), id + ' kinds ' + levelKinds.join(','));
    if (id === 'ziggy') {
      const loaded = await page.locator('#character').evaluate((el) => el.complete && el.naturalWidth > 0 && el.getAttribute('src').includes('ziggy'));
      assert(loaded, 'ziggy did not load');
      await shot('ziggy.png');
    }
    const poseWait = id === 'ziggy' ? 'ziggy-chase.webp' : id === 'kapi' ? 'kapi-cheer.webp' : '';
    const seen = poseWait && page.waitForFunction((src) => (document.getElementById('character').getAttribute('src') || '').includes(src), poseWait);
    await countAll(page);
    if (seen) await seen;
    assert((await page.locator('#win-line').textContent()) === WINS[id], id + ' win');
    await hearWin(page, WINS[id]);
    const levelWin = await page.locator('#win-character').getAttribute('src');
    assert(levelWin && levelWin.includes(POSES[id].win), id + ' win pose ' + levelWin);
    await assertWinFit(page, id);
    await shot('win-' + id + '-390.png');
    if (id === 'kapi') await shot('kapi-win.png');
    if (id !== 'ziggy') await page.locator('#another').click();
  }

  await page.locator('#another').click();
  await page.waitForFunction(() => !document.getElementById('pick').hidden);
  await openLevel('ane');
  const playMark = await page.evaluate(() => window.__plays.length);
  for (let i = 0; i < 5; i++) await page.locator('.fruit:not([disabled])').first().click();
  await page.waitForFunction(() => document.getElementById('count').textContent === '5/5');
  const order = (await page.evaluate((s) => window.__plays.slice(s).filter((p) => !p.muted).map((p) => p.line), playMark))
    .filter((l) => /^(One|Two|Three|Four|Five)!$/.test(l));
  assert(order.join(',') === 'One!,Two!,Three!,Four!,Five!' && await page.evaluate(() => window.__overlaps.length) === 0, 'spam ' + order.join(','));
  await page.locator('#another').click();
  await page.waitForFunction(() => !document.getElementById('pick').hidden);
  await openLevel('ziggy');
  await page.evaluate(() => {
    const fruits = [...document.querySelectorAll('.fruit')];
    for (let i = 0; i < 12; i++) { const b = fruits[i % 5]; b.disabled = false; b.click(); }
  });
  await page.waitForFunction(() => document.getElementById('count').textContent === '5/5', null, { timeout: 12000 });
  assert(await page.getAttribute('#play', 'data-found') === '5' && (await utters()).length === 0, 'past 5 or speech');

  const bodyText = await page.locator('body').innerText();
  assert(!bodyText.toLowerCase().includes(bannedWord), 'banned word on screen');
  const outside = requests.filter((url) => !url.startsWith(origin));
  assert(outside.length === 0, 'left the page ' + outside.join(', '));
  assert(pageErrors.length === 0, 'page errors ' + pageErrors.join('\n'));
  assert(failed.length === 0, 'failed loads ' + failed.join(', '));
  assert(consoleErrors.length === 0, 'console errors ' + consoleErrors.join('\n'));
  const type = await page.evaluate(() => ({
    font: getComputedStyle(document.body).fontFamily,
    bad: [...document.querySelectorAll('body *')].some((el) => {
      const n = Math.round(parseFloat(getComputedStyle(el).fontSize));
      return n && n !== 16 && n !== 22 && n !== 26;
    }),
  }));
  assert(String(type.font).toLowerCase().includes('nunito') && !type.bad, 'type ' + type.font);

  const broken = await context.newPage();
  await broken.addInitScript(() => {
    window.__utters = [];
    const synth = window.speechSynthesis;
    if (synth && !synth.__wrapped) {
      const orig = synth.speak.bind(synth);
      synth.speak = (u) => { window.__utters.push(u.text); try { return orig(u); } catch (e) {} };
      synth.__wrapped = true;
    }
  });
  const brokenErrors = [];
  broken.on('pageerror', (err) => brokenErrors.push(String(err)));
  await broken.route('**/assets/voice/**', (route) => route.fulfill({ status: 404, body: '' }));
  await broken.goto(origin + '/', { waitUntil: 'load' });
  await broken.locator('#story-go').click();
  await broken.waitForFunction(() => !document.getElementById('pick').hidden && window.__utters.length > 0);
  const visible = await broken.evaluate(() => (
    document.querySelector('.story-ane').naturalWidth > 0
    && [...document.querySelectorAll('.level img')].every((el) => el.naturalWidth > 0)
  ));
  await broken.locator('.level[data-level="ane"]').click();
  await broken.locator('.fruit').first().click();
  await broken.waitForFunction(() => document.getElementById('play').getAttribute('data-found') === '1');
  assert(visible && await broken.locator('#yard').isVisible() && brokenErrors.length === 0, 'missing clip blanked the page');
  await broken.close();

  const narrow = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true });
  const narrowPage = await narrow.newPage();
  await narrowPage.goto(origin + '/', { waitUntil: 'load' });
  await narrowPage.locator('#story-go').click();
  const cards = await narrowPage.locator('.level').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }));
  for (const card of cards) assert(card.w >= 88 && card.h >= 88, '320 card ' + card.w + 'x' + card.h);
  await narrowPage.locator('.level[data-level="ziggy"]').click();
  await narrowPage.waitForFunction(() => !document.getElementById('play').hidden);
  const narrowSize = await narrowPage.evaluate(() => {
    const fruits = [...document.querySelectorAll('.fruit')].map((el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    return {
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      sh: document.documentElement.scrollHeight,
      ch: document.documentElement.clientHeight,
      fruits,
    };
  });
  assert(narrowSize.sw <= narrowSize.cw + 1, '320 overflow ' + narrowSize.sw);
  assert(narrowSize.fruits.length === 5, '320 balls');
  for (const fruit of narrowSize.fruits) {
    assert(fruit.w >= 88 && fruit.h >= 88, '320 target ' + fruit.w);
    assert(fruit.left >= -1 && fruit.right <= narrowSize.cw + 1, '320 ball off the side');
    assert(fruit.top >= -1 && fruit.bottom <= narrowSize.ch + 1, '320 ball off the end');
  }
  await narrowPage.screenshot({ path: join(shots, 'narrow-320.png') });
  const shoot = async (id) => {
    await countAll(narrowPage);
    await assertWinFit(narrowPage, id);
    await narrowPage.screenshot({ path: join(shots, 'win-' + id + '-320.png') });
    await narrowPage.locator('#another').click();
    await narrowPage.waitForFunction(() => !document.getElementById('pick').hidden);
  };
  await shoot('ziggy');
  for (const id of ['ane', 'myna', 'kapi']) {
    await narrowPage.locator('.level[data-level="' + id + '"]').click();
    await narrowPage.waitForFunction((levelId) => {
      const el = document.getElementById('play');
      return el && !el.hidden && el.getAttribute('data-level') === levelId && el.getAttribute('data-found') === '0';
    }, id);
    await shoot(id);
  }
  await narrow.close();

  console.log('count harness passed');
} catch (err) {
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, 'failure.png') }).catch(() => {});
  console.error('count harness failed');
  console.error(err);
  process.exitCode = 1;
} finally {
  const video = page.video();
  await context.close();
  await browser.close();
  server.close();
  if (video && process.exitCode !== 1) {
    await mkdir(artifacts, { recursive: true });
    await copyFile(await video.path(), join(artifacts, 'bubbles-walkthrough.webm'));
  }
  const files = await readdir(shots).catch(() => []);
  console.log('shots', files.join(', '));
}
