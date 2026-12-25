/*
 * Λειτουργία demo:  .../?demo
 *
 * Για όποιον θέλει να δει την εφαρμογή χωρίς κλειδί Google και χωρίς να βρίσκεται στο Ηράκλειο.
 *  • ΟΛΑ τα στοιχεία είναι φανταστικά: ονόματα, τηλέφωνα, κωδικοί. Οι στάσεις είναι σε δημόσια σημεία της πόλης.
 *  • Δεν αγγίζει τα δεδομένα της κανονικής εφαρμογής: το app.js γράφει σε άλλα κλειδιά (rooting.demo.*) όταν υπάρχει ?demo.
 *  • Δεν ζητάει τοποθεσία: η θέση είναι εικονική και στην πλοήγηση «οδηγεί» πάνω στη διαδρομή.
 *  • Χωρίς ?demo αυτό το αρχείο δεν κάνει τίποτα.
 */
(function () {
  'use strict';
  if (!/[?&]demo\b/.test(location.search)) return;

  const STORE = 'rooting.demo.v1', GEO = 'rooting.demo.geo', SEEDED = 'rooting.demo.seeded';
  const START = { lat: 35.3375, lng: 25.1665 }; // κοντά στο αεροδρόμιο, για να είναι σύντομη η πρώτη διαδρομή

  // ---------- Φανταστικές στάσεις ----------
  function seedState() {
    const now = new Date(), hm = (h) => String(Math.min(23, Math.max(0, h))).padStart(2, '0') + ':00';
    const win = `${hm(now.getHours())} - ${now.getHours() >= 20 ? '23:59' : hm(now.getHours() + 4)}`;
    let n = 0;
    const stop = (place, lat, lng, name, extra) => {
      n++;
      const phone = '69000001' + String(n).padStart(2, '0'), label = place + ', Ηράκλειο';
      return Object.assign({ id: 'demo' + n, label, orig: label, lat, lng, note: '', phone, exact: true, done: false, pkgs: 1, people: [{ name, phone, pkgs: 1 }] }, extra || {});
    };
    const two = [{ name: 'Άννα Δοκιμάκη', phone: '6900000121', pkgs: 2 }, { name: 'Πέτρος Ψευτάκης', phone: '6900000122', pkgs: 1 }];
    const stops = [
      stop('Ανάκτορο Κνωσού', 35.2985, 25.1610, 'Νίκος Παραδειγματάκης'),
      stop('Πλατεία Ελευθερίας', 35.3384, 25.1368, '', { phone: two[0].phone, pkgs: 3, people: two }),
      stop('Παγκρήτιο Στάδιο', 35.3372, 25.1064, 'Ελένη Εικονική', { pkgs: 2, people: [{ name: 'Ελένη Εικονική', phone: '6900000103', pkgs: 2 }] }),
      stop('Λιοντάρια', 35.3391, 25.1331, 'Μαρία Υποθέτου', { note: 'Κουδούνι «Demo», 2ος όροφος' }),
      stop('Αερολιμένας Ηρακλείου', 35.3372, 25.1743, 'Κώστας Τεστάκης'),
      stop('Ιστορικό Μουσείο', 35.3411, 25.1296, 'Σοφία Πλασματάκη'),
      stop('Χανιώπορτα', 35.3367, 25.1236, '', { phone: '', pkgs: 12, hub: { kind: 'locker', name: 'Demo Locker' }, note: 'Επιστροφή: 1', people: [{ name: 'Demo Locker', phone: '', pkgs: 12 }] }),
      stop('Άγιος Μηνάς', 35.3364, 25.1298, 'Γιώργος Δειγματάκης'),
      stop('Πλατεία Κορνάρου', 35.3353, 25.1328, '', { pkgs: undefined, phone: '2810000009', pickup: { name: 'Demo Shop', window: win, pkgs: 4 }, note: '4 πακέτα για παραλαβή', people: [{ name: 'Demo Shop', phone: '2810000009', pkgs: 1 }] }),
      stop('Πάρκο Γεωργιάδη', 35.3369, 25.1372, 'Κατερίνα Φαντάκη'),
      stop('Τάφος Καζαντζάκη', 35.3312, 25.1337, 'Μανώλης Ανύπαρκτος'),
      stop('ΕΛ.ΜΕ.ΠΑ. (Εσταυρωμένος)', 35.3190, 25.1027, 'Δέσποινα Επινόητου')
    ];
    return { start: null, endMode: 'open', end: null, stops, route: null, lastPos: { lat: 35.3385, lng: 25.1330 },
      settings: { navApp: 'inapp', serviceMin: 3, guide: { done: true }, firstUse: Date.now() } };
  }
  // Οι διευθύνσεις στα δείγματα screenshot δεν υπάρχουν: τις «θυμάται» η μνήμη διευθύνσεων, σε δημόσια σημεία
  const SAMPLE_GEO = [
    ['Οδός Δοκιμής 12, Ηράκλειο 71202', 35.3428, 25.1330], ['Οδός Παραδείγματος 5, Ηράκλειο 71201', 35.3385, 25.1350],
    ['Οδός Φαντασίας 8, Ηράκλειο 71305', 35.3335, 25.1345], ['Οδός Επινόησης 21, Ηράκλειο 71306', 35.3318, 25.1270],
    ['Οδός Υπόθεσης 3, Ηράκλειο 71307', 35.3290, 25.1405]
  ];
  function seed() {
    localStorage.setItem(STORE, JSON.stringify(seedState()));
    localStorage.setItem(GEO, JSON.stringify(Object.fromEntries(SAMPLE_GEO.flatMap(([label, lat, lng]) => // και χωρίς ΤΚ, αν δεν διαβαστεί
      [label, label.replace(/ \d{5}$/, '')].map((q) => [window.RootingOCR.key(q), { lat, lng, label, t: Date.now(), fixed: 1 }])))));
    sessionStorage.setItem(SEEDED, '1');
  }
  // κάθε νέα επίσκεψη ξεκινά από την αρχή· μια απλή ανανέωση στην ίδια καρτέλα συνεχίζει
  try { if (!sessionStorage.getItem(SEEDED) || !localStorage.getItem(STORE)) seed(); } catch (e) { /* χωρίς αποθήκευση */ }

  // ---------- Εικονική θέση ----------
  const sim = { pos: { lat: START.lat, lng: START.lng }, heading: null, speed: 0, route: null, along: 0, fast: false, last: Date.now() };
  const fix = () => ({ coords: { latitude: sim.pos.lat, longitude: sim.pos.lng, accuracy: 5, heading: sim.heading, speed: sim.speed }, timestamp: Date.now() });
  const watchers = new Map();
  let nextWatch = 1;
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: {
    getCurrentPosition: (ok) => { setTimeout(() => ok(fix()), 0); },
    watchPosition: (ok) => { const id = nextWatch++; watchers.set(id, ok); setTimeout(() => { if (watchers.has(id)) ok(fix()); }, 0); return id; },
    clearWatch: (id) => { watchers.delete(id); }
  } });
  function bearing(a, b) {
    const r = Math.PI / 180, y = Math.sin((b.lng - a.lng) * r) * Math.cos(b.lat * r);
    const x = Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos((b.lng - a.lng) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function drive() {
    const now = Date.now(), dt = Math.min(2, (now - sim.last) / 1000);
    sim.last = now;
    const nav = window.RootingNav, route = nav && nav.active() ? nav.route() : null;
    if (route !== sim.route) { sim.route = route; sim.along = 0; }
    if (!route || nav.arrived()) { sim.speed = 0; } else {
      const total = route.cum[route.cum.length - 1], v = sim.fast ? 36 : 12; // μέτρα/δευτερόλεπτο
      sim.along = Math.min(total, sim.along + v * dt);
      sim.speed = sim.along < total ? v : 0;
      let i = 0;
      while (i < route.cum.length - 2 && route.cum[i + 1] < sim.along) i++;
      const a = route.pts[i], b = route.pts[i + 1], len = route.cum[i + 1] - route.cum[i], t = len ? Math.min(1, (sim.along - route.cum[i]) / len) : 0;
      sim.pos = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
      if (len) sim.heading = bearing(a, b);
    }
    watchers.forEach((cb) => cb(fix()));
  }
  setInterval(drive, 1000);

  // ---------- Κλήσεις και εξωτερικές εφαρμογές: κλειστές στο demo ----------
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href]');
    if (!a || /^(https?:|#|blob:)/.test(a.getAttribute('href'))) return;
    e.preventDefault(); e.stopPropagation();
    say(T().noCall);
  }, true);

  // ---------- Κείμενα ----------
  const TXT = {
    el: { chip: 'Demo · φανταστικά δεδομένα', title: 'Αυτό είναι ένα demo', intro: 'Το Rooting βοηθάει έναν κούριερ να παραδίδει δεκάδες δέματα τη μέρα με τη γρηγορότερη σειρά. Όλα τα ονόματα, τα τηλέφωνα και οι κωδικοί εδώ είναι φανταστικά.',
      steps: ['<b>Βελτιστοποίηση διαδρομής</b>: βρίσκει τη σειρά με πραγματικούς χρόνους οδήγησης.', '<b>Πλοήγηση</b>: το αυτοκίνητο κινείται μόνο του, με οδηγίες στροφή-στροφή και φωνή.', '<b>✓ / ✗</b>: παραδόθηκε ή αποτυχία με λόγο. Μετά δες την <b>Αναφορά ημέρας</b> στο ☰.'],
      shot: 'Δοκίμασε ανάγνωση screenshot', shotSub: '2 εικόνες με φανταστικές καρτέλες. Διαβάζονται μέσα στη συσκευή σου.', reset: 'Από την αρχή', go: 'Ξεκίνα', other: 'English',
      fast: 'Ταχύτητα ×3', slow: 'Ταχύτητα ×1', noCall: 'Στο demo οι κλήσεις και οι άλλες εφαρμογές είναι κλειστές.', shotErr: 'Δεν φορτώθηκαν τα δείγματα. Δοκίμασε ξανά.' },
    en: { chip: 'Demo · fictional data', title: 'This is a demo', intro: 'Rooting helps a courier deliver dozens of parcels a day in the fastest order. Every name, phone number and tracking code here is made up. The app itself is in Greek, so here is what to press:',
      steps: ['<b>Βελτιστοποίηση διαδρομής</b> (Optimize route): finds the best order using real driving times.', '<b>Πλοήγηση</b> (Navigate): the car drives itself, with turn-by-turn directions and a Greek voice.', '<b>✓ / ✗</b>: delivered, or failed with a reason. Then open <b>Αναφορά ημέρας</b> (Day report) in the ☰ menu.'],
      shot: 'Try reading a screenshot', shotSub: '2 images of fictional delivery cards, read on your own device.', reset: 'Start over', go: 'Start', other: 'Ελληνικά',
      fast: 'Speed ×3', slow: 'Speed ×1', noCall: 'Calls and other apps are switched off in the demo.', shotErr: 'The samples did not load. Please try again.' }
  };
  let lang = /^el/i.test(navigator.language || '') ? 'el' : 'en';
  const T = () => TXT[lang];

  let msgT = null;
  function say(text) {
    const m = document.getElementById('demoMsg');
    m.textContent = text; m.classList.remove('hidden');
    clearTimeout(msgT); msgT = setTimeout(() => m.classList.add('hidden'), 3500);
  }
  // Τα δείγματα περνάνε από το ΙΔΙΟ κουμπί «Screenshot» της εφαρμογής: καμία ειδική διαδρομή για το demo
  async function trySample() {
    close();
    try {
      const files = await Promise.all(['cards-1.png', 'cards-2.png'].map(async (n) => {
        const r = await fetch('demo/' + n);
        if (!r.ok) throw new Error(String(r.status));
        return new File([await r.blob()], n, { type: 'image/png' });
      }));
      const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f));
      const inp = document.getElementById('shotInput');
      inp.files = dt.files; inp.dispatchEvent(new Event('change'));
    } catch (e) { say(T().shotErr); }
  }
  function render() {
    const t = T();
    document.getElementById('demoChip').textContent = t.chip;
    document.getElementById('demoSpeed').textContent = sim.fast ? t.slow : t.fast;
    document.getElementById('demoCard').innerHTML = `<div class="demo-head"><h2>${t.title}</h2><button type="button" class="linkish" data-d="lang">${t.other}</button></div>
      <p>${t.intro}</p><ol>${t.steps.map((s) => `<li>${s}</li>`).join('')}</ol>
      <button type="button" class="btn btn-primary btn-block" data-d="go">${t.go}</button>
      <button type="button" class="btn btn-ghost btn-block" data-d="shot">${t.shot}</button><p class="demo-sub">${t.shotSub}</p>
      <button type="button" class="linkish" data-d="reset">${t.reset}</button>`;
  }
  function open() { render(); document.getElementById('demoPanel').classList.remove('hidden'); }
  function close() { document.getElementById('demoPanel').classList.add('hidden'); }

  document.documentElement.classList.add('demo');
  const box = document.createElement('div');
  box.innerHTML = `<div class="demo-bar"><button type="button" id="demoChip"></button><button type="button" id="demoSpeed"></button></div>
    <div id="demoMsg" class="demo-msg hidden" role="status"></div>
    <div id="demoPanel" class="demo-panel hidden" role="dialog" aria-modal="true"><div id="demoCard" class="demo-card"></div></div>`;
  document.body.appendChild(box);
  document.getElementById('demoChip').onclick = open;
  document.getElementById('demoSpeed').onclick = () => { sim.fast = !sim.fast; render(); };
  document.getElementById('demoPanel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]');
    if (!b) { if (e.target.id === 'demoPanel') close(); return; }
    ({ go: close, shot: trySample, lang: () => { lang = lang === 'el' ? 'en' : 'el'; render(); }, reset: () => { sessionStorage.removeItem(SEEDED); location.reload(); } })[b.dataset.d]();
  });
  open();
})();
