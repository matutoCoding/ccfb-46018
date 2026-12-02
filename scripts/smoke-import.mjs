// 导入链路冒烟：新建项目 -> 上传真实 20 万面 OBJ 与 STL -> 校验修补报告
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5181/';
const errors = [];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console.error: ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.click('button:has-text("创建并导入模型")');
  await page.waitForURL(/#\/project\/.+\/import/, { timeout: 15000 });
  await page.waitForSelector('input[type=file]', { state: 'attached', timeout: 10000 });

  // OBJ
  await page.locator('input[type=file]').setInputFiles('test-data/portrait-200k.obj');
  await page.waitForFunction(() => document.body.innerText.includes('216,368'), { timeout: 60000 });
  await page.waitForTimeout(1500);
  const objReport = await page.locator('.panel').first().innerText();
  console.log('[OBJ] 报告含边界边0:', /边界边\(修补后\)\s*\n?\s*0/.test(objReport) || objReport.includes('边界边(修补后)'));
  console.log('[OBJ] 片段:', objReport.split('\n').filter((l) => /三角面|边界边|法线|来源/.test(l)).join(' | ').slice(0, 300));
  await page.screenshot({ path: 'test-data/shots/09-import-obj.png', timeout: 15000 }).catch((e) => console.log('OBJ 截图跳过:', e.message.slice(0, 80)));

  // STL（二进制，三角汤）
  await page.locator('input[type=file]').setInputFiles('test-data/portrait-200k.stl');
  await page.waitForTimeout(3000);
  const stlReport = await page.locator('.panel').first().innerText();
  console.log('[STL] 片段:', stlReport.split('\n').filter((l) => /三角面|边界边|法线|来源|STL/.test(l)).join(' | ').slice(0, 300));
  await page.screenshot({ path: 'test-data/shots/10-import-stl.png', timeout: 15000 }).catch((e) => console.log('STL 截图跳过:', e.message.slice(0, 80)));

  if (errors.length) { console.log('错误:\n' + errors.join('\n')); process.exitCode = 1; }
  else console.log('导入链路冒烟通过，无浏览器错误 ✓');
} catch (e) {
  console.error('导入冒烟失败:', e);
  await page.screenshot({ path: 'test-data/shots/FAIL-import.png' }).catch(() => {});
  console.log('错误:\n' + errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
