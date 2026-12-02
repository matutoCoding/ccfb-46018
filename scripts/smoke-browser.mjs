// 浏览器端到端冒烟：演示项目 → 导入修补 → 放大 → 自动规划+切分 → 铸造 → 拼装 → 工艺卡
// 用法：node scripts/smoke-browser.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

mkdirSync('test-data/shots', { recursive: true });
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5181/';
const errors = [];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
  await page.screenshot({ path: 'test-data/shots/01-projects.png' });

  // 1) 一键演示
  await page.click('button:has-text("一键生成")');
  await page.waitForURL(/#\/project\/.+\/import/, { timeout: 30000 });
  await page.waitForFunction(() => /21[0-9],?[0-9]{3}/.test(document.body.innerText), { timeout: 30000 });
  await sleep(1200);
  const importText = await page.locator('.panel').first().innerText();
  console.log('[import] 面板摘要:', importText.replace(/\n+/g, ' | ').slice(0, 400));
  await page.screenshot({ path: 'test-data/shots/02-import.png' });

  // 2) 放大校形
  await page.click('.nav-tab:has-text("放大校形")');
  await sleep(1000);
  await page.click('button:has-text("应用等比放大")');
  await page.waitForSelector('.toast-ok', { timeout: 15000 });
  await sleep(1500);
  await page.screenshot({ path: 'test-data/shots/03-scale.png' });

  // 3) 分块切割
  await page.click('.nav-tab:has-text("分块切割")');
  await sleep(1200);
  await page.click('#btn-plan');
  await sleep(600);
  const planeCount = await page.locator('#planes-host .order-item').count();
  console.log('[cut] 自动规划平面数:', planeCount);
  await page.click('#btn-run');
  await page.waitForFunction(() => document.body.innerText.includes('体积误差'), { timeout: 180000 });
  // 等待闭合/表格渲染稳定
  await page.waitForSelector('#blocks-host table tbody tr', { timeout: 60000 });
  await sleep(2500);
  const resultText = await page.locator('#result-host').innerText();
  console.log('[cut] 校验区:\n', resultText.split('\n').filter((l) => l.trim()).slice(0, 24).join('\n'));
  const blockRows = await page.locator('#blocks-host table tbody tr').count();
  console.log('[cut] 块表行数:', blockRows);
  await page.screenshot({ path: 'test-data/shots/04-cut.png' });

  // 爆炸视图
  await page.locator('.panel input[type="range"]').last().evaluate((el) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '60');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await sleep(800);
  await page.screenshot({ path: 'test-data/shots/05-cut-explode.png' });

  // 4) 铸造参数
  await page.click('.nav-tab:has-text("铸造参数")');
  await page.waitForSelector('table.data tbody tr', { timeout: 30000 });
  await sleep(1500);
  const castPanel = await page.locator('.panel').first().innerText();
  const kpiMatch = castPanel.match(/铜水总用量[\s\S]{0,40}/);
  console.log('[cast] KPI:', kpiMatch?.[0]?.replace(/\n+/g, ' '));
  const castRows = await page.locator('.panel table.data tbody tr').count();
  console.log('[cast] 工艺表行数:', castRows);
  await page.screenshot({ path: 'test-data/shots/06-cast.png' });

  // 5) 拼装顺序
  await page.click('.nav-tab:has-text("拼装顺序")');
  await page.waitForSelector('.order-list .order-item', { timeout: 30000 });
  await sleep(1000);
  const orderCount = await page.locator('.order-list .order-item').count();
  console.log('[assembly] 顺序块数:', orderCount);
  await page.click('#a-play');
  await sleep(3500);
  await page.screenshot({ path: 'test-data/shots/07-assembly.png' });

  // 6) 工艺卡
  await page.click('.panel a:has-text("工艺卡")');
  await page.waitForSelector('.svg-sheet svg', { timeout: 20000 });
  await sleep(800);
  const svgSize = await page.locator('.svg-sheet svg').evaluate((s) => ({ w: s.getAttribute('width'), h: s.getAttribute('height'), paths: s.querySelectorAll('path').length }));
  console.log('[card] SVG:', JSON.stringify(svgSize));
  await page.screenshot({ path: 'test-data/shots/08-card.png', fullPage: true });

  console.log('\n=== 冒烟完成 ===');
  if (errors.length) {
    console.log('浏览器错误:\n' + errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('无浏览器控制台/页面错误 ✓');
  }
} catch (e) {
  console.error('冒烟脚本失败:', e);
  await page.screenshot({ path: 'test-data/shots/FAIL.png' }).catch(() => {});
  errors.push(String(e));
  console.log('浏览器错误:\n' + (errors.join('\n') || '(none)'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
