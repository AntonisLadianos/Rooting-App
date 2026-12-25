#!/usr/bin/env node
/* Βγάζει τα screenshots των README από το demo (φανταστικά δεδομένα):  node docs/screenshots.js   — θέλει internet για χάρτη και διαδρομές */
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium, devices } = require('playwright');
const ROOT = path.join(__dirname, '..'), OUT = path.join(__dirname, 'screenshots');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm' };
const srv = http.createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});
(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/`, b = await chromium.launch();
  const open = async (opt, url) => { const c = await b.newContext({ serviceWorkers: 'block', locale: 'el-GR', timezoneId: 'Europe/Athens', ...opt }); const p = await c.newPage(); p.on('dialog', (d) => d.accept()); await p.goto(base + url); return p; };
  const phone = { ...devices['iPhone 13'], deviceScaleFactor: 2 };
  const shot = (p, n) => p.screenshot({ path: path.join(OUT, n + '.png') });
  const noToast = (p) => p.waitForFunction(() => document.getElementById('toast').classList.contains('hidden'));
  const route = async () => {
    const p = await open(phone, '?demo');
    await p.click('[data-d="go"]'); await p.click('#btnOptimize'); await p.waitForTimeout(6000); await noToast(p); await shot(p, 'route');
    await p.click('#btnNavNext'); await p.waitForTimeout(14000); await shot(p, 'navigation'); await p.click('#navExit'); await p.waitForTimeout(800);
    // λίγες παραδόσεις ως τη στάση με τους 2 πελάτες
    for (let i = 0; i < 11 && !/Πλατεία Ελευθερίας/.test(await p.textContent('#nextTitle')); i++) { await p.click(i === 1 ? '#btnFailNext' : '#btnDoneNext'); await p.waitForTimeout(300); if (i === 1) { await p.click('#reasonBar [data-r="Απών"]'); await p.waitForTimeout(300); } }
    await p.click('#btnFailNext'); await p.waitForSelector('.who-row'); await p.check('.who-row input[data-i="1"]'); await noToast(p); await shot(p, 'two-customers');
    await p.click('#wpOk'); await p.click('#reasonBar [data-r="Απών"]'); await noToast(p);
    await p.click('#btnMenu'); await p.click('#btnReport'); await p.waitForTimeout(500); await shot(p, 'report');
  };
  const cards = async () => { const p = await open(phone, '?demo'); await p.click('[data-d="shot"]'); await p.waitForSelector('#foundGo', { timeout: 90000 }); await p.waitForTimeout(600); await shot(p, 'reading'); };
  const desktop = async () => { const p = await open({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 }, 'demo/'); const f = p.frameLocator('iframe'); await f.locator('[data-d="go"]').click(); await f.locator('#btnOptimize').click(); await p.waitForTimeout(12000); await shot(p, 'desktop'); };
  await Promise.all([route(), cards(), desktop()]);
  await b.close(); srv.close();
})().catch((e) => { console.error(e); process.exit(1); });
