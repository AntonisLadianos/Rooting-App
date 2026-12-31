#!/usr/bin/env node
/*
 * Δοκιμές της εφαρμογής μέσα σε browser (Playwright):  node tests/e2e.js
 * Χωρίς internet: χάρτης, αναζήτηση και διαδρομές απαντιούνται από ψεύτικες υπηρεσίες εδώ.
 * Όλα τα στοιχεία είναι ΦΑΝΤΑΣΤΙΚΑ.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium, devices } = require('playwright');

const ROOT = path.join(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm' };

// ---------- ψεύτικες υπηρεσίες ----------
function hav(a, b) {
  const R = 6371000, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function osrm(url) {
  const m = url.match(/\/(table|route)\/v1\/driving\/([^?]+)/);
  const pts = m[2].split(';').map((s) => s.split(',').map(Number));
  if (m[1] === 'table') return { code: 'Ok', durations: pts.map((a) => pts.map((b) => hav(a, b) * 1.3 / 8)) };
  const coords = [], legs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], d = hav(a, b) * 1.3;
    for (let k = 0; k < 10; k++) coords.push([a[0] + (b[0] - a[0]) * k / 10, a[1] + (b[1] - a[1]) * k / 10]);
    legs.push({ distance: d, duration: d / 8, steps: [
      { maneuver: { type: 'depart', location: a }, name: 'Δοκιμαστική' },
      { maneuver: { type: 'turn', modifier: 'left', location: [a[0] + (b[0] - a[0]) / 2, a[1] + (b[1] - a[1]) / 2] }, name: 'Φανταστική' },
      { maneuver: { type: 'arrive', location: b }, name: '' }] });
  }
  coords.push(pts[pts.length - 1]);
  const total = legs.reduce((s, l) => s + l.distance, 0);
  return { code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates: coords }, legs, distance: total, duration: total / 8 }] };
}
const photon = () => ({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [25.14, 35.33] },
  properties: { street: 'Δοκιμαστική', housenumber: '10', city: 'Ηράκλειο', postcode: '71409', countrycode: 'GR', osm_key: 'place', type: 'house' } }] });

// ---------- βοηθητικά ----------
const mk = (id, lat, lng, extra) => Object.assign({ id, label: 'Στάση ' + id + ', Ηράκλειο', orig: 'Στάση ' + id + ', Ηράκλειο', lat, lng, note: '', phone: '690000000' + id.length, exact: true, done: false, pkgs: 1, people: [{ name: 'Πελάτης ' + id, phone: '6900000001', pkgs: 1 }] }, extra || {});
const ROUTE = (ids, legs) => ({ order: ids, legs: legs || ids.map(() => ({ duration: 200, distance: 1500 })), geometry: null, startedAt: Date.now(), origin: { lat: 35.3387, lng: 25.1442 } });
const STOPS = () => [mk('a', 35.3315, 25.1338), mk('b', 35.3246, 25.1227), mk('c', 35.3350, 25.1150)];

let base = '', browser = null, passed = 0, failed = 0;
async function page(state, dev) {
  const ctx = await browser.newContext({ ...devices[dev || 'iPhone 13'], geolocation: { latitude: 35.3387, longitude: 25.1442 }, permissions: ['geolocation'], serviceWorkers: 'block' });
  await ctx.route(/tile\.openstreetmap|nominatim|googleapis|gstatic/, (r) => r.abort());
  await ctx.route(/project-osrm/, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(osrm(r.request().url())) }));
  await ctx.route(/photon/, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(/%CE%91%CE%BD%CF%8D%CF%80%CE%B1%CF%81%CE%BA%CF%84%CE%B7|Ανύπαρκτη/i.test(r.request().url()) ? { type: 'FeatureCollection', features: [] } : photon()) }));
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push(e.message));
  p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Δοκιμή' : undefined));
  if (state) await p.addInitScript((s) => { if (!localStorage.getItem('rooting.v1')) localStorage.setItem('rooting.v1', JSON.stringify(s)); }, state);
  await p.goto(base + '/index.html');
  await p.waitForTimeout(900);
  p.ctx = ctx;
  return p;
}
const settings = (x) => Object.assign({ navApp: 'inapp', serviceMin: 3, guide: { done: true } }, x || {});
const idle = (p) => p.waitForFunction(() => document.getElementById('busy').classList.contains('hidden'), null, { timeout: 20000 });
const stored = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('rooting.v1')));

// E2E_SHARD=1/3 node tests/e2e.js → τρέχει το 1/3 των δοκιμών (για παράλληλη εκτέλεση). Χωρίς αυτό, τρέχουν όλες.
const [SHARD, SHARDS] = (process.env.E2E_SHARD || '1/1').split('/').map(Number);
let testNo = 0;
async function test(name, fn) {
  if (testNo++ % SHARDS !== SHARD - 1) return;
  let p = null;
  try {
    p = await fn();
    if (p && p.errs && p.errs.length) throw new Error('σφάλμα στη σελίδα: ' + p.errs[0]);
    passed++; console.log('✓ ' + name);
  } catch (e) {
    failed++; console.log('✗ ' + name + '\n   ' + String(e.message || e).split('\n')[0]);
  } finally { if (p && p.ctx) await p.ctx.close(); }
}
function expect(cond, msg) { if (!cond) throw new Error(msg); }

// ---------- δοκιμές ----------
(async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch();

  await test('Αποτυχία: βγαίνει η μπάρα λόγων, ο λόγος αποθηκεύεται και φαίνεται στη λίστα', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnFailNext');
    await p.waitForSelector('#reasonBar:not(.hidden)', { timeout: 3000 });
    await p.click('#reasonBar [data-r="Απών"]');
    const s = await stored(p);
    expect(s.stops.find((x) => x.id === 'a').failReason === 'Απών', 'ο λόγος δεν αποθηκεύτηκε');
    expect(/Απών/.test(await p.textContent('#failStops')), 'ο λόγος δεν φαίνεται στα Αποτυχημένα');
    expect(await p.$eval('#reasonBar', (e) => e.classList.contains('hidden')), 'η μπάρα δεν έκλεισε');
    return p;
  });

  await test('Αποτυχία στην πλοήγηση: οι λόγοι δεν κρύβονται και η «Αναίρεση» της μπάρας γυρίζει πίσω', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    await p.click('#navFailMan'); await p.waitForSelector('#reasonBar:not(.hidden)', { timeout: 3000 }); await p.waitForTimeout(300);
    const covered = await p.evaluate(() => { const t = document.getElementById('toast'), b = document.getElementById('reasonBar').getBoundingClientRect();
      if (t.classList.contains('hidden')) return false; const r = t.getBoundingClientRect(); return r.bottom > b.top && r.top < b.bottom; });
    expect(!covered, 'μήνυμα καλύπτει τους λόγους');
    expect(/Στάση b/.test(await p.textContent('#navDest')), 'δεν πήγε στην επόμενη');
    await p.click('#reasonBar .rb-undo'); await p.waitForTimeout(1500);
    const a = (await stored(p)).stops.find((x) => x.id === 'a');
    expect(!a.failed && !a.done, 'η αναίρεση δεν επανέφερε τη στάση');
    expect(/Στάση a/.test(await p.textContent('#navDest')), 'η πλοήγηση δεν γύρισε στη στάση');
    return p;
  });

  await test('Αποτυχία: αλλαγή λόγου από το παράθυρο της στάσης, «Άλλο» με δικό σου κείμενο', async () => {
    const p = await page({ stops: [mk('a', 35.33, 25.13, { done: true, failed: true, failReason: 'Απών' })], route: null, settings: settings() });
    await p.click('#failStops li');
    await p.waitForSelector('#mReason');
    await p.click('#mReason [data-r="Άλλο"]');
    await p.waitForTimeout(300);
    expect((await stored(p)).stops[0].failReason === 'Δοκιμή', 'το «Άλλο» δεν κράτησε το κείμενο');
    return p;
  });

  await test('Επαναφορά αποτυχημένης στάσης σβήνει τον λόγο', async () => {
    const p = await page({ stops: [mk('a', 35.33, 25.13, { done: true, failed: true, failReason: 'Κλειστό' })], route: null, settings: settings() });
    await p.click('#failStops li'); await p.waitForSelector('#mDone'); await p.click('#mDone'); await p.waitForTimeout(300);
    const st = (await stored(p)).stops[0];
    expect(!st.failed && !st.failReason, 'ο λόγος έμεινε μετά την επαναφορά');
    return p;
  });

  await test('Πλοήγηση: ξεκινά, «Επαναφορά» μετά από σύρσιμο, άφιξη, ✓ πηγαίνει στην επόμενη', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(2000);
    expect(await p.evaluate(() => RootingNav.active()), 'η πλοήγηση δεν ξεκίνησε');
    const box = await p.$eval('#map', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 3 }; });
    await p.mouse.move(box.x, box.y); await p.mouse.down(); await p.mouse.move(box.x + 60, box.y + 40, { steps: 5 }); await p.mouse.up();
    await p.waitForTimeout(200);
    expect(!(await p.$eval('#navRecenter', (e) => e.classList.contains('hidden'))), 'δεν εμφανίστηκε η «Επαναφορά»');
    await p.click('#navRecenter');
    await p.ctx.setGeolocation({ latitude: 35.33152, longitude: 25.13382 }); await p.waitForTimeout(2200);
    expect(/Έφτασες/.test(await p.textContent('#navText')), 'δεν αναγνώρισε την άφιξη');
    await p.click('#navDoneMan'); await p.waitForTimeout(1500);
    expect(/Στάση b/.test(await p.textContent('#navDest')), 'δεν πήγε στην επόμενη στάση');
    return p;
  });

  await test('Φωνή πλοήγησης: μιλάει αμέσως με το πάτημα (ξεκλείδωμα iPhone) και λέει τις στροφές', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.evaluate(() => {
      window.__said = []; window.__order = [];
      const ss = { speaking: false, pending: false, paused: false, speak(u) { window.__said.push(u.text); window.__order.push('speak'); }, cancel() {}, resume() {}, getVoices: () => [] };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => ss });
      // ό,τι γίνεται μετά από await χάνει το «πάτημα»: σημειώνουμε τη σειρά
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, get: () => ({ request: () => { window.__order.push('await'); return Promise.resolve({ release() {} }); } }) });
    });
    await p.click('#btnNavNext'); await p.waitForTimeout(2500);
    const r = await p.evaluate(() => ({ said: window.__said, order: window.__order }));
    expect(r.order[0] === 'speak', 'η πρώτη φράση δεν ειπώθηκε πριν από το πρώτο await: ' + JSON.stringify(r.order));
    // πλησιάζουμε τη στάση: πρέπει να ακουστεί οδηγία / άφιξη
    await p.ctx.setGeolocation({ latitude: 35.33152, longitude: 25.13382 }); await p.waitForTimeout(2200);
    const said = await p.evaluate(() => window.__said);
    expect(said.length >= 2 && said.some((t) => /Έφτασες|Σε |Τώρα/.test(t)), 'δεν ειπώθηκαν οδηγίες: ' + JSON.stringify(said));
    return p;
  });

  await test('Φωνή: η οδηγία λέγεται νωρίς, ολόκληρη (με την οδό), και η αμέσως επόμενη στροφή μαζί', async () => {
    // διαδρομή: 300 μ βόρεια → δεξιά στην Οδό Άλφα → 50 μ → αριστερά στην Οδό Βήτα → 400 μ → προορισμός
    const lat0 = 35.3387, lng0 = 25.1442, dLat = (m) => m / 111320, dLng = (m) => m / (111320 * Math.cos(lat0 * Math.PI / 180));
    const P = [[lng0, lat0], [lng0, lat0 + dLat(300)], [lng0 + dLng(50), lat0 + dLat(300)], [lng0 + dLng(50), lat0 + dLat(700)]];
    const dest = mk('a', P[3][1], P[3][0]);
    const p = await page({ stops: [dest, mk('b', 35.3246, 25.1227)], route: ROUTE(['a', 'b']), settings: settings() });
    await p.ctx.route(/project-osrm\.org\/route/, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: 'Ok', routes: [{
      geometry: { type: 'LineString', coordinates: P }, distance: 750, duration: 94, legs: [{ distance: 750, duration: 94, steps: [
        { maneuver: { type: 'depart', location: P[0] }, name: 'Αρχική' },
        { maneuver: { type: 'turn', modifier: 'right', location: P[1] }, name: 'Οδός Άλφα' },
        { maneuver: { type: 'turn', modifier: 'left', location: P[2] }, name: 'Οδός Βήτα' },
        { maneuver: { type: 'arrive', location: P[3] }, name: '' }] }] }] }) }));
    await p.evaluate(() => {
      window.__log = [];
      const ss = { speaking: false, pending: false, paused: false, cur: null, q: [], getVoices: () => [], resume() {},
        cancel() { if (ss.cur) window.__log.push({ cut: ss.cur.text }); ss.q = []; ss.cur = null; ss.speaking = false; },
        speak(u) { ss.q.push(u); ss.next(); },
        next() { if (ss.cur || !ss.q.length) return; const u = ss.cur = ss.q.shift(); ss.speaking = true;
          window.__log.push({ said: u.text, at: document.getElementById('navDist').textContent }); if (u.onstart) u.onstart();
          setTimeout(() => { if (ss.cur !== u) return; ss.cur = null; ss.speaking = false; if (u.onend) u.onend(); ss.next(); }, u.text.length * 45); } };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => ss });
    });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    // «οδήγηση» ανά 15 μ
    const path = [];
    for (let m = 0; m <= 300; m += 15) path.push([lat0 + dLat(m), lng0]);
    for (let m = 15; m <= 50; m += 15) path.push([lat0 + dLat(300), lng0 + dLng(m)]);
    for (let m = 15; m <= 200; m += 15) path.push([lat0 + dLat(300 + m), lng0 + dLng(50)]);
    for (const [la, ln] of path) {
      await p.ctx.setGeolocation({ latitude: la, longitude: ln }); await p.waitForTimeout(450);
      // στα 195 μ (ενώ μιλάει): το GPS «πετάει» 70 μ στο πλάι για λίγο (συμβαίνει ανάμεσα σε κτίρια) → επανυπολογισμός διαδρομής
      if (Math.abs(la - (lat0 + dLat(195))) < 1e-7) {
        for (let k = 0; k < 4; k++) { await p.ctx.setGeolocation({ latitude: la, longitude: lng0 + dLng(70) }); await p.waitForTimeout(450); }
        await p.ctx.setGeolocation({ latitude: la + dLat(5), longitude: ln }); await p.waitForTimeout(200);
      }
    }
    await p.waitForTimeout(1500);
    const log = await p.evaluate(() => window.__log);
    const said = log.filter((x) => x.said);
    const first = said.find((x) => /δεξιά/.test(x.said));
    expect(first && /Οδός Άλφα/.test(first.said), 'η πρώτη οδηγία για τη στροφή δεν έχει την οδό: ' + JSON.stringify(said));
    expect(parseInt(first.at, 10) >= 90, 'η οδηγία ειπώθηκε πολύ αργά (στα ' + first.at + ')');
    expect(said.some((x) => /δεξιά.*αμέσως μετά.*αριστερά/.test(x.said)), 'η κοντινή επόμενη στροφή δεν ειπώθηκε μαζί: ' + JSON.stringify(said));
    expect(!log.some((x) => x.cut), 'κόπηκε φράση στη μέση: ' + JSON.stringify(log));
    return p;
  });

  await test('Φωνή: σωπαίνει όσο μιλάς στο τηλέφωνο και μετά λέει την τρέχουσα οδηγία', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.evaluate(() => {
      window.__said = []; window.__cancels = 0;
      const ss = { speaking: false, pending: false, paused: false, getVoices: () => [], resume() {}, cancel() { window.__cancels++; },
        speak(u) { window.__said.push(u.text); setTimeout(() => u.onend && u.onend(), 50); } };
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => ss });
      const as = new EventTarget(); as.state = 'active';
      Object.defineProperty(navigator, 'audioSession', { configurable: true, get: () => as });
      window.__call = (on) => { as.state = on ? 'interrupted' : 'active'; as.dispatchEvent(new Event('statechange')); };
      // AudioContext που μένει «interrupted» μετά την κλήση και περνάει σε «running» μόνο με resume()
      class FakeAC extends EventTarget { constructor() { super(); this.state = 'running'; window.__ac = this; }
        resume() { if (navigator.audioSession.state !== 'interrupted') { this.state = 'running'; this.dispatchEvent(new Event('statechange')); return Promise.resolve(); } return Promise.reject(new Error('x')); }
        createBuffer() { return { getChannelData: () => new Float32Array(10) }; } createBufferSource() { return { connect() {}, start() {}, stop() {} }; } get sampleRate() { return 10; } get destination() { return {}; } }
      window.AudioContext = FakeAC; window.webkitAudioContext = FakeAC;
      window.__callAC = () => { window.__ac.state = 'interrupted'; window.__ac.dispatchEvent(new Event('statechange')); };
    });
    await p.click('#btnNavNext'); await p.waitForTimeout(2000);
    await p.evaluate(() => { window.__call(true); window.__callAC(); });
    const n0 = await p.evaluate(() => window.__said.length);
    await p.ctx.setGeolocation({ latitude: 35.3360, longitude: 25.1400 }); await p.waitForTimeout(1500);
    await p.ctx.setGeolocation({ latitude: 35.3340, longitude: 25.1370 }); await p.waitForTimeout(1500);
    const inCall = await p.evaluate(() => ({ n: window.__said.length, c: window.__cancels }));
    expect(inCall.n === n0, 'μίλησε μέσα στην κλήση: ' + JSON.stringify(await p.evaluate(() => window.__said.slice(-3))));
    expect(inCall.c >= 1, 'δεν σταμάτησε τη φωνή όταν μπήκε η κλήση');
    // όπως στο iPhone: μετά την κλήση ο ήχος μένει «interrupted» ώσπου η σελίδα να τον ξαναζητήσει (resume)
    await p.evaluate(() => { const as = navigator.audioSession; as.state = 'inactive'; });
    await p.evaluate(() => { window.__resumed = false; });
    await p.waitForTimeout(4000); // χωρίς κανένα πάτημα: πρέπει να το καταλάβει μόνο του
    const after = await p.evaluate(() => window.__said.slice(-1)[0] || '');
    expect(/^Σε \d+/.test(after), 'μετά την κλήση δεν είπε την τρέχουσα οδηγία: ' + after);
    return p;
  });

  await test('Βίντεο εγγραφής οθόνης: γίνεται καθαρά καρέ που καλύπτουν όλη τη λίστα και διαβάζονται σαν screenshots', async () => {
    const p = await page({ stops: [], route: null, settings: settings() });
    const r = await p.evaluate(async () => {
      // εικονικό βίντεο: λίστα 24 καρτών που κυλάει με παύσεις
      const W = 390, Hs = 844, TOPB = 120, BOTB = 84, CARD = 170, N = 24, view = Hs - TOPB - BOTB, maxOff = N * CARD - view;
      const c = document.createElement('canvas'); c.width = W; c.height = Hs; const x = c.getContext('2d');
      const plan = [[0.8, 0], [1.5, 400], [0.5, 0], [1, 900], [0.5, 0], [3, 450], [1, 0]];
      const offAt = (t) => { let o = 0, tt = 0; for (const [d, v] of plan) { o = Math.min(maxOff, o + v * Math.min(d, Math.max(0, t - tt))); tt += d; } return o; };
      const total = plan.reduce((s2, a2) => s2 + a2[0], 0);
      const draw = (off) => {
        x.fillStyle = '#f2f2f2'; x.fillRect(0, 0, W, Hs);
        for (let i = 0; i < N; i++) { const y = TOPB + i * CARD - off; if (y > Hs || y + CARD < 0) continue;
          x.fillStyle = '#fff'; x.fillRect(12, y + 8, W - 24, CARD - 16); x.fillStyle = `hsl(${(i * 47) % 360},60%,45%)`; x.fillRect(24, y + 20, 40, 40);
          x.fillStyle = '#111'; x.font = 'bold 22px sans-serif'; x.fillText('Κάρτα ' + (i + 1) + ' Οδός ' + (i * 7 % 50), 76, y + 48);
          x.font = '16px sans-serif'; x.fillText('Πελάτης ' + i + ' · 69' + (10000000 + i * 1234567 % 9999999), 24, y + 90); }
        x.fillStyle = '#1e40af'; x.fillRect(0, 0, W, TOPB); x.fillStyle = '#ddd'; x.fillRect(0, Hs - BOTB, W, BOTB);
      };
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 4e6 });
      const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
      const t0 = performance.now(); draw(0); rec.start();
      await new Promise((res) => { const tick = () => { const t = (performance.now() - t0) / 1000; draw(offAt(t)); if (t < total) requestAnimationFrame(tick); else res(); }; tick(); });
      rec.stop(); await new Promise((res) => (rec.onstop = res));
      const file = new File([new Blob(chunks, { type: 'video/webm' })], 'ScreenRecording.webm', { type: 'video/webm' });
      // η ανάγνωση κειμένου εδώ είναι ψεύτικη: μετράμε τι εικόνες της δίνονται
      window.__frames = [];
      RootingOCR.recognize = async (f) => { window.__frames.push({ type: f.type, size: f.size }); return { text: '', ambig: [] }; };
      const dt = new DataTransfer(); dt.items.add(file);
      const inp = document.getElementById('videoInput'); inp.files = dt.files; inp.dispatchEvent(new Event('change'));
      return true;
    });
    await p.waitForFunction(() => document.getElementById('modalTitle') && /Δεν βρέθηκαν/.test(document.getElementById('modalTitle').textContent), null, { timeout: 90000 });
    const fr = await p.evaluate(() => window.__frames);
    expect(fr.length >= 6 && fr.length <= 30, 'λάθος πλήθος καρέ: ' + fr.length);
    expect(fr.every((f) => f.type === 'image/jpeg' && f.size > 5000), 'τα καρέ δεν είναι εικόνες: ' + JSON.stringify(fr.slice(0, 3)));
    return p;
  });

  await test('Οδηγός ρύθμισης: ανοίγει μόνος του σε νέο χρήστη, θυμάται το βήμα μετά από κλείσιμο, ξαναβρίσκεται στο ☰', async () => {
    const p = await page({ stops: [], route: null, settings: { navApp: 'inapp' } });
    await p.waitForSelector('#gNext', { timeout: 8000 });
    expect(/Βήμα 1/.test(await p.textContent('#modalBody')), 'δεν ξεκίνησε από το βήμα 1');
    await p.click('#gNext'); await p.click('#gNext'); await p.waitForTimeout(200);
    const t1 = await p.textContent('#modalTitle');
    // «κλείνει» την εφαρμογή (π.χ. για να πάει στη Google) και την ξανανοίγει
    await p.reload(); await p.waitForSelector('#gNext', { timeout: 8000 });
    expect(await p.textContent('#modalTitle') === t1 && /Βήμα 3/.test(await p.textContent('#modalBody')), 'δεν συνέχισε από το ίδιο βήμα: ' + await p.textContent('#modalTitle'));
    // τσεκάρει υπηρεσίες· μένουν τσεκαρισμένες
    while (!(await p.$('[data-api]'))) await p.click('#gNext');
    await p.check('[data-api="vision.googleapis.com"]');
    await p.reload(); await p.waitForSelector('[data-api]', { timeout: 8000 });
    expect(await p.isChecked('[data-api="vision.googleapis.com"]'), 'χάθηκε το τσεκάρισμα');
    // τελευταίο βήμα: λάθος κλειδί δεν γίνεται δεκτό
    while (!(await p.$('#gSave'))) await p.click('#gNext');
    await p.fill('#gKey', 'λάθος'); await p.click('#gSave');
    expect(/δεν μοιάζει/.test(await p.textContent('#gInfo')), 'δέχτηκε λάθος κλειδί');
    // «αργότερα»: κλείνει και δεν ξαναβγαίνει μόνος του, αλλά υπάρχει στο ☰
    await p.click('#gSkip'); await p.reload(); await p.waitForTimeout(1500);
    expect(!(await p.$('#gNext')) && !(await p.$('#gSave')), 'ξαναβγήκε ενώ πάτησε «αργότερα»');
    await p.click('#btnMenu'); await p.click('#btnGuide'); await p.waitForSelector('.guide-prog', { timeout: 3000 });
    return p;
  });

  await test('Αντίγραφο ασφαλείας: υπενθύμιση μετά από μια εβδομάδα, όχι με εκκρεμείς στάσεις, «Αργότερα» την αναβάλλει', async () => {
    const old = Date.now() - 8 * 86400000;
    const geo = {}; for (let i = 0; i < 12; i++) geo['dokimastiki ' + i] = { lat: 35.33, lng: 25.13, label: 'Δοκιμαστική ' + i };
    // με εκκρεμείς στάσεις: δεν ενοχλεί
    let p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings({ lastBackup: old }) });
    await p.evaluate((g) => localStorage.setItem('rooting.geo', JSON.stringify(g)), geo); await p.reload(); await p.waitForTimeout(3500);
    expect(!(await p.$('#bkNow')), 'εμφανίστηκε στη μέση του δρομολογίου');
    await p.ctx.close();
    // χωρίς εκκρεμείς στάσεις: εμφανίζεται
    p = await page({ stops: [], route: null, settings: settings({ lastBackup: old }) });
    await p.evaluate((g) => localStorage.setItem('rooting.geo', JSON.stringify(g)), geo); await p.reload();
    await p.waitForSelector('#bkNow', { timeout: 6000 });
    expect(/8 μέρες/.test(await p.textContent('#modalBody')) && /12 διευθύνσεων/.test(await p.textContent('#modalBody')), 'λάθος κείμενο: ' + await p.textContent('#modalBody'));
    await p.click('#bkLater'); await p.reload(); await p.waitForTimeout(3500);
    expect(!(await p.$('#bkNow')), 'ξαναβγήκε αμέσως μετά το «Αργότερα»');
    return p;
  });

  await test('Πλοήγηση: «Λάθος στίγμα; Βάλ’ το εδώ» μεταφέρει τη στάση εκεί που είσαι και το θυμάται', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    // στέκεσαι 300 μ μακριά από το (λάθος) στίγμα της στάσης a
    await p.ctx.setGeolocation({ latitude: 35.3342, longitude: 25.1338 }); await p.waitForTimeout(800);
    await p.click('#navMore'); await p.click('#navHere');
    await p.waitForSelector('#hereOk', { timeout: 8000 }).catch(async () => { throw new Error('δεν άνοιξε η επιβεβαίωση · toast: ' + await p.textContent('#toast').catch(() => '') + ' · modal: ' + await p.evaluate(() => document.getElementById('modalTitle').textContent)); });
    expect(/Μετακινείται ~3\d\d μ/.test(await p.textContent('#modalBody')), 'δεν δείχνει πόσο μετακινείται: ' + await p.textContent('#modalBody'));
    await p.click('#hereOk'); await p.waitForTimeout(2500);
    const st = await stored(p);
    const a = st.stops.find((x) => x.id === 'a');
    expect(Math.abs(a.lat - 35.3342) < 1e-6 && Math.abs(a.lng - 25.1338) < 1e-6, 'η στάση δεν μετακινήθηκε: ' + a.lat + ',' + a.lng);
    const geo = await p.evaluate(() => JSON.parse(localStorage.getItem('rooting.geo') || '{}'));
    expect(Object.values(geo).some((g) => Math.abs(g.lat - 35.3342) < 1e-6 && g.fixed), 'δεν το θυμάται (μνήμη διευθύνσεων)');
    expect(await p.evaluate(() => RootingNav.arrived()), 'δεν έδειξε «Έφτασες» στο νέο σημείο');
    return p;
  });

  await test('Στάση με 2 πελάτες: αποτυχία μόνο για τον έναν (λίστα/αναφορά), και «Κάποιος δεν παρέλαβε» μετά το ✓', async () => {
    const two = (id, lat, lng) => mk(id, lat, lng, { pkgs: 5, people: [{ name: 'Πελάτης Α', phone: '6900000011', pkgs: 4 }, { name: 'Πελάτης Β', phone: '6900000012', pkgs: 1 }] });
    const st = [two('a', 35.3315, 25.1338), mk('b', 35.3246, 25.1227), two('c', 35.3350, 25.1150)];
    const p = await page({ stops: st, route: ROUTE(['a', 'b', 'c']), settings: settings() });
    // 1) Αποτυχία από την κάρτα «Επόμενη»: ρωτάει ποιος
    await p.click('#btnFailNext'); await p.waitForSelector('.who-row', { timeout: 3000 });
    await p.check('.who-row input[data-i="1"]'); await p.click('#wpOk');
    await p.waitForSelector('#reasonBar:not(.hidden)', { timeout: 3000 }); await p.click('#reasonBar [data-r="Απών"]'); await p.waitForTimeout(200);
    let a = (await stored(p)).stops.find((x) => x.id === 'a');
    expect(a.done && a.partial && !a.failed && a.people[1].failed && !a.people[0].failed && a.failReason === 'Απών', 'λάθος κατάσταση: ' + JSON.stringify(a));
    const row = await p.evaluate(() => [...document.querySelectorAll('#doneList li, #done li, .stop-row')].map((l) => l.textContent).find((t) => /Πελάτης Β/.test(t) && /Απών/.test(t)) || '');
    expect(/✗ Πελάτης Β/.test(row) && /✓ Πελάτης Α/.test(row), 'η λίστα δεν δείχνει ποιος απέτυχε: ' + row);
    // αναφορά: 4 δέματα παραδόθηκαν, 1 απέτυχε
    const rep = await p.evaluate(() => { const r = document.getElementById('btnReport'); r.click(); return document.getElementById('modalBody').textContent; });
    expect(/4 δέματα/.test(rep) && /1 δέματα|1 δέμα/.test(rep), 'αναφορά: ' + rep.slice(0, 200));
    await p.evaluate(() => document.querySelector('#modal [data-close]').click());
    // 2) ✓ στη στάση c και μετά «Κάποιος δεν παρέλαβε»
    await p.click('#btnDoneNext'); await p.click('#btnDoneNext').catch(() => {});
    await p.waitForSelector('#toast .toast-btn', { timeout: 3000 });
    const tb = await p.textContent('#toast');
    expect(/Παραδόθηκαν και οι 2/.test(tb), 'μήνυμα: ' + tb);
    await p.click('#toast .toast-btn'); await p.waitForSelector('.who-row', { timeout: 3000 });
    await p.check('.who-row input[data-i="0"]'); await p.click('#wpOk'); await p.waitForTimeout(300);
    const c = (await stored(p)).stops.find((x) => x.id === 'c');
    expect(c.partial && c.people[0].failed && !c.people[1].failed, 'η «Αλλαγή» μετά το ✓ δεν δούλεψε: ' + JSON.stringify(c));
    return p;
  });

  await test('Πλοήγηση: ✗ σε στάση με 2 πελάτες ρωτάει ποιος και μετά πάει στην επόμενη', async () => {
    const two = (id, lat, lng) => mk(id, lat, lng, { pkgs: 2, people: [{ name: 'Πελάτης Α', phone: '6900000011', pkgs: 1 }, { name: 'Πελάτης Β', phone: '6900000012', pkgs: 1 }] });
    const p = await page({ stops: [two('a', 35.3315, 25.1338), mk('b', 35.3246, 25.1227)], route: ROUTE(['a', 'b']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    await p.click('#navFailMan'); await p.waitForSelector('.who-row', { timeout: 3000 });
    expect(/Στάση a/.test(await p.textContent('#navDest')), 'πήγε στην επόμενη πριν απαντήσει');
    await p.check('.who-row input[data-i="0"]'); await p.click('#wpOk'); await p.waitForTimeout(1500);
    expect(/Στάση b/.test(await p.textContent('#navDest')), 'δεν πήγε στην επόμενη στάση');
    const a = (await stored(p)).stops.find((x) => x.id === 'a');
    expect(a.partial && a.people[0].failed, 'δεν σώθηκε η μερική: ' + JSON.stringify(a));
    return p;
  });

  await test('Πλοήγηση: αν περάσεις τη διεύθυνση χωρίς ✓, το ζουμ φεύγει και σε ακολουθεί, και στην επιστροφή ξαναφτάνεις', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(2000);
    await p.ctx.setGeolocation({ latitude: 35.33152, longitude: 25.13382 }); await p.waitForTimeout(2200);
    expect(await p.evaluate(() => RootingNav.arrived()), 'δεν έφτασε');
    // ένα «πέταγμα» του GPS 25 μ μακριά (σταματημένος): ΔΕΝ φεύγει από την άφιξη
    await p.ctx.setGeolocation({ latitude: 35.33128, longitude: 25.13380 }); await p.waitForTimeout(1200);
    await p.ctx.setGeolocation({ latitude: 35.33151, longitude: 25.13381 }); await p.waitForTimeout(1200);
    expect(await p.evaluate(() => RootingNav.arrived()), 'έφυγε από την άφιξη με ένα μόνο λάθος στίγμα');
    // την πέρασε: 22 μ και 30 μ πιο κάτω → φεύγει από το ζουμ ήδη από τα ~20–30 μ
    await p.ctx.setGeolocation({ latitude: 35.33130, longitude: 25.13381 }); await p.waitForTimeout(1200);
    await p.ctx.setGeolocation({ latitude: 35.33123, longitude: 25.13380 }); await p.waitForTimeout(2500);
    expect(!(await p.evaluate(() => RootingNav.arrived())), 'έμεινε «κολλημένο» στην άφιξη (30 μ μετά τη στάση)');
    expect(!/Έφτασες/.test(await p.textContent('#navText')), 'το πάνω μήνυμα έμεινε «Έφτασες»');
    expect(!(await p.$eval('.nav-btns', (e) => e.classList.contains('arrived'))), 'το ✓ πάλλεται ακόμα');
    expect(/Στάση a/.test(await p.textContent('#navDest')), 'άλλαξε προορισμό');
    // γύρισε πίσω
    await p.ctx.setGeolocation({ latitude: 35.33152, longitude: 25.13382 }); await p.waitForTimeout(2500);
    expect(await p.evaluate(() => RootingNav.arrived()), 'δεν ξαναέφτασε μετά τον κύκλο');
    return p;
  });

  await test('Πλοήγηση: πλευρά του δρόμου, όνομα δρόμου και «η επόμενη είναι πολύ κοντά»', async () => {
    // στάση b μόλις 60 μ από την a
    const st = [mk('a', 35.3315, 25.1338), mk('b', 35.33195, 25.13405), mk('c', 35.3350, 25.1150)];
    const p = await page({ stops: st, route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(2000);
    const near = await p.textContent('#navNear');
    expect(/πολύ κοντά/.test(near) && /Στάση b/.test(near) && !(await p.$eval('#navNear', (e) => e.classList.contains('hidden'))), 'δεν φαίνεται ότι η επόμενη είναι κοντά: ' + near);
    expect(!/Στάση c/.test(near), 'έβαλε και μακρινή στάση στις «κοντά»');
    // όνομα δρόμου: η διαδρομή (ψεύτικη) ξεκινά στη «Δοκιμαστική» → μετά τη στροφή «Φανταστική»
    const road = await p.evaluate(() => { const e = document.getElementById('navRoad'); return e.classList.contains('hidden') ? '' : e.textContent; });
    expect(/Δοκιμαστική|Φανταστική/.test(road), 'δεν φαίνεται ο δρόμος: «' + road + '»');
    return p;
  });

  await test('Πλοήγηση: μετά το ✓ η νέα διαδρομή ζητιέται με την κατεύθυνση που κοιτάει το αυτοκίνητο', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    const urls = [];
    p.on('request', (r) => { if (/osrm.*\/route\//.test(r.url())) urls.push(r.url()); });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    await p.evaluate(() => RootingNav._setLastHeading(275)); // οδηγούσες προς τα δυτικά
    await p.click('#navDoneMan'); await p.waitForTimeout(1800);
    const last = urls[urls.length - 1] || '';
    expect(/bearings=275,60/.test(last), 'η διαδρομή ζητήθηκε χωρίς κατεύθυνση: ' + last.slice(-60));
    return p;
  });

  for (const dev of ['iPhone 13', 'iPhone SE']) await test('Πλοήγηση: το στίγμα μου φαίνεται πάντα, όσα στοιχεία κι αν έχει η στάση (' + dev + ')', async () => {
    const st = [mk('z', 35.3300, 25.1330, { done: true, doneAt: Date.now() }),
      mk('a', 35.3315, 25.1338, { orig: 'Λεωφόρος Δοκιμαστικής Διαδρομής 123, Γάζι Ηράκλειο Κρήτης 71414', note: '11 πακέτα για παραλαβή', phone: '6900000001', people: [{ name: 'Demo Store (ΔΟΚΙΜΑΚΗΣ ΔΟΚΙΜΑΣΤΙΚΟΣ ΔΟΚΙΜΙΟΣ)', phone: '6900000001', pkgs: 1 }] }),
      mk('b', 35.3316, 25.1339)];
    const p = await page({ stops: st, lastDone: { id: 'z', at: Date.now() }, route: ROUTE(['z', 'a', 'b']), settings: settings() }, dev);
    await p.click('#btnNavNext'); await p.waitForTimeout(1800);
    const look = () => p.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(); const me = q('.me-cone-icon'), y = me.top + me.height / 2;
      return { ok: y > q('.nav-top').bottom && y + 10 < q('.nav-bottom').top, y: Math.round(y), top: Math.round(q('.nav-top').bottom), panel: Math.round(q('.nav-bottom').top), h: innerHeight, btns: q('.nav-btns').bottom <= innerHeight }; });
    const small = await look();
    expect(small.ok && small.btns, 'κλειστό: κρυμμένο στίγμα ' + JSON.stringify(small));
    expect(small.panel > small.h * (dev === 'iPhone 13' ? 0.5 : 0.45), 'το κάτω μέρος πιάνει πάνω από τη μισή οθόνη ' + JSON.stringify(small));
    expect(!(await p.isVisible('#navHere')), 'τα επιπλέον φαίνονται στην οδήγηση');
    await p.click('#navMore'); await p.waitForTimeout(500);
    expect(await p.isVisible('#navHere') && await p.isVisible('#navNear') && await p.isVisible('#navUndo [data-undo-last]'), 'δεν άνοιξαν τα επιπλέον');
    const big = await look();
    expect(big.btns && big.panel >= big.top, 'ανοιχτό: τα κουμπιά ή η οδηγία κρύφτηκαν ' + JSON.stringify(big));
    if (dev === 'iPhone 13') expect(big.ok, 'ανοιχτό: κρυμμένο στίγμα ' + JSON.stringify(big));
    await p.click('#navMore'); await p.waitForTimeout(400);
    expect((await look()).ok, 'μετά το κλείσιμο το στίγμα χάθηκε');
    return p;
  });

  await test('Πλοήγηση: δρόμος με πολλά ονόματα — μικρή κάρτα, και το στίγμα φαίνεται με ανοιχτό το κάτω μέρος', async () => {
    const p = await page({ stops: STOPS().map((x) => Object.assign(x, { note: '1 πακέτο για παραλαβή', people: [{ name: 'Demo Store (ΔΟΚΙΜΑΚΗΣ)', phone: '6900000001', pkgs: 1 }] })), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    const tidy = await p.evaluate(() => ['Στρίψτε αριστερά προς Παλαιά ΕΟ Δοκιμής/Παλαιά Εθνική Οδός 90/Παλαια Εθνική Οδ. Δοκιμής - Τεστ', 'Στρίψτε δεξιά στην Δοκιμής/ΕΟ90 προς Τεστ', 'Στρίψε δεξιά στην Δοκιμής'].map(RootingNav._tidy));
    expect(JSON.stringify(tidy) === JSON.stringify(['Στρίψτε αριστερά προς Παλαιά ΕΟ Δοκιμής', 'Στρίψτε δεξιά στην Δοκιμής προς Τεστ', 'Στρίψε δεξιά στην Δοκιμής']), 'λάθος σύντμηση: ' + tidy.join(' | '));
    // το χειρότερο: τεράστιο κείμενο στην κάρτα
    const long = 'Στρίψτε αριστερά προς Παλαιά Εθνική Οδός Δοκιμής Δοκιμαστικής Διαδρομής και μετά ξανά στην ίδια Παλαιά Εθνική Οδός Δοκιμής Δοκιμαστικής';
    await p.click('#navMore');
    await p.evaluate((x) => { document.getElementById('navText').textContent = x; document.getElementById('navThen').textContent = 'Μετά: ' + x; }, long); await p.waitForTimeout(400);
    const r = await p.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), m = q('.me-cone-icon'); return { y: m.top + m.height / 2, top: q('.nav-top').bottom, bot: q('.nav-bottom').top, h: innerHeight }; });
    expect(r.top < r.h * 0.25 && r.y > r.top + 12 && r.y < r.bot - 12, 'κρύφτηκε: ' + JSON.stringify(r));
    return p;
  });

  await test('Πλοήγηση στο πλάι: ο χάρτης δεν κρύβεται από τη στήλη και τα κουμπιά χωράνε', async () => {
    const p = await page({ stops: STOPS().map((x) => Object.assign(x, { note: '11 πακέτα για παραλαβή', people: [{ name: 'Demo Store (ΔΟΚΙΜΑΚΗΣ ΔΟΚΙΜΑΣΤΙΚΟΣ ΔΟΚΙΜΙΟΣ)', phone: '6900000001', pkgs: 1 }] })), route: ROUTE(['a', 'b', 'c']), settings: settings() }, 'iPhone SE landscape');
    await p.click('#btnNavNext'); await p.waitForTimeout(2000);
    const r = await p.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(); const m = q('#map'), nb = q('.nav-bottom'), bt = q('.nav-btns'); return { overlap: m.right > nb.left + 1, btns: bt.bottom <= innerHeight + 0.5 }; });
    expect(!r.overlap, 'ο χάρτης είναι κάτω από τη στήλη');
    expect(r.btns, 'τα κουμπιά βγαίνουν εκτός οθόνης');
    return p;
  });

  await test('Παρατεταμένο πάτημα: η καρτέλα μένει ανοιχτή όταν αφήνεις το δάχτυλο', async () => {
    const p = await page({ stops: [], route: null, settings: settings() });
    const box = await p.$eval('#map', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + 80, y: r.y + 150 }; });
    await p.mouse.click(box.x, box.y, { button: 'right' }); await p.waitForTimeout(100);
    await p.mouse.click(box.x, box.y); await p.waitForTimeout(300);
    expect(!!(await p.$('.map-popup')), 'η καρτέλα έκλεισε μόλις άφησες το δάχτυλο');
    return p;
  });

  await test('Καρτέλα στάσης στον χάρτη κλείνει όταν ξεκινάς πλοήγηση', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.evaluate(() => document.querySelector('.pin-next').click()); await p.waitForTimeout(300);
    expect(!!(await p.$('.map-popup')), 'η καρτέλα δεν άνοιξε');
    await p.click('#btnNavNext'); await p.waitForTimeout(1500);
    expect(!(await p.$('.map-popup')), 'η καρτέλα έμεινε ανοιχτή');
    return p;
  });

  await test('Βελτιστοποίηση: «Πρώτα» και «Τελευταία» τηρούνται', async () => {
    const st = STOPS(); st[2].prio = 'first'; st[0].prio = 'last';
    const p = await page({ stops: st, route: null, settings: settings() });
    await p.click('#btnOptimize'); await p.waitForTimeout(300); await idle(p); await p.waitForTimeout(300);
    const o = (await stored(p)).route.order;
    expect(o[0] === 'c' && o[o.length - 1] === 'a', 'λάθος σειρά: ' + o.join(','));
    return p;
  });

  await test('Αναζήτηση στα ολοκληρωμένα: τα πρώτα γράμματα φιλτράρουν παραδομένα και αποτυχημένα', async () => {
    const st = [mk('a', 35.33, 25.13, { done: true, label: 'Κνωσού 45', orig: 'Κνωσού 45' }), mk('b', 35.33, 25.13, { done: true, failed: true, label: 'Ικάρου 50', orig: 'Ικάρου 50' }), mk('c', 35.33, 25.13, { done: true, label: 'Λεωφόρος Κνωσού 172', orig: 'Λεωφόρος Κνωσού 172' })];
    const p = await page({ stops: st, route: null, settings: settings() });
    await p.fill('#doneSearch', 'κνω'); await p.waitForTimeout(150);
    const vis = await p.$$eval('#doneStops > li:not(.hidden), #failStops > li:not(.hidden)', (a) => a.length);
    expect(vis === 2, 'βρέθηκαν ' + vis + ' αντί για 2');
    return p;
  });

  await test('Αλλαγή σειράς με σύρσιμο από τη λαβή (με και χωρίς δρομολόγιο), η στάση δεν ανοίγει', async () => {
    const st = [mk('a', 35.33, 25.13), mk('b', 35.331, 25.131), mk('c', 35.332, 25.132), mk('d', 35.333, 25.133)];
    st[0].done = true;
    const p = await page({ stops: st, route: ROUTE(['a', 'b', 'c', 'd']), settings: settings() });
    await p.evaluate(() => { document.getElementById('sheet') && document.getElementById('stops').scrollIntoView(); });
    await p.waitForTimeout(400);
    expect(!(await p.$('#mUp')), 'έμειναν τα κουμπιά Πάνω/Κάτω');
    const h = await p.$$eval('#stops .drag-h', (a) => a.map((x) => { const r = x.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    expect(h.length === 3, 'βρέθηκαν ' + h.length + ' λαβές αντί για 3');
    // σύρε την τελευταία (d) στην κορυφή
    await p.mouse.move(h[2].x, h[2].y); await p.mouse.down();
    for (let k = 1; k <= 12; k++) { await p.mouse.move(h[2].x, h[2].y + (h[0].y - h[2].y - 10) * k / 12); await p.waitForTimeout(30); }
    await p.mouse.up(); await p.waitForTimeout(400);
    const o = (await stored(p)).route.order;
    expect(o.join('') === 'adbc', 'λάθος σειρά: ' + o.join(''));
    expect((await stored(p)).stops.find((x) => x.id === 'd').pin === 1, 'δεν κλείδωσε η θέση');
    expect((await p.$eval('#modal', (e) => e.classList.contains('hidden'))), 'άνοιξε η στάση μετά το σύρσιμο');
    return p;
  });

  for (const state of ['half', 'full']) await test('Σύρσιμο: στο κάτω άκρο η λίστα κυλάει μόνη της ως το τέλος και πίσω στην αρχή (' + state + ')', async () => {
    const st = Array.from({ length: 30 }, (_, i) => mk('s' + i, 35.30 + i * 0.001, 25.12));
    const p = await page({ stops: st, route: ROUTE(st.map((x) => x.id)), settings: settings() });
    for (let k = 0; k < (state === 'half' ? 1 : 2); k++) { await p.click('#sheetHandle'); await p.waitForTimeout(450); }
    if (state === 'half') await p.evaluate(() => { const l = document.getElementById('stops'); document.getElementById('sheetBody').scrollTop = l.offsetTop - 80; });
    else await p.evaluate(() => { document.getElementById('stops').scrollIntoView(); });
    await p.waitForTimeout(200);
    const grab = (id) => p.$eval(`#stops li[data-id="${id}"] .drag-h`, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    const vh = p.viewportSize().height;
    let [x, y] = await grab('s1');
    expect(y < vh - 60, 'η λαβή δεν φαίνεται στην αρχή: ' + y);
    // μία κίνηση κάτω, κρατάς ακίνητο στην άκρη — χωρίς να αφήσεις
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, vh - 25, { steps: 6 });
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForTimeout(5000);
    const vis = await p.evaluate(() => { const r = document.querySelector('.stop-row.dragging').getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
    expect(vis, 'η στάση έφυγε από το δάχτυλο');
    await p.mouse.up(); await p.waitForTimeout(500);
    let o = (await stored(p)).route.order;
    expect(o[29] === 's1', 'δεν έφτασε στο τέλος, μπήκε στη θέση ' + (o.indexOf('s1') + 1));
    [x, y] = await grab('s1'); const hit = await p.evaluate(([a, b]) => { const e = document.elementFromPoint(a, b); return e ? (e.closest('.drag-h') ? 'ok' : e.id || e.className) : 'εκτός'; }, [x, y]);
    expect(hit === 'ok', 'μετά το άφημα η στάση δεν πιάνεται: ' + hit + ' y=' + Math.round(y) + '/' + vh);
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, 90, { steps: 6 }); await p.waitForTimeout(5000); await p.mouse.up(); await p.waitForTimeout(400);
    o = (await stored(p)).route.order;
    expect(o[0] === 's1', 'δεν γύρισε στην αρχή, μπήκε στη θέση ' + (o.indexOf('s1') + 1));
    return p;
  });

  await test('Σειρά: ό,τι έσυρες κρατάει τη θέση του στο «Από εδώ», οι υπόλοιπες οργανώνονται, και «Κανονικά» το ελευθερώνει', async () => {
    // στη σειρά πάνω σε έναν δρόμο από το σημείο που είσαι (35.3387, 25.1442) προς τα δυτικά
    const st = ['d', 'n', 'b', 'x', 'a', 'c'].map((id) => mk(id, 35.3387, { n: 25.1435, a: 25.1400, b: 25.1360, c: 25.1320, d: 25.1280, x: 25.1240 }[id]));
    st[1].pin = 'end';  // την πιο κοντινή την άφησε στο τέλος — και μετά προστέθηκαν κι άλλες από κάτω
    st[3].pin = 1;      // η πιο μακρινή, 4η με το χέρι
    const p = await page({ stops: st, route: ROUTE(st.map((x) => x.id)), settings: settings() });
    const run = async () => { await p.evaluate(() => document.getElementById('btnReopt').click()); await p.waitForTimeout(300); await idle(p); await p.waitForTimeout(400); return (await stored(p)).route.order.join(''); };
    let o = await run();
    expect(o[5] === 'n' && o[3] === 'x', 'δεν κράτησε τις θέσεις: ' + o);
    expect(o === 'abcxdn', 'οι υπόλοιπες δεν οργανώθηκαν σωστά: ' + o);
    expect(await p.$$eval('#stops .pin-badge', (a) => a.length) === 2, 'δεν φαίνεται ποιες έβαλες εσύ');
    expect(await run() === o, 'με δεύτερο πάτημα άλλαξε');
    for (const id of ['n', 'x']) {
      await p.evaluate((i) => document.querySelector(`#stops li[data-id="${i}"] .stop`).click(), id); await p.waitForSelector('#mPinInfo');
      await p.click('#mPrio [data-p=""]'); await p.evaluate(() => document.querySelector('#modal [data-close]').click());
    }
    o = await run(); expect(o === 'nabcdx', 'δεν ελευθερώθηκαν: ' + o);
    return p;
  });

  await test('Σειρά: πρώτη πάει η πιο κοντινή, και το ωράριο καταστήματος δεν αλλάζει τη σειρά', async () => {
    const hm = (min) => { const d = new Date(Date.now() + min * 60000); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const order = async (win, stops) => {
      const shop = mk('p', 35.3260, 25.1250, { pickup: { name: 'Demo Store', window: win, pkgs: 3 } });
      const p = await page({ stops: stops || [shop, mk('a', 35.3375, 25.1430), mk('b', 35.3360, 25.1410), mk('c', 35.3300, 25.1320)], route: null, settings: settings({ serviceMin: 5 }) });
      await p.click('#btnOptimize'); await p.waitForTimeout(300); await idle(p); await p.waitForTimeout(300);
      const o = (await stored(p)).route.order.join(','), msg = await p.textContent('#toast');
      expect(!p.errs.length, 'σφάλμα: ' + p.errs[0]); await p.ctx.close();
      return { o, msg };
    };
    const soon = await order(`${hm(-60)}–${hm(6)}`), late = await order(`${hm(60)}–${hm(180)}`);
    expect(soon.o === 'a,b,c,p', 'το μαγαζί που κλείνει σε λίγο άλλαξε τη σειρά: ' + soon.o);
    expect(late.o === soon.o, 'το μαγαζί που ανοίγει αργότερα άλλαξε τη σειρά: ' + late.o);
    expect(!/ωράριο/.test(soon.msg), 'ακόμα προειδοποιεί για ωράριο: ' + soon.msg);
    // μία στάση κοντά ανατολικά, πολλές δυτικά: η κοντινή πρώτη
    const near = await order('', [mk('w1', 35.3387, 25.1300), mk('w2', 35.3387, 25.1200), mk('w3', 35.3387, 25.1100), mk('e', 35.3387, 25.1500)]);
    expect(near.o.startsWith('e,'), 'δεν πήγε πρώτα στην πιο κοντινή: ' + near.o);
  });

  await test('Αναφορά ημέρας: μετρά παραδομένα/αποτυχίες με λόγους και κείμενο για κοινοποίηση', async () => {
    const st = [mk('a', 35.33, 25.13, { done: true, doneAt: Date.now() - 3600e3, pkgs: 2 }), mk('b', 35.33, 25.13, { done: true, doneAt: Date.now() }),
      mk('c', 35.33, 25.13, { done: true, failed: true, failReason: 'Απών', doneAt: Date.now() - 600e3 }), mk('d', 35.33, 25.13)];
    const p = await page({ stops: st, route: null, settings: settings() });
    await p.click('#btnMenu'); await p.click('#btnReport'); await p.waitForSelector('.rep-tiles');
    const tiles = await p.$$eval('.rep-tile b', (a) => a.map((x) => x.textContent));
    expect(tiles.join(',') === '2,1,1', 'λάθος σύνολα: ' + tiles.join(','));
    expect(/Απών \(1\)/.test(await p.textContent('#modalBody')), 'λείπει ο λόγος αποτυχίας');
    expect(/3 δέματα/.test(await p.textContent('.rep-tile.ok')), 'λάθος δέματα');
    return p;
  });

  await test('Προσθήκη λίστας: δεύτερο πάτημα δεν προσθέτει ξανά, το «Ξαναδοκίμασε» ψάχνει μόνο όσες δεν βρέθηκαν', async () => {
    const p = await page({ stops: [], route: null, settings: settings() });
    await p.click('#btnPaste'); await p.waitForSelector('#bulk');
    await p.fill('#bulk', 'Δοκιμαστική 10, Ηράκλειο\nΔοκιμαστική 12, Ηράκλειο\nΑνύπαρκτη 99, Ηράκλειο');
    await p.click('#bulkGo'); await p.waitForSelector('#retryFailed', { timeout: 20000 });
    expect((await stored(p)).stops.length === 2, 'μπήκαν ' + (await stored(p)).stops.length + ' αντί για 2');
    expect(!(await p.isVisible('#bulkGo')), 'το κουμπί «Προσθήκη» έμεινε και μπορεί να ξαναπατηθεί');
    const searches = [];
    p.on('request', (r) => { if (/photon/.test(r.url())) searches.push(decodeURIComponent(r.url())); });
    await p.click('#retryFailed'); await p.waitForTimeout(2500);
    expect((await stored(p)).stops.length === 2, 'το «Ξαναδοκίμασε» πρόσθεσε διπλές');
    expect(searches.length > 0 && searches.every((u) => /Ανύπαρκτη/.test(u)), 'το «Ξαναδοκίμασε» έψαξε και άλλες διευθύνσεις');
    return p;
  });

  await test('Αλλαγή διεύθυνσης στάσης: νέα θέση, ίδιος πελάτης/δέματα/σειρά', async () => {
    const st = STOPS(); st[1].pkgs = 3; st[1].note = 'κουδούνι 2';
    const p = await page({ stops: st, route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.evaluate(() => document.getElementById('stops').scrollIntoView()); await p.waitForTimeout(300);
    await p.click('#stops li >> nth=1'); await p.waitForSelector('#mAddr'); await p.click('#mAddr');
    await p.waitForSelector('#pSearch'); await p.fill('#pSearch', 'Δοκιμαστική 10, Ηράκλειο');
    await p.waitForSelector('#pRes li', { timeout: 8000 }); await p.click('#pRes li >> nth=0'); await p.waitForTimeout(400);
    const s = await stored(p), b = s.stops.find((x) => x.id === 'b');
    expect(b.orig === 'Δοκιμαστική 10, Ηράκλειο' && Math.abs(b.lat - 35.33) < 1e-6, 'η διεύθυνση δεν άλλαξε: ' + b.orig);
    expect(b.pkgs === 3 && b.note === 'κουδούνι 2' && b.people[0].name === 'Πελάτης b', 'χάθηκαν στοιχεία του πελάτη');
    expect(s.route && s.route.order.join('') === 'abc', 'άλλαξε η σειρά');
    return p;
  });

  await test('Πληκτρολόγιο: το παράθυρο «Αλλαγή διεύθυνσης» ανεβαίνει πάνω από το πληκτρολόγιο', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    // ψεύτικο πληκτρολόγιο iPhone: το ορατό κομμάτι της οθόνης μικραίνει
    await p.evaluate(() => {
      const fake = new EventTarget(); fake.height = innerHeight; fake.offsetTop = 0;
      Object.defineProperty(window, '__vv', { value: fake });
    });
    await p.evaluate(() => document.getElementById('stops').scrollIntoView()); await p.waitForTimeout(300);
    await p.click('#stops li >> nth=0'); await p.waitForSelector('#mAddr'); await p.click('#mAddr'); await p.waitForSelector('#pSearch');
    const kbTop = await p.evaluate(() => innerHeight - 330);
    await p.evaluate((h) => {
      const vv = window.visualViewport;
      Object.defineProperty(vv, 'height', { configurable: true, get: () => h });
      vv.dispatchEvent(new Event('resize'));
    }, kbTop);
    await p.waitForTimeout(300);
    const r = await p.evaluate(() => { const i = document.getElementById('pSearch').getBoundingClientRect(), m = document.querySelector('.modal-sheet').getBoundingClientRect(), bd = document.querySelector('.modal-backdrop').getBoundingClientRect(); return { inpBottom: i.bottom, sheetBottom: m.bottom, bdTop: bd.top, bdBottom: bd.bottom, vh: innerHeight }; });
    expect(r.sheetBottom <= kbTop + 1 && r.sheetBottom >= kbTop - 30 && r.inpBottom <= kbTop, 'το παράθυρο δεν κάθεται ακριβώς πάνω από το πληκτρολόγιο: ' + JSON.stringify(r) + ' πληκτρολόγιο από ' + kbTop);
    expect(r.bdTop <= 0 && r.bdBottom >= r.vh - 1, 'το σκοτεινό φόντο δεν καλύπτει όλη την οθόνη (φαίνεται ο χάρτης από πίσω)');
    return p;
  });

  await test('Σημείωση διεύθυνσης: γράφεται στην πλοήγηση, φαίνεται παντού, και επιστρέφει την επόμενη μέρα', async () => {
    const at = (id, place, lat, lng) => mk(id, lat, lng, { label: place, orig: place });
    const p = await page({ stops: [at('a', 'Δοκιμαστική 10, Ηράκλειο 71201', 35.3315, 25.1338), at('b', 'Φανταστική 5, Ηράκλειο', 35.3246, 25.1227)], route: ROUTE(['a', 'b']), settings: settings() });
    await p.click('#btnNavNext'); await p.waitForTimeout(800);
    await p.click('#navMore'); await p.click('#navNoteAdd'); await p.fill('#pnText', 'πίσω πόρτα <2>'); await p.click('#pnOk');
    expect(/πίσω πόρτα <2>/.test(await p.textContent('#navNote')) && await p.evaluate(() => RootingNav.active()), 'δεν φαίνεται στην πλοήγηση');
    await p.click('#navNote'); expect(await p.inputValue('#pnText') === 'πίσω πόρτα <2>', 'το πάτημα στη σημείωση δεν την ανοίγει'); await p.click('#pnOk');
    await p.click('#navExit'); await p.waitForTimeout(300);
    expect(/πίσω πόρτα/.test(await p.textContent('#nextPlaceNote')), 'δεν φαίνεται στην «Επόμενη»');
    // επόμενη μέρα: νέες στάσεις. Ίδια διεύθυνση γραμμένη αλλιώς → ναι· ίδια οδός/αριθμός σε άλλη πόλη → όχι
    const next = [at('x', 'ΔΟΚΙΜΑΣΤΙΚΗ 10, Ηρακλειο', 35.3316, 25.1339), at('y', 'Δοκιμαστική 10, Μάλια', 35.2850, 25.4600), at('z', 'Δοκιμαστική 12, Ηράκλειο', 35.3315, 25.1338)];
    await p.evaluate((st) => { const s = JSON.parse(localStorage['rooting.v1']); s.stops = st; s.route = null; localStorage['rooting.v1'] = JSON.stringify(s); }, next);
    await p.reload(); await p.waitForTimeout(900);
    const rows = await p.$$eval('#stops li', (a) => Object.fromEntries(a.map((li) => [li.dataset.id, /πίσω πόρτα/.test(li.textContent)])));
    expect(rows.x && !rows.y && !rows.z, 'λάθος ταίριασμα: ' + JSON.stringify(rows));
    // σβήσιμο
    await p.evaluate(() => document.querySelector('#stops li[data-id="x"] .stop').click()); await p.waitForSelector('#mPlaceNote');
    await p.fill('#mPlaceNote', ''); await p.dispatchEvent('#mPlaceNote', 'change');
    expect(await p.evaluate(() => localStorage['rooting.notes']) === '{}', 'δεν σβήστηκε');
    return p;
  });

  await test('Γεμάτη μνήμη: ελευθερώνει χώρο και σώζει, κρατά τις διορθώσεις, και αλλιώς προειδοποιεί', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    await p.evaluate(() => { const g = { diorthosi1: { lat: 1, lng: 2, label: 'δ', t: 0, fixed: 1 } }; for (let i = 0; i < 400; i++) g['palia' + i] = { lat: 1, lng: 2, label: 'παλιά', t: i, fixed: 0 }; localStorage['rooting.geo'] = JSON.stringify(g); });
    await p.reload(); await p.waitForTimeout(900);
    // όριο λίγο πιο κάτω από όσο πιάνουν τώρα τα δεδομένα
    await p.evaluate(() => {
      const real = Storage.prototype.setItem, used = (skip) => Object.keys(localStorage).reduce((n, k) => n + (k === skip ? 0 : localStorage[k].length), 0);
      window.__cap = used() - 5000;
      Storage.prototype.setItem = function (k, v) { if (this === localStorage && used(k) + v.length > window.__cap) throw new DOMException('full', 'QuotaExceededError'); return real.call(this, k, v); };
    });
    await p.click('#btnDoneNext'); await p.waitForTimeout(200);
    expect((await stored(p)).stops.find((x) => x.id === 'a').done, 'η παράδοση δεν σώθηκε');
    const g = await p.evaluate(() => JSON.parse(localStorage['rooting.geo']));
    expect(g.diorthosi1 && !g.palia0 && g.palia399, 'δεν ελευθέρωσε σωστά');
    expect(!(await p.$('#saveWarn')), 'προειδοποίησε χωρίς λόγο');
    await p.evaluate(() => { window.__cap = 0; }); await p.click('#btnDoneNext');
    expect(/ΔΕΝ σώζονται/.test(await p.textContent('#saveWarn')), 'δεν προειδοποίησε');
    await p.evaluate(() => { window.__cap = 1e9; }); await p.click('#btnDoneNext');
    expect(!(await p.$('#saveWarn')) && (await stored(p)).stops.every((x) => x.done), 'δεν συνήλθε όταν άδειασε χώρος');
    return p;
  });

  await test('Ενημέρωση: αν χαθεί το σήμα στη μέση, η εφαρμογή ανοίγει κανονικά· με σήμα ενημερώνεται', async () => {
    let ver = null, down = false, cut = false, stale = 0;
    const srv = http.createServer((q, r) => {
      const u = q.url.split('?')[0];
      if (down || (cut && u.endsWith('/app.js'))) { q.socket.destroy(); return; }
      const f = path.join(ROOT, u === '/' ? 'index.html' : u); if (!fs.existsSync(f)) { r.writeHead(404); r.end(); return; }
      let d = fs.readFileSync(f);
      if (ver && /version\.json$|sw\.js$|\/app\.js$/.test(u) && !(u.endsWith('/app.js') && stale-- > 0)) d = String(d).replace(/("version": "|rooting-v|APP_VERSION = ')\d+/, '$1' + ver);
      r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(d);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + srv.address().port + '/', ctx = await browser.newContext({ ...devices['iPhone 13'] });
    try {
      const p = await ctx.newPage(); p.ctx = ctx; p.errs = [];
      await p.addInitScript((s) => { try { localStorage.setItem('rooting.v1', s); } catch (e) { /* ignore */ } }, JSON.stringify({ stops: STOPS(), route: null, settings: settings() }));
      const now = () => p.evaluate(async () => (await (await fetch('app.js')).text()).match(/APP_VERSION = '(\d+)'/)[1]);
      const check = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await p.goto(url); await p.waitForFunction(() => navigator.serviceWorker.controller); await p.waitForTimeout(500); const old = await now();
      ver = '999'; cut = true; await check(); await p.waitForTimeout(2500); down = true; // κόβεται στη μέση του κατεβάσματος
      await p.reload(); await p.waitForTimeout(600);
      expect(await p.isVisible('#btnOptimize') && await now() === old, 'δεν ανοίγει με την παλιά έκδοση');
      // ξανά σήμα, αλλά ο server δίνει την πρώτη φορά ακόμα το παλιό app.js
      down = cut = false; stale = 1; const loaded = p.waitForEvent('load', { timeout: 25000 }); await check(); await loaded; await p.waitForTimeout(800);
      expect(await now() === '999', 'δεν ενημερώθηκε: ' + await now());
      down = true; await p.reload(); await p.waitForTimeout(600);
      expect(await p.isVisible('#btnOptimize') && await now() === '999', 'η νέα έκδοση δεν ανοίγει χωρίς σήμα');
      return p;
    } finally { srv.close(); }
  });

  await test('Κακό σήμα: όταν ο server δεν απαντά ποτέ, η οθόνη ξεμπλοκάρει και βγάζει σειρά', async () => {
    const p = await page({ stops: STOPS(), route: null, settings: settings() });
    await p.ctx.route(/project-osrm/, () => {}); // αίτηση που μένει για πάντα στον αέρα
    const err = await p.evaluate(() => RootingGeo.fetchT('https://router.project-osrm.org/x', null, 300).then(() => 'απάντησε', (e) => e.name));
    expect(err === 'AbortError', 'το όριο χρόνου δεν δουλεύει: ' + err);
    await p.click('#btnOptimize'); await p.waitForTimeout(300); await idle(p); await p.waitForTimeout(300);
    const r = (await stored(p)).route;
    expect(r && r.order.length === 3 && r.approx, 'δεν έβγαλε σειρά');
    return p;
  });

  await test('Ενημέρωση: περιμένει να τελειώσει η πλοήγηση ή το ανοιχτό παράθυρο, και μετά γίνεται', async () => {
    const p = await page({ stops: STOPS(), route: ROUTE(['a', 'b', 'c']), settings: settings() });
    let loads = 0; p.on('load', () => loads++);
    await p.ctx.route(/version\.json/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"version":"999"}' }));
    const back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // γύρισες στην εφαρμογή
    await p.click('#btnNavNext'); await p.waitForTimeout(600); await back(); await p.waitForTimeout(1500);
    expect(!loads && await p.evaluate(() => RootingNav.active()), 'έκλεισε την πλοήγηση');
    await p.click('#navExit'); await p.evaluate(() => document.querySelector('#stops li .stop').click()); await p.waitForSelector('#mPlaceNote');
    await back(); await p.waitForTimeout(1500); expect(!loads, 'ανανέωσε με ανοιχτό παράθυρο');
    await p.evaluate(() => document.querySelector('#modal [data-close]').click()); await back(); await p.waitForTimeout(2000);
    expect(loads === 1, 'δεν ενημερώθηκε όταν ήταν ελεύθερη: ' + loads);
    return p;
  });

  // ---------- demo (?demo) ----------
  // ανοίγει το demo σε κινητό που έχει ήδη δεδομένα δουλειάς, και επιστρέφει τη σελίδα
  const REAL = { 'rooting.v1': JSON.stringify({ stops: STOPS(), route: null, settings: settings({ googleKey: 'ΚΛΕΙΔΙ-ΔΟΥΛΕΙΑΣ' }) }), 'rooting.geo': '{"dokimi":{"lat":1,"lng":2,"fixed":1}}', 'rooting.notes': '{"dokimi":[]}' };
  const demoPage = async () => {
    const p = await page(null);
    await p.evaluate((r) => { localStorage.clear(); sessionStorage.clear(); Object.entries(r).forEach(([k, v]) => localStorage.setItem(k, v)); }, REAL);
    p.reqs = []; p.on('request', (r) => p.reqs.push(r.url()));
    await p.goto(base + '/index.html?demo'); await p.waitForSelector('#demoCard [data-d="go"]');
    return p;
  };
  const demoState = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('rooting.demo.v1')));

  await test('Demo: δεν διαβάζει ούτε αλλάζει τα δεδομένα της δουλειάς, και δεν καλεί τη Google', async () => {
    const p = await demoPage();
    expect((await demoState(p)).stops.length === 12, 'δεν φόρτωσαν οι στάσεις του demo');
    await p.click('[data-d="go"]'); await p.click('#btnOptimize'); await idle(p); await p.waitForTimeout(500);
    expect((await demoState(p)).route.order.length === 12, 'δεν βγήκε σειρά');
    await p.click('#btnDoneNext'); await p.waitForTimeout(300);
    await p.reload(); await p.waitForSelector('#demoChip');
    expect((await demoState(p)).stops.filter((x) => x.done).length === 1, 'η ανανέωση έχασε την πρόοδο');
    const now = await p.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
    Object.keys(REAL).forEach((k) => expect(now[k] === REAL[k], 'άλλαξε το ' + k));
    expect(Object.keys(now).every((k) => k in REAL || k.startsWith('rooting.demo.')), 'έγραψε και αλλού: ' + Object.keys(now));
    expect(!JSON.stringify(await demoState(p)).includes('ΚΛΕΙΔΙ-ΔΟΥΛΕΙΑΣ'), 'πήρε το κλειδί της δουλειάς');
    expect(!p.reqs.some((u) => /googleapis|gstatic/.test(u)), 'κάλεσε τη Google');
    return p;
  });

  await test('Demo: χωρίς ?demo δεν φαίνεται πουθενά και η εφαρμογή ανοίγει τα κανονικά δεδομένα', async () => {
    const p = await page({ stops: STOPS(), route: null, settings: settings() });
    expect(!(await p.$('#demoChip')) && !(await p.evaluate(() => document.documentElement.classList.contains('demo'))), 'φαίνεται το demo');
    expect(await p.textContent('#stopCount') === '3', 'λάθος στάσεις');
    expect(await p.evaluate(() => !Object.keys(localStorage).some((k) => k.includes('demo'))), 'έγραψε κλειδιά demo');
    return p;
  });

  await test('Demo: εικονική οδήγηση ως την άφιξη, κλειστές κλήσεις, αλλαγή γλώσσας', async () => {
    const p = await demoPage();
    await p.click('[data-d="lang"]'); const en = await p.textContent('#demoCard'); await p.click('[data-d="lang"]');
    expect(en !== await p.textContent('#demoCard') && /demo/i.test(en), 'δεν άλλαξε γλώσσα');
    await p.click('[data-d="go"]'); await p.click('#btnOptimize'); await idle(p); await p.waitForTimeout(500);
    await p.click('#btnNavNext'); await p.waitForTimeout(1000); await p.click('#demoSpeed');
    const tel = await p.evaluate(() => { const a = document.createElement('a'); a.href = 'tel:6900000000'; document.body.appendChild(a); const e = new MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(e); return e.defaultPrevented; });
    expect(tel && !(await p.$eval('#demoMsg', (e) => e.classList.contains('hidden'))), 'η κλήση δεν μπλοκαρίστηκε');
    await p.waitForFunction(() => RootingNav.arrived(), null, { timeout: 60000 });
    return p;
  });

  await test('Demo: η σελίδα demo/ δείχνει κινητό στον υπολογιστή, και στο κινητό πάει κατευθείαν στην εφαρμογή', async () => {
    const p = await page(null);
    await p.goto(base + '/demo/index.html'); await p.waitForURL(/\?demo$/); await p.waitForSelector('#demoChip', { state: 'attached' });
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.goto(base + '/demo/index.html'); await p.frameLocator('iframe').locator('[data-d="go"]').click();
    expect(/\/demo\/index/.test(p.url()), 'ο υπολογιστής έφυγε από τη σελίδα');
    return p;
  });

  await test('Demo: τα δείγματα screenshot διαβάζονται στη συσκευή και γίνονται 5 στάσεις', async () => {
    const p = await demoPage();
    await p.click('[data-d="shot"]'); await p.waitForSelector('#foundGo', { timeout: 90000 });
    expect(/5 καρτέλες/.test((await p.textContent('#tallyTxt')).replace(/\s+/g, ' ')), 'διάβασε: ' + await p.textContent('#tallyTxt'));
    await p.click('#foundGo');
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('rooting.demo.v1')).stops.length === 17, null, { timeout: 15000 });
    expect(!p.reqs.some((u) => /photon|nominatim|googleapis/.test(u)), 'έψαξε διευθύνσεις στο internet');
    return p;
  });

  await test('Χειροκίνητη στάση: επιλογή είδους (παραλαβή με ωράριο)', async () => {
    const p = await page({ stops: [], route: null, settings: settings() });
    await p.fill('#search', 'Δοκιμαστική 10'); await p.waitForSelector('#suggestions li', { timeout: 8000 }); await p.click('#suggestions li');
    await p.waitForSelector('#stType'); await p.click('#stType [data-k="pickup"]');
    await p.fill('#stName', 'Demo Store'); await p.fill('#stPkgs', '5'); await p.fill('#stWin', '13:45–15:45'); await p.click('#stOk'); await p.waitForTimeout(300);
    const s = (await stored(p)).stops[0];
    expect(s && s.pickup && s.pickup.pkgs === 5 && s.pickup.window === '13:45–15:45', 'η παραλαβή δεν αποθηκεύτηκε σωστά');
    return p;
  });

  await browser.close(); server.close();
  console.log(`\n${passed} πέτυχαν, ${failed} απέτυχαν`);
  process.exit(failed ? 1 : 0);
})();
