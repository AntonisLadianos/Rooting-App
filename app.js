/* Rooting — βελτιστοποίηση δρομολογίων (PWA) */
(function () {
  'use strict';

  const OSRM = 'https://router.project-osrm.org';
  const PHOTON = 'https://photon.komoot.io';
  const NOMINATIM = 'https://nominatim.openstreetmap.org';
  // ?demo: άλλα κλειδιά αποθήκευσης, ώστε το demo να μην διαβάζει και να μην γράφει ΠΟΤΕ τα δεδομένα της δουλειάς (βλ. demo.js)
  const DEMO = /[?&]demo\b/.test(location.search);
  const STORE_KEY = DEMO ? 'rooting.demo.v1' : 'rooting.v1';
  const APP_VERSION = '118';
  const MAX_MATRIX = 100; // όριο του δημόσιου OSRM server

  // iOS (εφαρμογή αρχικής οθόνης): μερικές φορές η σελίδα δεν φτάνει ως το κάτω άκρο της οθόνης.
  // Τότε η γραμμή του iPhone δεν πέφτει πάνω μας, άρα δεν χρειάζεται επιπλέον κενό από κάτω.
  function fixViewport() {
    const standalone = navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
    const portrait = innerHeight > innerWidth;
    const screenLong = Math.max(screen.width, screen.height);
    // πόσο ψηλή βγήκε στην πράξη η εφαρμογή (με την παράκαμψη vh μπορεί να γεμίζει όλη την οθόνη)
    const appEl = document.getElementById('app');
    const h = Math.max(innerHeight, appEl ? appEl.getBoundingClientRect().height : 0);
    const short = standalone && portrait && screenLong - h > 20;
    document.documentElement.style.setProperty('--safe-bottom', short ? '0px' : 'env(safe-area-inset-bottom, 0px)');
  }
  fixViewport();
  window.addEventListener('load', fixViewport);
  window.addEventListener('resize', fixViewport);
  window.addEventListener('orientationchange', () => setTimeout(fixViewport, 300));

  // ---------- Κατάσταση ----------
  const defaults = {
    start: null,          // {label, lat, lng} ή null = τρέχουσα τοποθεσία
    endMode: 'open',      // open | cycle | fixed
    end: null,            // {label, lat, lng} όταν endMode = fixed
    stops: [],            // {id, label, lat, lng, note, phone, done, doneAt}
    route: null,          // {order:[ids], legs:[{duration,distance}], geometry, startedAt, origin, approx}
    settings: { navApp: 'google', serviceMin: 3 }
  };
  let S = load();
  // παλιές στάσεις: καθάρισμα σκουπιδιών ανάγνωσης από το εικονίδιο αντιγραφής («Δοκιμαστική 12, ἴνι, Γαζι»)
  (S.stops || []).forEach((st) => {
    if (st.orig && /[\u1F00-\u1FFF]/.test(st.orig)) st.orig = st.orig.replace(/\S*[\u1F00-\u1FFF]\S*/g, ' ').replace(/\s+,/g, ',').replace(/(,\s*)+,/g, ',').replace(/\s+/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim();
  });
  let myPos = null, myHeading = null;

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const o = JSON.parse(raw);
        return Object.assign({}, defaults, o, { settings: Object.assign({}, defaults.settings, o.settings) });
      }
    } catch (e) { /* ignore */ }
    return JSON.parse(JSON.stringify(defaults));
  }
  // Αν η μνήμη της εφαρμογής γεμίσει, η εγγραφή αποτυγχάνει. Ελευθερώνουμε χώρο από ό,τι ξαναβρίσκεται μόνο του
  // (παλιές διευθύνσεις που δεν διόρθωσε ο χρήστης, η γραμμή της διαδρομής) και αλλιώς το λέμε καθαρά — ποτέ σιωπηλά.
  function writeStore(key, text) { try { localStorage.setItem(key, text); return true; } catch (e) { return false; } }
  function writeOrFree(key, make) {
    let ok = writeStore(key, make());
    for (let i = 0; !ok && i < 8 && geoTrim(); i++) ok = writeStore(key, make());
    return ok;
  }
  function save() {
    const ok = writeOrFree(STORE_KEY, () => JSON.stringify(S)) ||
      // χωρίς τη γραμμή στον χάρτη: ξαναϋπολογίζεται στο επόμενο άνοιγμα
      (!!S.route && writeStore(STORE_KEY, JSON.stringify(Object.assign({}, S, { route: Object.assign({}, S.route, { legs: null, geometry: null }) }))));
    saveWarn(!ok);
    return ok;
  }
  function saveWarn(on) {
    let w = $('saveWarn');
    if (!on) { if (w) w.remove(); return; }
    if (w) return;
    w = document.createElement('button');
    w.id = 'saveWarn'; w.className = 'save-warn'; w.type = 'button';
    w.textContent = '⚠️ Η μνήμη του κινητού γέμισε: οι αλλαγές ΔΕΝ σώζονται. Πάτα εδώ για αντίγραφο.';
    w.onclick = () => doBackup();
    document.body.appendChild(w);
  }

  const $ = (id) => document.getElementById(id);
  const uid = () => Math.random().toString(36).slice(2, 10);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- Χάρτης ----------
  // mv = Google Maps (αν υπάρχει κλειδί) ή δωρεάν χάρτης. Δημιουργείται στην εκκίνηση (startMap).
  let mv = null;
  const DEFAULT_CENTER = { lat: 37.9838, lng: 23.7275 };

  // Παρατεταμένο πάτημα στον χάρτη -> προσθήκη στάσης
  async function onMapLongPress(lat, lng) {
    if (navigator.vibrate) navigator.vibrate(20);
    const div = document.createElement('div');
    div.className = 'map-popup';
    div.textContent = 'Αναζήτηση διεύθυνσης…';
    mv.popup(lat, lng, div);
    const label = await reverseGeocode(lat, lng);
    div.innerHTML = `<div style="margin-bottom:8px">${esc(label)}</div>`;
    const b = document.createElement('button');
    b.className = 'btn btn-primary'; b.textContent = '+ Προσθήκη στάσης';
    b.onclick = () => { addStop({ label, lat, lng }); mv.closePopup(); };
    div.appendChild(b);
  }

  // ---------- Γεωεντοπισμός ----------
  function getPosition(timeout) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Δεν υποστηρίζεται εντοπισμός θέσης'));
      navigator.geolocation.getCurrentPosition(
        (p) => { myPos = { lat: p.coords.latitude, lng: p.coords.longitude }; showMe(); rememberPos(); resolve(myPos); },
        (err) => reject(new Error(err.code === 1 ? 'Δεν δόθηκε άδεια τοποθεσίας' : 'Δεν βρέθηκε η τοποθεσία')),
        { enableHighAccuracy: true, timeout: timeout || 12000, maximumAge: 30000 }
      );
    });
  }
  // Θυμόμαστε την τελευταία θέση για να ανοίγει ο χάρτης κατευθείαν εκεί
  let lastSavedPosAt = 0;
  function rememberPos() {
    if (!myPos || Date.now() - lastSavedPosAt < 60000) return;
    lastSavedPosAt = Date.now();
    S.lastPos = { lat: myPos.lat, lng: myPos.lng };
    save();
  }
  function showMe() {
    if (window.RootingNav && RootingNav.active()) return; // στην πλοήγηση το στίγμα το κινεί (ομαλά) το navigate.js
    if (myPos && mv) mv.setMe(myPos, myHeading);
  }
  let watchId = null;
  // Εκτός πλοήγησης δεν χρειάζεται θέση κάθε δευτερόλεπτο: χαλαρή παρακολούθηση (λιγότερη μπαταρία).
  // Στην πλοήγηση το GPS υψηλής ακρίβειας το κρατά το navigate.js, οπότε αυτή σταματά. Το ίδιο όταν η εφαρμογή δεν φαίνεται.
  function startWatch() {
    if (!navigator.geolocation || watchId != null) return;
    if (window.RootingNav && RootingNav.active()) return;
    if (document.visibilityState === 'hidden') return;
    watchId = navigator.geolocation.watchPosition((p) => {
      myPos = { lat: p.coords.latitude, lng: p.coords.longitude };
      // κατεύθυνση μόνο όταν κινούμαστε (σταματημένο, το GPS δεν την ξέρει)
      myHeading = (p.coords.heading != null && !isNaN(p.coords.heading) && p.coords.speed > 1.5) ? p.coords.heading : null;
      showMe(); rememberPos();
    }, () => {}, { enableHighAccuracy: false, maximumAge: 30000 });
  }
  function stopWatch() {
    if (watchId == null) return;
    try { navigator.geolocation.clearWatch(watchId); } catch (e) { /* ignore */ }
    watchId = null;
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') stopWatch(); else if (mv) startWatch(); });

  // ---------- Γεωκωδικοποίηση ----------
  function photonLabel(p) {
    const pr = p.properties || {};
    const street = pr.street ? (pr.street + (pr.housenumber ? ' ' + pr.housenumber : '')) : '';
    const main = pr.name && pr.name !== pr.street ? pr.name : street;
    const parts = [main, pr.name && pr.name !== pr.street ? street : '', pr.postcode, pr.city || pr.town || pr.village || pr.district, pr.country && pr.country !== 'Ελλάς' && pr.country !== 'Greece' ? pr.country : '']
      .filter(Boolean);
    return [...new Set(parts)].join(', ') || pr.name || 'Σημείο';
  }

  // Σημείο αναφοράς για την αναζήτηση: θέση μου -> κέντρο των στάσεων -> αφετηρία -> χάρτης
  function searchBias() {
    if (myPos) return myPos;
    const pts = S.stops.filter((x) => !x.done);
    if (pts.length) return { lat: pts.reduce((a, x) => a + x.lat, 0) / pts.length, lng: pts.reduce((a, x) => a + x.lng, 0) / pts.length };
    if (S.start) return S.start;
    return mv ? mv.getCenter() : DEFAULT_CENTER;
  }

  // Photon με επανάληψη: ο δημόσιος server απαντά συχνά 503 όταν είναι φορτωμένος
  let photonTrouble = 0; // πόσα σφάλματα είδαμε πρόσφατα (για να «χαλαρώνουμε» τον ρυθμό)
  async function photon(q, limit, bias, bbox) {
    const url = `${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=${limit}&lat=${bias.lat}&lon=${bias.lng}` + (bbox ? `&bbox=${bbox.join(',')}` : '');
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const r = await RootingGeo.fetchT(url, null, 8000);
        if (r.ok) { photonTrouble = Math.max(0, photonTrouble - 1); return (await r.json()).features || []; }
        lastErr = new Error('photon ' + r.status);
        if (r.status < 500 && r.status !== 429) break;
      } catch (e) { lastErr = e; if (e.name === 'AbortError' && attempt) break; } // δεν απαντά: όχι πέντε φορές αναμονή
      photonTrouble++;
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
    throw lastErr || new Error('photon');
  }

  function toResult(f, q, best) {
    return {
      label: photonLabel(f), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0],
      exact: best ? best.s.exact : !!(f.properties && f.properties.housenumber), query: q
    };
  }

  // Λίστα προτάσεων (για την αναζήτηση): ταξινομημένες, οι λάθος δρόμοι στο τέλος
  async function geocode(q, limit) {
    const bias = searchBias();
    try {
      const feats = await photon(q, 10, bias);
      const pq = RootingGeo.parseQuery(q);
      const ranked = feats.filter((f) => f.geometry).map((f) => ({ f, s: RootingGeo.scoreFeature(pq, f, bias) }))
        .sort((a, b) => ((b.s.streetOk && !b.s.areaBad) - (a.s.streetOk && !a.s.areaBad)) || (b.s.score - a.s.score));
      if (ranked.length) return ranked.slice(0, limit || 6).map((x) => toResult(x.f, q, x));
    } catch (e) { /* fallback */ }
    const url = `${NOMINATIM}/search?format=jsonv2&addressdetails=0&accept-language=el&limit=${limit || 6}&q=${encodeURIComponent(q)}`;
    const r = await RootingGeo.fetchT(url, null, 10000);
    if (!r.ok) throw new Error('Σφάλμα αναζήτησης');
    const j = await r.json();
    return j.map((x) => ({ label: x.display_name.split(',').slice(0, 4).join(','), lat: +x.lat, lng: +x.lon, exact: false, query: q }));
  }

  // Μία διεύθυνση (screenshot / λίστα): διαλέγει το σωστό αποτέλεσμα, αλλιώς δοκιμάζει
  // χωρίς ΤΚ και χωρίς αριθμό. Δεν επιστρέφει δρόμο σε λάθος πόλη.
  // ---------- Google (προαιρετικό, με δικό σου κλειδί) ----------
  // Το κλειδί μένει μόνο σε αυτό το κινητό (localStorage), δεν ανεβαίνει πουθενά.
  const GOOGLE_MONTH_LIMIT = 9500; // λίγο κάτω από τις 10.000 δωρεάν τον μήνα
  let googleP = null, googleKeyLoaded = '', googleBadKeyWarned = false;
  function monthKey() { const d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1); }
  function googleUsage() {
    const u = S.settings.googleUsage || {};
    return u.month === monthKey() ? u.count : 0;
  }
  function countGoogle() {
    S.settings.googleUsage = { month: monthKey(), count: googleUsage() + 1 };
    save();
    warn80('geo');
  }
  function googleEnabled() { return !!S.settings.googleKey && (googleUsage() < GOOGLE_MONTH_LIMIT || paidChoice('geo') === 'paid'); }

  // ---------- Δικλείδα χρέωσης ----------
  // Κάθε υπηρεσία της Google έχει δωρεάν μηνιαίο όριο. Στο 80% προειδοποιούμε· στο όριο ρωτάμε ΜΙΑ φορά
  // τον χρήστη: «συνέχεια με τα δωρεάν» (προεπιλογή) ή «συνέχεια με Google (χρέωση)». Η επιλογή ισχύει ως το τέλος του μήνα.
  const METERS = {
    geo: { name: 'αναζητήσεις διευθύνσεων', free: 10000, limit: () => GOOGLE_MONTH_LIMIT, used: () => googleUsage(), price: 'περίπου 5 $ ανά 1.000 αναζητήσεις', alt: 'τη δωρεάν αναζήτηση (λιγότερο ακριβής)' },
    map: { name: 'ανοίγματα χάρτη', free: 10000, limit: () => MAP_MONTH_LIMIT, used: () => mapUsage(), price: 'περίπου 7 $ ανά 1.000 ανοίγματα', alt: 'τον δωρεάν χάρτη (χωρίς περιστροφή/κίνηση)' },
    routes: { name: 'διαδρομές πλοήγησης', free: 10000, limit: () => ROUTES_MONTH_LIMIT, used: () => routesUsage(), price: 'περίπου 5 $ ανά 1.000 διαδρομές', alt: 'τις δωρεάν διαδρομές (μπορεί να αγνοούν μονόδρομους)' },
    vision: { name: 'εικόνες για ανάγνωση', free: 1000, limit: () => VISION_MONTH_LIMIT, used: () => visionUsage(), price: 'περίπου 1,50 $ ανά 1.000 εικόνες', alt: 'την ανάγνωση στο κινητό (όπως παλιά)' }
  };
  function paidState() { const p = S.settings.paid || {}; return p.month === monthKey() ? p : { month: monthKey() }; }
  function paidChoice(kind) { return paidState()[kind] || ''; } // '' | 'free' | 'paid'
  function setPaid(kind, v) { const p = paidState(); if (v) p[kind] = v; else delete p[kind]; S.settings.paid = p; save(); }
  function warn80(kind) {
    const m = METERS[kind], p = paidState();
    if (m.used() < m.free * 0.8 || p['w' + kind]) return;
    p['w' + kind] = 1; S.settings.paid = p; save();
    setTimeout(() => toast(`Προσοχή: ${m.used().toLocaleString('el-GR')} από τις ${m.free.toLocaleString('el-GR')} δωρεάν ${m.name} αυτόν τον μήνα`), 400);
  }
  const askingPaid = {};
  // Επιστρέφει true αν επιτρέπεται η χρήση της Google για αυτή την υπηρεσία (ρωτάει όταν φτάσει το όριο)
  function paidGate(kind) {
    const m = METERS[kind];
    if (!S.settings.googleKey) return Promise.resolve(false);
    if (m.used() < m.limit()) return Promise.resolve(true);
    const c = paidChoice(kind);
    if (c) return Promise.resolve(c === 'paid');
    if (!askingPaid[kind]) askingPaid[kind] = new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'paid-ask';
      d.innerHTML = `<div class="paid-box">
        <h3>${ic('alert')} Τέλος δωρεάν ορίου</h3>
        <p>Έφτασες τις <b>${m.used().toLocaleString('el-GR')}</b> από τις ${m.free.toLocaleString('el-GR')} δωρεάν <b>${m.name}</b> της Google για αυτόν τον μήνα.</p>
        <button class="btn btn-primary btn-block" data-v="free">Συνέχεια ΔΩΡΕΑΝ<small>με ${m.alt}</small></button>
        <button class="btn btn-ghost btn-block paid-yes" data-v="paid">Συνέχεια με Google — θα χρεωθώ<small>${m.price} (δες τις τρέχουσες τιμές στη Google)</small></button>
        <p class="muted small">Η επιλογή ισχύει ως το τέλος του μήνα. Την αλλάζεις από τις Ρυθμίσεις.</p></div>`;
      document.body.appendChild(d);
      d.querySelectorAll('button').forEach((bt) => { bt.onclick = () => {
        if (bt.dataset.v === 'paid' && !confirm('Σίγουρα; Από εδώ και πέρα κάθε χρήση αυτόν τον μήνα θα χρεώνεται στον λογαριασμό σου Google.')) return;
        setPaid(kind, bt.dataset.v); d.remove(); delete askingPaid[kind]; resolve(bt.dataset.v === 'paid');
      }; });
    });
    return askingPaid[kind];
  }

  // Φορτώνει μία φορά τη βιβλιοθήκη Google (χάρτης + αναζήτηση). Αλλαγή κλειδιού -> επαναφόρτωση σελίδας.
  let googleAuthFailed = false;
  function loadGoogleCore() {
    if (googleP) return googleP;
    const key = S.settings.googleKey;
    googleKeyLoaded = key;
    googleP = new Promise((resolve, reject) => {
      window.gm_authFailure = () => {
        googleAuthFailed = true;
        reject(new Error('Το κλειδί Google δεν δέχεται (έλεγξε τους περιορισμούς του)'));
        onGoogleAuthFailure();
      };
      window.__rootingGmReady = () => resolve(true);
      const sc = document.createElement('script');
      sc.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&language=el&region=GR&loading=async&callback=__rootingGmReady`;
      sc.async = true;
      sc.onerror = () => reject(new Error('Δεν φορτώθηκε η Google'));
      document.head.appendChild(sc);
    });
    return googleP;
  }
  let geocoderP = null;
  function loadGoogle() {
    if (googleAuthFailed) return Promise.reject(new Error('Το κλειδί Google δεν δέχεται'));
    if (!geocoderP) {
      geocoderP = loadGoogleCore().then(() => google.maps.importLibrary('geocoding')).then(({ Geocoder }) => new Geocoder());
      geocoderP.catch(() => { geocoderP = null; });
    }
    return geocoderP;
  }

  // Επιστρέφει {label, lat, lng, exact} ή null. exact = βρέθηκε ακριβώς ο αριθμός/κτίριο.
  async function googleGeocode(q, near, restrict) {
    const geocoder = await loadGoogle();
    const req = { address: q, region: 'gr', componentRestrictions: Object.assign({ country: 'GR' }, restrict || {}) };
    if (near) req.bounds = { south: near.lat - 0.3, west: near.lng - 0.4, north: near.lat + 0.3, east: near.lng + 0.4 };
    let resp;
    for (let attempt = 0; ; attempt++) {
      countGoogle();
      try { resp = await geocoder.geocode(req); break; }
      catch (e) {
        const code = (e && e.code) || '';
        if (code === 'ZERO_RESULTS') return null;
        // «πολλές αναζητήσεις μαζί»: περιμένουμε λίγο και ξαναρωτάμε τη Google (όχι δωρεάν αναζήτηση)
        if (code === 'OVER_QUERY_LIMIT' && attempt < 4) { await new Promise((r) => setTimeout(r, 800 * (attempt + 1) + Math.random() * 400)); continue; }
        if (code === 'REQUEST_DENIED' && !googleBadKeyWarned) { googleBadKeyWarned = true; toast('Η Google αρνήθηκε το κλειδί — έλεγξε τις ρυθμίσεις του'); }
        throw e;
      }
    }
    const r = resp && resp.results && resp.results[0];
    if (!r) return null;
    const exactTypes = ['street_address', 'premise', 'subpremise', 'establishment', 'point_of_interest', 'plus_code'];
    const exact = !r.partial_match && r.types.some((t) => exactTypes.includes(t));
    const loc = r.geometry.location;
    return {
      label: r.formatted_address.replace(/,\s*(Ελλάδα|Greece)$/i, ''),
      lat: typeof loc.lat === 'function' ? loc.lat() : loc.lat,
      lng: typeof loc.lng === 'function' ? loc.lng() : loc.lng,
      exact, query: q, google: true, comps: r.address_components, types: r.types || []
    };
  }

  const rejected = new Map(); // διεύθυνση -> πρόταση Google που απορρίφθηκε
  function stopsCenter() {
    const pts = S.stops.filter((x) => !x.done);
    if (!pts.length) return null;
    const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
    return { lat: med(pts.map((p) => p.lat)), lng: med(pts.map((p) => p.lng)) };
  }

  // region: {lat, lng} -> αναζήτηση μόνο γύρω από εκεί (~35 χλμ), και με σκέτο όνομα δρόμου
  // Αποτέλεσμα Google που είναι μόνο περιοχή/ΤΚ (π.χ. «71601», «Νέα Αλικαρνασσός»): το σημείο είναι
  // το κέντρο της περιοχής, όχι η διεύθυνση — ΔΕΝ το δεχόμαστε για διεύθυνση με οδό
  const STREET_TYPES = ['street_address', 'premise', 'subpremise', 'establishment', 'point_of_interest', 'route', 'intersection', 'street_number', 'plus_code'];
  function coarse(g) { return !!(g && g.google && !(g.types || []).some((t) => STREET_TYPES.includes(t))); }
  function hasStreetNo(q) { const f = String(q).split(',')[0]; return /\p{L}{3,}/u.test(f) && /\d/.test(f.replace(/\b\d{3}\s?\d{2}\b/, '')); }
  // καθάρισμα σκουπιδιών από την ανάγνωση: «ΔΟΚΙΜΑΣΤΙΚΉΣ 12 ΝΕΑ ΑΛΙΚΑΡΝΑΣΣΟΣ I» -> «ΔΟΚΙΜΑΣΤΙΚΗΣ 12, ΝΕΑ ΑΛΙΚΑΡΝΑΣΣΟΣ»
  function cleanQuery(q) {
    return String(q)
      .replace(/[\p{Lu}]+/gu, (w) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')) // τόνοι σε ΚΕΦΑΛΑΙΑ
      .replace(/ΥΥ/g, 'Υ')                                     // «ΔΟΚΙΜΑΣΤΥΎ»
      .replace(/(^|,|(?<!\d)\s)[\p{L}](?=[\s,]|$)/gu, '$1')  // μονά γράμματα «I», «ο» (όχι «20 Β»)
      .replace(/(^|,)\s*0\s*(?=,|$)/g, '$1').replace(/\s0(?=\s*,)/g, '') // «Νεα αλικαρνασσος 0,»
      .replace(/\s+,/g, ',').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').replace(/^[,\s]+|[,\s]+$/g, '').trim();
  }
  // ---------- Μνήμη διευθύνσεων ----------
  // Θυμόμαστε κάθε διεύθυνση που βρέθηκε ΑΚΡΙΒΩΣ και κάθε θέση που διόρθωσε ο χρήστης: την επόμενη φορά
  // μπαίνει αμέσως, χωρίς αναζήτηση. Οι «κατά προσέγγιση» δεν αποθηκεύονται (για να ξαναψαχτούν).
  const GEO_KEY = DEMO ? 'rooting.demo.geo' : 'rooting.geo', GEO_MAX = 4000;
  let geoMem = null;
  function geoLoad() { if (!geoMem) { try { geoMem = JSON.parse(localStorage.getItem(GEO_KEY) || '{}'); } catch (e) { geoMem = {}; } } return geoMem; }
  function geoKey(q) { return RootingOCR.key(cleanQuery(q) || q); }
  function geoRecall(q) { const k = geoKey(q); return k.length >= 6 ? geoLoad()[k] || null : null; }
  function geoRemember(q, r, fixed) {
    const k = geoKey(q);
    if (k.length < 6 || !r) return;
    const m = geoLoad();
    if (m[k] && m[k].fixed && !fixed) return; // η διόρθωση του χρήστη υπερισχύει
    m[k] = { lat: r.lat, lng: r.lng, label: r.label, t: Date.now(), fixed: fixed ? 1 : 0 };
    const ks = Object.keys(m);
    if (ks.length > GEO_MAX) ks.sort((a, b) => (m[a].fixed - m[b].fixed) || (m[a].t - m[b].t)).slice(0, ks.length - GEO_MAX).forEach((x) => delete m[x]);
    const ok = writeOrFree(GEO_KEY, () => JSON.stringify(m));
    if (!ok && fixed) saveWarn(true); // χάθηκε διόρθωση του χρήστη
  }
  // σβήνει τις μισές, παλιότερες διευθύνσεις που ΔΕΝ διόρθωσε ο χρήστης· false αν δεν έμεινε καμία
  function geoTrim() {
    const m = geoLoad(), ks = Object.keys(m).filter((k) => !m[k].fixed).sort((a, b) => (m[a].t || 0) - (m[b].t || 0));
    if (!ks.length) return false;
    ks.slice(0, Math.ceil(ks.length / 2)).forEach((k) => delete m[k]);
    writeStore(GEO_KEY, JSON.stringify(m));
    return true;
  }
  // ---------- Μόνιμες σημειώσεις ανά διεύθυνση («πίσω πόρτα, κουδούνι 2») ----------
  // Ταιριάζουν με οδό + αριθμό ΚΑΙ (ίδια πλήρη διεύθυνση ή κοντινό σημείο): «Κνωσού 10» υπάρχει σε πολλές περιοχές.
  const NOTES_KEY = DEMO ? 'rooting.demo.notes' : 'rooting.notes', NOTE_NEAR = 300;
  let notesMem = null;
  function notesLoad() { if (!notesMem) { try { notesMem = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}') || {}; } catch (e) { notesMem = {}; } } return notesMem; }
  function noteEntry(s) {
    const xs = notesLoad()[RootingOCR.addrKey(title(s))];
    if (!Array.isArray(xs)) return null;
    const full = geoKey(title(s));
    return xs.find((x) => x.k === full) || xs.find((x) => haversine(x, s) <= NOTE_NEAR) || null;
  }
  function placeNote(s) { const x = noteEntry(s); return x ? x.n : ''; }
  function setPlaceNote(s, text) {
    const n = String(text || '').trim(), k = RootingOCR.addrKey(title(s)), m = notesLoad(), old = noteEntry(s);
    if ((old ? old.n : '') === n || !k) return;
    const xs = (m[k] || []).filter((x) => x !== old);
    if (n) xs.push({ n, k: geoKey(title(s)), lat: s.lat, lng: s.lng, t: Date.now() });
    if (xs.length) m[k] = xs; else delete m[k];
    if (!writeOrFree(NOTES_KEY, () => JSON.stringify(m))) saveWarn(true);
  }
  function placeNoteDialog(s, done) {
    openModal('Σημείωση διεύθυνσης', `<p><b>${esc(title(s).split(',')[0])}</b></p>
      <label class="field"><span>Τη θυμάμαι κάθε φορά που έχεις στάση εδώ</span><input id="pnText" type="text" maxlength="200" value="${esc(placeNote(s))}" placeholder="π.χ. πίσω πόρτα, κουδούνι 2"></label>
      <button class="btn btn-primary btn-block" id="pnOk">Αποθήκευση</button>`, (b) => {
      const ok = () => { setPlaceNote(s, b.querySelector('#pnText').value); closeModal(); render(); if (done) done(); };
      b.querySelector('#pnOk').onclick = ok;
      b.querySelector('#pnText').addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
      b.querySelector('#pnText').focus();
    });
  }
  async function geocodeSmart(qIn, region) {
    const mem = geoRecall(qIn);
    if (mem) return { label: mem.label, lat: mem.lat, lng: mem.lng, exact: true, query: qIn, remembered: true };
    const q = cleanQuery(qIn) || qIn;
    const r = await geocodeSmart0(q, region);
    if (r && r.exact !== false) geoRemember(qIn, r, false);
    if (r) r.query = qIn;
    if (rejected.has(q) && q !== qIn) { rejected.set(qIn, rejected.get(q)); rejected.delete(q); }
    return r;
  }
  async function geocodeSmart0(q, region) {
    // Με κλειδί Google: πρώτα Google (1 αίτημα), και μόνο αν δεν βρει, τα δωρεάν
    if (await paidGate('geo')) {
      try {
        const near = region || searchBias();
        // σημεία αναφοράς: η περιοχή του γύρου, η θέση μου, το κέντρο των στάσεων
        const refs = [region, myPos, stopsCenter()].filter(Boolean);
        const dist = (g) => Math.min(...refs.map((r) => RootingGeo.distKm(r, g)), refs.length ? Infinity : 0);
        const needStreet = hasStreetNo(q);
        const ok = (g) => g && !(needStreet && coarse(g)) && RootingGeo.googleMatches(q, g.comps, dist(g) < 60, g.label) && (!region || RootingGeo.distKm(region, g) < 50);
        let g = await googleGeocode(q, near);
        if (ok(g)) return g;
        const first = g;
        if (g) {
          // λάθος περιοχή (π.χ. ίδια οδός σε άλλη πόλη): ψάχνουμε ΜΕΣΑ στην περιοχή που γράφει η διεύθυνση,
          // χωρίς τον ΤΚ (μπορεί να είναι αυτός λάθος)
          const area = RootingGeo.areaText(q);
          const noPostal = q.replace(/(^|\D)\d{3}\s?\d{2}(?!\d)/g, '$1').replace(/\s+,/g, ',').replace(/[,\s]+$/, '').trim();
          if (area) {
            g = await googleGeocode(noPostal, near, { locality: area }).catch(() => null);
            if (ok(g)) return g;
          }
          // αλλιώς με υποχρεωτικό ΤΚ
          const postal = RootingGeo.parseQuery(q).postal;
          if (postal) {
            g = await googleGeocode(q, near, { postalCode: postal }).catch(() => null);
            if (ok(g)) return g;
          }
          // πολύ κοντά στις άλλες στάσεις (<12 χλμ): σχεδόν σίγουρα σωστό
          if (refs.length && dist(first) < 12 && !(needStreet && coarse(first))) return first;
          if (!coarse(first)) rejected.set(q, first); // κρατάμε την πρόταση της Google για να τη δει ο χρήστης
        }
      } catch (e) { /* συνεχίζουμε με τα δωρεάν */ }
    }
    const noPostal = q.replace(/(^|\D)\d{3}\s?\d{2}(?!\d)/g, '$1').replace(/\s+,/g, ',').replace(/[,\s]+$/, '').trim();
    // αφαιρεί τον αριθμό σπιτιού (τον τελευταίο αριθμό πριν το πρώτο κόμμα)
    const noNumber = noPostal.replace(/\s\d{1,4}\p{L}?(?=\s*(,|$))/u, '').replace(/\s+,/g, ',').trim();
    const streetOnly = noNumber.split(',')[0].trim();
    const variants = [...new Set(region ? [q, noNumber, streetOnly] : [q, noPostal, noNumber])].filter((v) => v.length > 2);
    const bias = region || searchBias();
    const bbox = region ? [region.lng - 0.4, region.lat - 0.3, region.lng + 0.4, region.lat + 0.3] : null;
    let errors = 0;
    for (const v of variants) {
      try {
        const feats = await photon(v, 10, bias, bbox);
        const best = RootingGeo.pickBest(q, feats, bias);
        if (best) return toResult(best.f, q, best);
      } catch (e) { errors++; }
    }
    if (errors === variants.length) {
      // Photon εκτός λειτουργίας: εφεδρικά Nominatim (βρίσκει μόνο δρόμους)
      const r = await geocode(noNumber || q, 1);
      if (r[0]) return Object.assign(r[0], { exact: false, query: q });
      throw new Error('Δεν υπάρχει σύνδεση με την υπηρεσία αναζήτησης');
    }
    return null;
  }

  async function reverseGeocode(lat, lng) {
    try {
      const r = await RootingGeo.fetchT(`${PHOTON}/reverse?lat=${lat}&lon=${lng}&limit=1`, null, 8000);
      const j = await r.json();
      if (j.features && j.features[0]) return photonLabel(j.features[0]);
    } catch (e) { /* ignore */ }
    return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  }

  // ---------- Αναζήτηση UI ----------
  const searchEl = $('search');
  const sugEl = $('suggestions');
  let searchTimer = null, searchSeq = 0, lastResults = [];

  function renderSuggestions(list, onPick) {
    sugEl.innerHTML = '';
    if (!list.length) { sugEl.classList.add('hidden'); return; }
    list.forEach((it) => {
      const li = document.createElement('li');
      li.textContent = it.label;
      li.onmousedown = (e) => e.preventDefault();
      li.onclick = () => onPick(it);
      sugEl.appendChild(li);
    });
    sugEl.classList.remove('hidden');
  }

  function pickSuggestion(it) {
    if (it.google) it = Object.assign({}, it, { label: it.label.replace(/^📍 /, '') });
    // αν ο χάρτης βρήκε μόνο τον δρόμο, κρατάμε αυτό που έγραψες (με τον αριθμό) για την πλοήγηση
    if (!it.exact && /\d/.test(it.query || '')) it = Object.assign({}, it, { orig: it.query });
    addStop(it);
    searchEl.value = '';
    sugEl.classList.add('hidden');
  }

  searchEl.addEventListener('input', () => {
    const q = searchEl.value.trim();
    clearTimeout(searchTimer);
    if (q.length < 3) { sugEl.classList.add('hidden'); return; }
    searchTimer = setTimeout(async () => {
      const seq = ++searchSeq;
      try {
        let res = await geocode(q).catch(() => []);
        if (googleEnabled() && /\d/.test(q) && q.length >= 6) {
          try {
            const g = await googleGeocode(q, searchBias());
            if (g && RootingGeo.googleMatches(q, g.comps, RootingGeo.distKm(searchBias(), g) < 60, g.label)) res = [Object.assign(g, { label: '📍 ' + g.label })].concat(res.slice(0, 4));
          } catch (e) { /* μόνο τα δωρεάν */ }
        }
        if (seq !== searchSeq) return;
        lastResults = res;
        renderSuggestions(res.length ? res : [], pickSuggestion);
        if (!res.length) toast('Δεν βρέθηκε η διεύθυνση');
      } catch (e) { if (seq === searchSeq) toast('Δεν υπάρχει σύνδεση για αναζήτηση'); }
    }, googleEnabled() ? 700 : 350);
  });
  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && lastResults[0] && !sugEl.classList.contains('hidden')) { e.preventDefault(); pickSuggestion(lastResults[0]); }
  });
  searchEl.addEventListener('blur', () => setTimeout(() => sugEl.classList.add('hidden'), 200));

  // ---------- Στάσεις ----------
  // Χειροκίνητη προσθήκη: πρώτα «τι είναι;» (πελάτης, κατάστημα, παραλαβή, Locker, Clever Point)
  function addStop(p) {
    stopTypeDialog({ title: 'Νέα στάση', label: p.label, type: 'customer', name: '', phone: '', pkgs: 1, window: '', okText: 'Προσθήκη' }, (v) => {
      const s = { id: uid(), label: p.label, lat: p.lat, lng: p.lng, note: '', phone: '', orig: p.orig || '', exact: p.exact !== false, done: false };
      applyStopType(s, v);
      S.stops.push(s);
      invalidateRoute();
      save(); render();
      if (mv) mv.setView(p.lat, p.lng, Math.max(mv.getZoom(), 14));
      toast('Προστέθηκε: ' + p.label.split(',')[0]);
    });
  }
  const STOP_TYPES = [
    { k: 'customer', t: 'Πελάτης' }, { k: 'store', t: 'Παράδοση σε κατάστημα' }, { k: 'pickup', t: 'Παραλαβή από κατάστημα' },
    { k: 'locker', t: 'Locker' }, { k: 'clever', t: 'Clever Point' }
  ];
  function stopTypeOf(s) { return s.hub ? s.hub.kind : (s.pickup ? 'pickup' : (s.store ? 'store' : 'customer')); }
  function stopTypeValues(s) {
    const type = stopTypeOf(s);
    const p0 = (s.people || [])[0] || {};
    return { type, name: s.hub ? s.hub.name : (s.pickup ? s.pickup.name : (p0.name || '')), phone: s.phone || p0.phone || '',
      pkgs: s.hub ? (s.hub.deliver || s.pkgs || 1) : (s.pickup ? (s.pickup.pkgs || 1) : (s.pkgs || 1)), window: s.pickup ? (s.pickup.window || '') : '' };
  }
  // Εφαρμόζει το είδος/όνομα/δέματα σε μια στάση (νέα ή υπάρχουσα), κρατώντας ό,τι άλλο έχει
  function applyStopType(s, v) {
    const n = Math.max(1, parseInt(v.pkgs, 10) || 1);
    const name = (v.name || '').trim();
    delete s.hub; delete s.pickup; delete s.store;
    if (v.phone !== undefined) s.phone = (v.phone || '').trim();
    if (v.type === 'locker' || v.type === 'clever') {
      s.hub = { kind: v.type, name };
      s.pkgs = n; s.people = [{ name: name || hubKind(s.hub), phone: '', pkgs: n }];
    } else if (v.type === 'pickup') {
      s.pickup = { name, window: (v.window || '').trim(), pkgs: n };
      s.pkgs = undefined; s.people = [{ name: name || 'Κατάστημα', phone: s.phone || '', pkgs: 1 }];
    } else {
      if (v.type === 'store') s.store = true;
      const keep = (s.people || []).length > 1 ? s.people : null; // πολλοί πελάτες: δεν τους σβήνουμε
      if (keep) { if (name) keep[0].name = name; s.pkgs = Math.max(n, keep.reduce((a, p) => a + (p.pkgs || 1), 0)); }
      else { s.pkgs = n; s.people = name || s.phone ? [{ name, phone: s.phone || '', pkgs: n }] : undefined; }
    }
  }
  function stopTypeDialog(v, onOk) {
    openModal(v.title, `
      ${v.label ? `<p class="stop-full">${esc(v.label)}</p>` : ''}
      <div class="field"><span>Τι είναι;</span>
        <div class="type-grid" id="stType">${STOP_TYPES.map((x) => `<button type="button" data-k="${x.k}" class="type-btn t-${x.k}${x.k === v.type ? ' on' : ''}">${esc(x.t)}</button>`).join('')}</div></div>
      <label class="field"><span id="stNameL">Όνομα</span><input id="stName" type="text" value="${esc(v.name || '')}" autocomplete="off"></label>
      <div class="grid2">
        <label class="field"><span id="stPkgL">Δέματα</span><input id="stPkgs" type="number" inputmode="numeric" min="1" value="${esc(v.pkgs || 1)}"></label>
        <label class="field" id="stPhoneF"><span>Τηλέφωνο</span><input id="stPhone" type="tel" value="${esc(v.phone || '')}" placeholder="προαιρετικό"></label>
      </div>
      <label class="field" id="stWinF"><span>Ωράριο παραλαβής</span><input id="stWin" type="text" value="${esc(v.window || '')}" placeholder="π.χ. 13:45–15:45"></label>
      <button class="btn btn-primary btn-block" id="stOk">${esc(v.okText || 'Αποθήκευση')}</button>`, (b) => {
      let type = v.type;
      const upd = () => {
        b.querySelectorAll('#stType .type-btn').forEach((x) => x.classList.toggle('on', x.dataset.k === type));
        b.querySelector('#stNameL').textContent = type === 'customer' ? 'Όνομα πελάτη (προαιρετικό)' : (type === 'locker' || type === 'clever' ? 'Όνομα σημείου' : 'Όνομα καταστήματος');
        b.querySelector('#stPkgL').textContent = type === 'pickup' ? 'Πακέτα για παραλαβή' : 'Δέματα';
        b.querySelector('#stWinF').classList.toggle('hidden', type !== 'pickup');
        b.querySelector('#stPhoneF').classList.toggle('hidden', type === 'locker' || type === 'clever');
      };
      b.querySelectorAll('#stType .type-btn').forEach((x) => { x.onclick = () => { type = x.dataset.k; upd(); }; });
      upd();
      b.querySelector('#stOk').onclick = () => {
        const val = { type, name: b.querySelector('#stName').value, pkgs: b.querySelector('#stPkgs').value, phone: b.querySelector('#stPhone').value, window: b.querySelector('#stWin').value };
        closeModal();
        onOk(val);
      };
    });
  }

  function invalidateRoute() {
    if (S.route) S.route = null;
  }

  function orderedStops() {
    if (S.route) {
      const byId = new Map(S.stops.map((s) => [s.id, s]));
      const out = S.route.order.map((id) => byId.get(id)).filter(Boolean);
      // στάσεις που προστέθηκαν μετά (δεν θα έπρεπε, αλλά για ασφάλεια)
      S.stops.forEach((s) => { if (!S.route.order.includes(s.id)) out.push(s); });
      return out;
    }
    return S.stops.slice();
  }

  // Τίτλος στάσης: η διεύθυνση όπως τη δώσαμε (με αριθμό), αλλιώς αυτή του χάρτη
  function title(s) { return s.orig || s.label; }

  // ---------- Απόδοση ----------
  function fmtDur(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return m + "'";
    return Math.floor(m / 60) + 'ω ' + String(m % 60).padStart(2, '0') + "'";
  }
  function fmtKm(m) { return m < 950 ? Math.round(m / 10) * 10 + ' μ' : (m / 1000).toFixed(m < 9950 ? 1 : 0) + ' χλμ'; }
  function fmtClock(ms) { return new Date(ms).toLocaleTimeString('el-GR', { hour: '2-digit', minute: '2-digit' }); }

  // ETA για κάθε στάση με βάση τα σκέλη της διαδρομής
  // Χρόνοι/αποστάσεις για την ΤΡΕΧΟΥΣΑ σειρά (χωρίς νέα βελτιστοποίηση), από τη θέση μου
  let legsTimer = null;
  function scheduleLegs() { clearTimeout(legsTimer); legsTimer = setTimeout(refreshLegs, 500); }
  async function refreshLegs() {
    if (!S.route) return;
    const list = orderedStops(), pending = list.filter((x) => !x.done);
    if (!pending.length) return;
    const origin = myPos || S.route.origin || S.start || pending[0];
    const seq = [origin, ...pending];
    if (S.endMode === 'fixed' && S.end) seq.push(S.end);
    else if (S.endMode === 'cycle' && (S.start || S.route.origin)) seq.push(S.start || S.route.origin);
    let geometry, legs, approx = false;
    try { const g = await getRouteGeometry(seq); geometry = g.geometry; legs = applyWalkLegs(seq, g.legs); }
    catch (e) {
      approx = true; geometry = seq.map((p) => [p.lat, p.lng]); legs = [];
      for (let i = 0; i < seq.length - 1; i++) { const d = haversine(seq[i], seq[i + 1]) * 1.3; legs.push({ distance: d, duration: d / 8.3 }); }
    }
    if (!S.route) return;
    let k = 0;
    const aligned = list.map((x) => (x.done ? { duration: 0, distance: 0 } : legs[k++]));
    while (k < legs.length) aligned.push(legs[k++]); // σκέλος προς το τέλος/επιστροφή
    Object.assign(S.route, { legs: aligned, geometry, approx, startedAt: Date.now(), pre: 0 });
    save(); render();
    retryApprox();
  }
  // Διακεκομμένη γραμμή = ο server διαδρομών δεν απάντησε και δείχνουμε ευθείες. Ξαναδοκιμάζουμε μόνοι μας
  // (15″, 30″, 1′, 2′, 4′) μέχρι να έρθει η κανονική διαδρομή.
  let approxTries = 0, approxTimer = null;
  function retryApprox() {
    clearTimeout(approxTimer);
    if (!S.route || !S.route.approx) { approxTries = 0; return; }
    if (approxTries >= 5) return;
    approxTimer = setTimeout(refreshLegs, 15000 * Math.pow(2, approxTries++));
  }

  // Τι απομένει σε όλο το δρομολόγιο: στάσεις, χρόνος (οδήγηση + χρόνος ανά στάση), χλμ
  function remainingStats() {
    const list = orderedStops();
    const pending = list.filter((x) => !x.done);
    let sec = 0, m = 0;
    list.forEach((x, k) => { if (!x.done && S.route && S.route.legs && S.route.legs[k]) { sec += S.route.legs[k].duration + (S.settings.serviceMin || 0) * 60; m += S.route.legs[k].distance; } });
    return { list, pending, sec, m, hasLegs: !!(S.route && S.route.legs), failed: list.filter((x) => x.failed).length };
  }
  // Γραμμή προόδου στην πλοήγηση
  function updateNavProgress() {
    if (!S.route) return;
    const r = remainingStats(), total = r.list.length, handled = total - r.pending.length;
    const curIdx = navStop ? r.list.findIndex((x) => x.id === navStop.id) + 1 : handled + 1;
    $('navProgCount').textContent = `Στάση ${Math.min(curIdx || handled + 1, total)}/${total}`;
    $('navProgRest').innerHTML = ` · μένουν ${r.pending.length}` + (r.hasLegs ? ` · τέλος ~${fmtClock(Date.now() + r.sec * 1000)}` : '') +
      (r.failed ? ` · <span class="fail-txt">${ic('x')} ${r.failed}</span>` : '');
    $('navProgBar').style.width = Math.round((handled / Math.max(1, total)) * 100) + '%';
  }
  setInterval(() => { if (window.RootingNav && RootingNav.active()) updateNavProgress(); }, 30000);

  function computeEtas(list) {
    const etas = {};
    if (!S.route || !S.route.legs) return etas;
    let t = S.route.startedAt;
    const svc = (S.settings.serviceMin || 0) * 60000;
    const pre = S.route.pre || 0;
    list.forEach((s, i) => {
      const leg = S.route.legs[i];
      if (!leg || i < pre || s.done) return;
      t += leg.duration * 1000;
      etas[s.id] = { at: t, leg };
      t += svc;
    });
    return etas;
  }

  // ---------- Αναζήτηση στα παραδομένα / αποτυχημένα ----------
  // Γράφεις τα πρώτα γράμματα (οδού, ονόματος) ή ψηφία (αριθμός, τηλέφωνο) και μένουν μόνο όσα ταιριάζουν.
  function searchKey(t) { return ' ' + String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ς/g, 'σ').replace(/[^\p{L}\d]+/gu, ' ').trim() + ' '; }
  function applyDoneFilter() {
    const inp = $('doneSearch');
    const toks = searchKey(inp.value).trim().split(' ').filter(Boolean);
    const on = toks.length > 0;
    // κάθε λέξη που γράφεις πρέπει να είναι ΑΡΧΗ κάποιας λέξης της στάσης (τα ψηφία ταιριάζουν και μέσα σε τηλέφωνο)
    const match = (q) => toks.every((t) => q.includes(' ' + t) || (/^\d{3,}$/.test(t) && q.includes(t)));
    let shown = { done: 0, fail: 0 }, total = { done: 0, fail: 0 };
    [['doneStops', 'done'], ['failStops', 'fail']].forEach(([id, k]) => {
      $(id).querySelectorAll(':scope > li').forEach((li) => {
        total[k]++;
        const ok = !on || match(li.dataset.q || '');
        li.classList.toggle('hidden', !ok);
        if (ok) shown[k]++;
      });
    });
    $('doneSummary').innerHTML = `${ic('check')} Παραδόθηκαν (${on ? shown.done + ' από ' : ''}${total.done})`;
    $('failSummary').innerHTML = `${ic('x')} Αποτυχημένα (${on ? shown.fail + ' από ' : ''}${total.fail})`;
    $('doneSearchClear').classList.toggle('hidden', !inp.value);
    if (on) { $('doneBox').open = true; $('failBox').open = true; }
    const info = $('doneSearchInfo');
    info.classList.toggle('hidden', !on);
    if (on) info.textContent = shown.done + shown.fail ? `Βρέθηκαν ${shown.done + shown.fail}` : 'Δεν βρέθηκε τίποτα — δοκίμασε λιγότερα γράμματα';
  }
  $('doneSearch').addEventListener('input', applyDoneFilter);
  $('doneSearch').addEventListener('focus', () => { setSheet('full'); setTimeout(() => $('doneSearchWrap').scrollIntoView({ block: 'start', behavior: 'smooth' }), 250); });
  $('doneSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('doneSearch').blur(); } });
  $('doneSearchClear').onclick = () => { $('doneSearch').value = ''; applyDoneFilter(); $('doneSearch').focus(); };

  let renderLater = false;
  function render() {
    // όσο σέρνεις μια στάση η λίστα δεν ξαναχτίζεται (θα χανόταν από το δάχτυλο)
    if (document.body.classList.contains('reordering')) { renderLater = true; return; }
    renderLater = false;
    const list = orderedStops();
    const etas = computeEtas(list);
    const stopsEl = $('stops'), doneEl = $('doneStops'), failEl = $('failStops');
    stopsEl.innerHTML = ''; doneEl.innerHTML = ''; failEl.innerHTML = '';
    const nextStop = S.route ? list.find((s) => !s.done) : null;

    const pendingN = list.filter((x) => !x.done).length;
    list.forEach((s, i) => {
      const li = document.createElement('li');
      li.className = 'stop-row';
      const eta = etas[s.id];
      const meta = [];
      if (eta && !s.done) meta.push(`${ic('clock')} ${fmtClock(eta.at)}`, `${fmtKm(eta.leg.distance)} · ${fmtDur(eta.leg.duration)}`);
      if (s.failed) meta.push(`<b class="fail-reason">${ic('x')} ${esc(s.failReason || 'χωρίς λόγο')}</b>`);
      if (s.partial) meta.push(`<b class="fail-reason">${ic('x')} ${esc(failedPeople(s).map((p) => p.name).join(', '))}: ${esc(s.failReason || 'χωρίς λόγο')}</b>`);
      if (s.prio && !s.done) meta.push(`<b class="prio-badge">${s.prio === 'first' ? 'πρώτα' : 'τελευταία'}</b>`);
      if (s.pin && !s.done) meta.push(`<b class="pin-badge">${ic('pin')} ${s.pin === 'end' ? 'στο τέλος, από εσένα' : 'θέση από εσένα'}</b>`);
      if (s.exact === false && !s.done) meta.push(`<b class="approx">${ic('alert')} κατά προσέγγιση</b>`);
      if (s.pkgs > 1) meta.push(`<b class="pkg-inline">${ic('package')} ${pkgsText(s.pkgs)}</b>`);
      if (whoText(s)) meta.push(`${ic(s.hub || s.pickup || s.store ? 'home' : 'user')} ${esc(whoText(s))}`);
      if (placeNote(s)) meta.push(`<b class="place-note">${ic('pin')} ${esc(placeNote(s))}</b>`);
      if (s.note) meta.push(`${ic('note')} ${esc(s.note)}`);
      if (s.phone) meta.push(`${ic('phone')} ${esc(s.phone)}`);
      li.innerHTML = `
        <div class="sw-bg"><span class="sw-done">${s.done ? ic('restore') + ' Επαναφορά' : ic('check') + ' Παραδόθηκε'}</span><span class="sw-del">${ic('trash')} Διαγραφή</span></div>
        <div class="stop${s.done ? ' done' : ''}${s.failed ? ' failed' : ''}${nextStop && nextStop.id === s.id ? ' current' : ''}">
          <span class="num${s.hub && !s.done ? ' num-' + s.hub.kind : (s.pickup && !s.done ? ' num-pickup' : (s.store && !s.done ? ' num-store' : ''))}${s.partial ? ' num-partial' : ''}">${s.failed ? '✗' : (s.partial ? '✓✗' : (s.done ? '✓' : (S.route ? i + 1 : '•')))}</span>
          <span class="stop-body">
            <span class="stop-title">${esc(title(s))}</span>
            ${meta.length ? `<span class="stop-meta">${meta.join('<span class="sep">·</span>')}</span>` : ''}
          </span>
          ${!s.done && pendingN > 1 ? `<span class="drag-h" aria-label="Σύρε για αλλαγή σειράς" title="Σύρε για αλλαγή σειράς"><i></i><i></i><i></i></span>` : '<span class="chev">›</span>'}
        </div>`;
      li.dataset.id = s.id;
      attachSwipe(li, s);
      if (!s.done && pendingN > 1) attachDrag(li);
      if (s.done) li.dataset.q = searchKey([title(s), s.label, whoText(s), s.note, (s.people || []).map((p) => p.name + ' ' + (p.phone || '')).join(' '), s.phone, s.failReason].join(' '));
      (s.failed ? failEl : (s.done ? doneEl : stopsEl)).appendChild(li);
    });
    const doneN = list.filter((s) => s.done && !s.failed).length, failN = list.filter((s) => s.failed).length;
    $('doneBox').classList.toggle('hidden', !doneN);
    $('failBox').classList.toggle('hidden', !failN);
    $('doneSearchWrap').classList.toggle('hidden', doneN + failN < 1);
    applyDoneFilter();
    $('swipeHint').classList.toggle('hidden', !list.some((s) => !s.done));

    $('stopCount').textContent = S.stops.length;
    const done = S.stops.filter((s) => s.done).length;
    const failedN = S.stops.filter((s) => s.failed).length;
    $('doneCount').textContent = S.route && S.stops.length ? `✓ ${done - failedN}/${S.stops.length}` + (failedN ? ` · ✗ ${failedN}` : '') : '';
    $('emptyHint').classList.toggle('hidden', S.stops.length > 0);

    $('startLabel').textContent = S.start ? S.start.label : 'Τρέχουσα τοποθεσία';
    $('endLabel').textContent = S.endMode === 'cycle' ? 'Επιστροφή στην αφετηρία'
      : S.endMode === 'fixed' && S.end ? S.end.label : 'Όπου τελειώσει η τελευταία στάση';

    // Κουμπί βελτιστοποίησης
    const btn = $('btnOptimize');
    const remaining = S.stops.filter((s) => !s.done).length;
    btn.innerHTML = ic('zap') + ' ' + (S.route && remaining && done ? 'Νέα βελτιστοποίηση από τη θέση μου' : (S.route ? 'Ξανά βελτιστοποίηση' : 'Βελτιστοποίηση διαδρομής'));
    btn.disabled = remaining === 0;

    // Κάρτα επόμενης στάσης
    const card = $('nextCard');
    if (nextStop) {
      card.classList.remove('hidden');
      const idx = list.indexOf(nextStop);
      $('nextIdx').textContent = `${idx + 1}/${list.length}`;
      // πρόοδος + τι απομένει
      const { pending, sec: remSec } = remainingStats();
      $('nextRemain').textContent = `μένουν ${pending.length}` + (S.route.legs ? ` · ~${fmtDur(remSec)} · τέλος ~${fmtClock(Date.now() + remSec * 1000)}` : ' · υπολογισμός…');
      $('nextProgress').style.width = Math.round((done / list.length) * 100) + '%';
      const call = $('btnCallNext');
      call.classList.toggle('hidden', !nextStop.phone);
      if (nextStop.phone) call.href = 'tel:' + nextStop.phone.replace(/\s/g, '');
      $('nextTitle').textContent = title(nextStop);
      $('nextPkgs').innerHTML = nextStop.pkgs ? ic('package') + ' ' + pkgsText(nextStop.pkgs) : '';
      $('nextPkgs').classList.toggle('multi', nextStop.pkgs > 1);
      const eta = etas[nextStop.id];
      const sub = [];
      if (eta) sub.push(`Άφιξη ~${fmtClock(eta.at)}`);
      if (whoText(nextStop)) sub.push(whoText(nextStop));
      if (nextStop.note) sub.push(nextStop.note);
      $('nextSub').textContent = sub.join(' · ');
      $('nextPlaceNote').innerHTML = placeNote(nextStop) ? `${ic('pin')} ${esc(placeNote(nextStop))}` : '';
      bindNavLink($('btnNavNext'), nextStop);
      $('btnDoneNext').onclick = () => markDone(nextStop.id, true, true);
      $('btnFailNext').onclick = () => markFailed(nextStop.id);
      $('btnFullRoute').innerHTML = ic('map') + ' ' + chunkLabel();
      $('btnFullRoute').href = googleFullRouteUrl();
      $('btnFullRoute').onclick = () => startBatch();
      $('btnReopt').innerHTML = ic('zap') + (done ? ' Από εδώ' : ' Νέα σειρά');
      renderBatchBar(list);
      $('undoLast').innerHTML = undoLastHtml('undo-last');
      bindUndoLast($('undoLast'));
    } else card.classList.add('hidden');
    document.body.classList.toggle('has-route', !!nextStop);
    if (window.RootingNav && RootingNav.active()) updateNavProgress();
    if (typeof sheetState !== 'undefined' && sheetState === 'peek') requestAnimationFrame(() => setSheet('peek'));
    if (driveOpen) renderDrive();

    // Σύνοψη
    const sum = $('summary');
    if (S.route && S.route.legs) {
      // ό,τι απομένει: σκέλη των στάσεων που δεν έχουν παραδοθεί (+ σκέλος προς το τέλος)
      let dist = 0, dur = 0, left = 0;
      S.route.legs.forEach((l, k) => { const st = list[k]; if (!l || (st && st.done)) return; dist += l.distance; dur += l.duration; if (st) left++; });
      const finish = Date.now() + (dur + left * (S.settings.serviceMin || 0) * 60) * 1000;
      sum.innerHTML = `<div><b>${fmtKm(dist)}</b><small>απομένουν</small></div>
        <div><b>${fmtDur(dur)}</b><small>οδήγηση</small></div>
        <div><b>${fmtClock(finish)}</b><small>τέλος περίπου</small></div>`;
      if (!nextStop) sum.innerHTML += `<div class="all-done">🎉 Τελείωσες! ✓ ${S.stops.filter((x) => x.done && !x.failed).length} παραδόθηκαν${S.stops.some((x) => x.failed) ? ` · <span class="fail-txt">✗ ${S.stops.filter((x) => x.failed).length} αποτυχημένα</span>` : ''}</div>`;
      sum.classList.remove('hidden');
    } else sum.classList.add('hidden');

    drawMap(list, nextStop);
  }

  function drawMap(list, nextStop) {
    if (!mv) return;
    const items = [];
    const origin = S.route && S.route.origin ? S.route.origin : S.start;
    if (origin) items.push({ lat: origin.lat, lng: origin.lng, text: '▶', cls: 'pin-start', title: 'Αφετηρία', z: 2 });
    const pend = [];
    list.forEach((s, i) => {
      const isNext = nextStop && nextStop.id === s.id;
      const it = {
        lat: s.lat, lng: s.lng, text: s.failed ? '✗' : (s.partial ? '✓✗' : (s.done ? '✓' : (S.route ? String(i + 1) : '•'))),
        cls: s.failed ? 'pin-failed' : (s.partial ? 'pin-done pin-partial' : (s.done ? 'pin-done' : (isNext ? 'pin-next' : (s.hub ? 'pin-hub pin-' + s.hub.kind : (s.pickup ? 'pin-hub pin-pickup' : (s.store ? 'pin-hub pin-store' : '')))))), title: title(s),
        z: isNext ? 50 : (s.done ? 1 : 10), onClick: () => stopPopup(s.id)
      };
      if (s.done) items.push(it); else pend.push({ it, s, i, isNext });
    });
    // στάσεις στο ίδιο σημείο (<15 μ): μία πινέζα «5–7» αντί για πινέζες η μία πάνω στην άλλη
    const groups = [];
    pend.forEach((p) => { const g = groups.find((x) => RootingGeo.distKm(x[0].s, p.s) < 0.015); if (g) g.push(p); else groups.push([p]); });
    groups.forEach((g) => {
      if (g.length === 1) { items.push(g[0].it); return; }
      const nums = g.map((p) => p.i + 1);
      const seq = nums.every((n, k) => !k || n === nums[k - 1] + 1);
      const nx = g.find((p) => p.isNext);
      items.push({
        lat: g[0].s.lat, lng: g[0].s.lng, text: S.route ? (seq && nums.length > 2 ? nums[0] + '–' + nums[nums.length - 1] : nums.join('·')) : '×' + g.length,
        cls: (nx ? 'pin-next ' : '') + 'pin-multi', title: g.map((p) => title(p.s)).join(' / '), z: nx ? 50 : 10,
        onClick: () => groupPopup(g.map((p) => p.s.id))
      });
    });
    if (S.endMode === 'fixed' && S.end) items.push({ lat: S.end.lat, lng: S.end.lng, text: '■', cls: 'pin-end', title: 'Τέλος', z: 2 });
    mv.setMarkers(items);
    mv.setRoute(S.route && S.route.geometry ? S.route.geometry : null, !!(S.route && S.route.approx));
  }

  function fitAll() {
    if (!mv) return;
    const pts = [];
    const origin = S.route && S.route.origin ? S.route.origin : S.start;
    if (origin) pts.push({ lat: origin.lat, lng: origin.lng });
    S.stops.filter((s) => !s.done).forEach((s) => pts.push({ lat: s.lat, lng: s.lng }));
    if (!pts.length) S.stops.forEach((s) => pts.push({ lat: s.lat, lng: s.lng }));
    if (S.endMode === 'fixed' && S.end) pts.push({ lat: S.end.lat, lng: S.end.lng });
    if (myPos && !pts.length) pts.push(myPos);
    const top = (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0) + 30;
    mv.fit(pts, { top, bottom: 30, left: 30, right: 70 });
  }

  // ---------- Πλοήγηση ----------
  // Προορισμός για την πλοήγηση: συντεταγμένες αν βρέθηκε ακριβής αριθμός,
  // αλλιώς το κείμενο της διεύθυνσης (το Google Maps ξέρει τους αριθμούς καλύτερα)
  function navTarget(s) {
    if (s.orig && s.exact === false) return { text: s.orig + (/ελλ[αά]δα|greece/i.test(s.orig) ? '' : ', Ελλάδα') };
    return { ll: `${s.lat},${s.lng}` };
  }
  function navUrl(s) {
    const t = navTarget(s);
    if (t.text) {
      const q = encodeURIComponent(t.text);
      switch (S.settings.navApp) {
        case 'google': return `comgooglemaps://?daddr=${q}&directionsmode=driving`;
        case 'waze': return `https://waze.com/ul?q=${q}&navigate=yes`;
        default: return `https://maps.apple.com/?daddr=${q}&dirflg=d`;
      }
    }
    const ll = t.ll;
    switch (S.settings.navApp) {
      case 'google': return `comgooglemaps://?daddr=${ll}&directionsmode=driving`;
      case 'waze': return `https://waze.com/ul?ll=${ll}&navigate=yes`;
      default: return `https://maps.apple.com/?daddr=${ll}&dirflg=d`;
    }
  }

  // ---------- Πλοήγηση: μέσα στην εφαρμογή ή εξωτερική εφαρμογή ----------
  function inApp() { return S.settings.navApp === 'inapp'; }
  function navigateTo(s) {
    if (!s) return;
    if (inApp()) startInAppNav(s);
    else openUrl(navUrl(s));
  }
  // συνδέει ένα κουμπί/σύνδεσμο «Πλοήγηση» με τη σωστή συμπεριφορά
  function bindNavLink(a, s) {
    if (!a) return;
    if (inApp()) { a.removeAttribute('href'); a.removeAttribute('target'); a.onclick = (e) => { e.preventDefault(); navigateTo(s); }; }
    else { const u = navUrl(s); a.href = u; if (u.startsWith('http')) a.target = '_blank'; else a.removeAttribute('target'); a.onclick = null; }
  }
  let navStop = null;
  // τηλέφωνα της στάσης (όλοι οι πελάτες, χωρίς διπλά)
  function stopPhones(s) {
    const list = [];
    (s.people || []).forEach((p) => { if (p.phone && !list.some((x) => x.phone === p.phone)) list.push({ name: p.name || '', phone: p.phone }); });
    if (s.phone && !list.some((x) => x.phone === s.phone)) list.unshift({ name: whoText(s) || s.note || '', phone: s.phone });
    return list;
  }
  function setupNavCall(s) {
    const b = $('navCallBar'), phones = stopPhones(s);
    b.classList.toggle('hidden', !phones.length);
    document.querySelector('.nav-btns').classList.toggle('with-call', phones.length > 0);
    if (phones.length === 1) { b.href = 'tel:' + phones[0].phone.replace(/\s/g, ''); b.onclick = null; }
    else if (phones.length > 1) {
      b.removeAttribute('href');
      b.onclick = (e) => {
        e.preventDefault();
        openModal('Κλήση', `<ul class="people">${phones.map((p) => `<li><span>${ic('user')} ${esc(p.name || '—')}</span><a class="btn btn-primary" href="tel:${esc(p.phone.replace(/\s/g, ''))}">${ic('phone')} ${esc(p.phone)}</a></li>`).join('')}</ul>`);
      };
    }
  }

  // Κάτω μέρος της πλοήγησης: στην οδήγηση δείχνει μόνο τα απαραίτητα, για να φαίνεται ο χάρτης.
  // Τα υπόλοιπα (αναίρεση, «Λάθος στίγμα», σημείωση, κοντινές στάσεις) ανοίγουν με το βελάκι ή σύροντας προς τα πάνω.
  function setNavMore(open) {
    document.querySelector('.nav-bottom').classList.toggle('open', open);
    $('nav').classList.toggle('more', open); // ανοιχτό κάτω: μικραίνει η πράσινη κάρτα πάνω
    $('navMore').setAttribute('aria-expanded', String(open));
  }
  $('navMore').onclick = () => setNavMore(!document.querySelector('.nav-bottom').classList.contains('open'));
  (function navPanel() {
    const nb = document.querySelector('.nav-bottom');
    let y0 = null;
    const scrolls = (e) => [nb, e.target.closest('.nav-dest')].some((x) => x && /auto|scroll/.test(getComputedStyle(x).overflowY) && x.scrollHeight > x.clientHeight + 2);
    nb.addEventListener('touchstart', (e) => { y0 = scrolls(e) ? null : e.touches[0].clientY; }, { passive: true });
    nb.addEventListener('touchend', (e) => {
      if (y0 == null) return;
      const dy = e.changedTouches[0].clientY - y0; y0 = null;
      if (Math.abs(dy) > 40) setNavMore(dy < 0);
    }, { passive: true });
    // ο χάρτης τελειώνει εκεί που αρχίζει το κάτω μέρος, όσο ψηλό κι αν είναι — αλλιώς το στίγμα κρύβεται από πίσω του
    let last = 0;
    const fit = () => {
      const h = nb.offsetHeight;
      if (!h || h === last) return;
      last = h;
      document.documentElement.style.setProperty('--navh', h + 'px');
      if (mv && mv.kind === 'leaflet') mv.raw.invalidateSize({ animate: false });
      if (window.RootingNav) RootingNav.refollow();
    };
    if (window.ResizeObserver) {
      new ResizeObserver(fit).observe(nb);
      new ResizeObserver(() => { if (window.RootingNav && !RootingNav.arrived()) RootingNav.refollow(); }).observe(document.querySelector('.nav-top'));
    }
  })();

  // κλείνει την καρτέλα στάσης που μπορεί να έχει μείνει ανοιχτή πάνω στον χάρτη
  function closeMapPopup() { try { if (mv) mv.closePopup(); } catch (e) { /* ignore */ } }
  function startInAppNav(s) {
    closeMapPopup();
    if (driveOpen) closeDrive();
    closeModal();
    navStop = s;
    setNavMore(false);
    stopWatch(); // στην πλοήγηση τη θέση τη δίνει το navigate.js
    if (S.settings.googleKey && S.settings.googleNav) paidGate('routes'); // στο όριο ρωτάει· ώσπου να απαντήσεις, δωρεάν διαδρομές
    $('navArrive').classList.add('hidden');
    document.querySelector('.nav-btns').classList.remove('arrived');
    renderNavUndo();
    setupNavCall(s);
    updateNavProgress();
    // πελάτης(ες) και δέματα κάτω από τη διεύθυνση
    const who = (s.people || []).map((p) => p.name).filter(Boolean).join(' · ') || s.note || '';
    $('navWho').innerHTML = [who ? `<span class="who">${ic('user')} ${esc(who)}</span>` : '', s.pkgs ? `<b class="pkg-badge${s.pkgs > 1 ? ' multi' : ''}">${ic('package')} ${pkgsText(s.pkgs)}</b>` : ''].filter(Boolean).join('');
    renderNavNote(s);
    // επόμενες στάσεις πολύ κοντά σε αυτήν: «παρκάρεις μία φορά»
    const near = [];
    { const rest = orderedStops().filter((x) => !x.done && x.id !== s.id);
      for (const x of rest) { const d = haversine(s, x); if (d > 100 || near.length >= 3) break; near.push({ x, d }); } }
    const nearName = (x) => (x.orig || x.label || '').split(',')[0];
    $('navNear').innerHTML = near.length ? `${ic('pin')} ${near.length === 1 ? 'Η επόμενη στάση' : `Οι επόμενες ${near.length} στάσεις`} είναι πολύ κοντά — παρκάρεις μία φορά: ` +
      near.map(({ x, d }) => `<b>${esc(nearName(x))}</b> (~${Math.max(10, Math.round(d / 10) * 10)} μ${x.pkgs ? ' · ' + pkgsText(x.pkgs) : ''})`).join(' · ') : '';
    $('navNear').classList.toggle('hidden', !near.length);
    const arriveSay = near.length ? (near.length === 1 ? `Η επόμενη στάση είναι μόλις ${Math.max(10, Math.round(near[0].d / 10) * 10)} μέτρα από εδώ.` : `Οι επόμενες ${near.length} στάσεις είναι πολύ κοντά.`) : '';
    RootingNav.start({
      arriveSay,
      dest: { lat: s.lat, lng: s.lng, title: title(s), speak: s.label && s.label !== title(s) ? s.label.split(',')[0] : '' }, // ο χάρτης γράφει τη διεύθυνση με πεζά/τόνους — η φωνή τη λέει σωστά
      from: myPos, mv, osrm: OSRM, muted: !!S.settings.navMuted, flat: !!S.settings.navFlat, carAudio: !!S.settings.carAudio,
      getPos: () => getPosition(8000),
      googleKey: () => (routesOn() ? S.settings.googleKey : null),
      onGoogleRoute: countRoutes,
      onGoogleFail: (m) => toast('Οι διαδρομές Google δεν δούλεψαν (' + String(m).slice(0, 70) + ') — συνεχίζω με τις δωρεάν'),
      onPos: (p) => { myPos = p; myHeading = null; showMe(); rememberPos(); },
      onArrive: () => showArrive(s),
      onDepart: () => { const nb = document.querySelector('.nav-btns'); if (nb) nb.classList.remove('arrived'); },
      onExit: () => { navStop = null; showMe(); startWatch(); render(); setSheet('peek'); setTimeout(fitAll, 300); }
    });
  }
  // Άφιξη: χωρίς αναδυόμενο παράθυρο (κρύβει τον χάρτη). Το ✓ της κάτω μπάρας γίνεται πράσινο
  // και πάλλεται, και από εδώ και πέρα δεν ζητάει επιβεβαίωση.
  function showArrive() {
    document.querySelector('.nav-btns').classList.add('arrived');
  }
  function navFinishStop(failed) {
    const s = navStop;
    if (!s) return;
    const goNext = () => {
      const next = orderedStops().find((x) => !x.done);
      if (next) startInAppNav(next);
      else { RootingNav.stop(); toast('🎉 Τελείωσες όλες τις στάσεις!'); setTimeout(() => maybeBackupReminder(true), 2500); }
    };
    if (failed) markFailed(s.id, goNext); // σε στάση με πολλούς πελάτες πρώτα «ποιος δεν παρέλαβε;»
    else { markDone(s.id, true); goNext(); }
  }
  function renderNavUndo() {
    $('navUndo').innerHTML = undoLastHtml('undo-last');
    $('navUndo').querySelectorAll('[data-undo-last]').forEach((b) => {
      b.onclick = () => { const s = lastDoneStop(); if (!s) return; S.lastDone = null; markDone(s.id, false); toast('Η στάση επανήλθε'); startInAppNav(s); };
    });
  }
  function renderNavNote(s) {
    const n = placeNote(s), today = s.note && namedPeople(s).length ? s.note : '';
    $('navNote').innerHTML = [n && `<b>${ic('pin')} ${esc(n)}</b>`, today && `<span>${ic('note')} ${esc(today)}</span>`].filter(Boolean).join('');
    // υπάρχει ήδη: πατάς την ίδια τη σημείωση για αλλαγή (χωρίς δεύτερο κουμπί, για να μένει χώρος στον χάρτη)
    $('navNoteAdd').innerHTML = `${ic('note')} Σημείωση`;
    $('navNoteAdd').classList.toggle('hidden', !!n);
  }
  $('navNote').onclick = $('navNoteAdd').onclick = () => { const s = navStop; if (s) placeNoteDialog(s, () => { if (navStop === s) renderNavNote(s); }); };
  // Έφτασες στο ΣΩΣΤΟ σημείο ενώ το στίγμα ήταν αλλού: ένα πάτημα και το στίγμα μπαίνει εκεί που είσαι (και το θυμάται)
  $('navHere').onclick = () => {
    const s = navStop;
    if (!s) return;
    const ask = (here, acc) => {
      $('toast').classList.add('hidden'); // το «Βρίσκω τη θέση σου…» να μη σκεπάζει το κουμπί
      const moved = Math.round(haversine(s, here));
      const name = (s.orig || s.label || '').split(',')[0];
      openModal('Σωστό σημείο εδώ;', `<p>Να μπει το στίγμα της <b>${esc(name)}</b> εκεί που είσαι τώρα;</p>
        <p class="muted small">Μετακινείται ~${moved >= 1000 ? (moved / 1000).toFixed(1).replace('.', ',') + ' χλμ' : moved + ' μ'} · ακρίβεια GPS ±${acc} μ.
        Θα το θυμάμαι: την επόμενη φορά αυτή η διεύθυνση μπαίνει κατευθείαν εδώ.</p>
        ${acc > 40 ? '<p class="approx small">⚠️ Το GPS δεν είναι ακριβές αυτή τη στιγμή (π.χ. ανάμεσα σε κτίρια). Αν μπορείς, περίμενε λίγα δευτερόλεπτα και ξαναπάτα.</p>' : ''}
        <button class="btn btn-primary btn-block" id="hereOk">${ic('pin')} Ναι, βάλ’ το εδώ</button>
        <button class="btn btn-ghost btn-block" id="hereNo">Άκυρο</button>`, (b) => {
        b.querySelector('#hereNo').onclick = closeModal;
        b.querySelector('#hereOk').onclick = () => {
          closeModal();
          s.lat = here.lat; s.lng = here.lng; s.exact = true;
          geoRemember(s.orig || s.label, { lat: here.lat, lng: here.lng, label: s.label }, true);
          if (s.hub) rememberHub(s.hub, s.orig || s.label, { lat: here.lat, lng: here.lng, label: s.label, exact: true });
          if (S.route) { S.route.legs = null; S.route.geometry = null; scheduleLegs(); }
          save(); render();
          startInAppNav(s); // ίδια στάση, νέο σημείο → «Έφτασες»
          toast('Το στίγμα διορθώθηκε — θα το θυμάμαι');
        };
      });
    };
    // το πιο πρόσφατο στίγμα της πλοήγησης (άμεσα)· αλλιώς ρωτάμε το GPS
    const f = RootingNav.lastFix && RootingNav.lastFix();
    if (f && Date.now() - f.at < 10000) { ask({ lat: f.lat, lng: f.lng }, Math.round(f.acc)); return; }
    toast('Βρίσκω την ακριβή θέση σου…');
    navigator.geolocation.getCurrentPosition((pos) => ask({ lat: pos.coords.latitude, lng: pos.coords.longitude }, Math.round(pos.coords.accuracy || 0)),
      () => toast('Δεν βρέθηκε η θέση σου — δοκίμασε ξανά'), { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 });
  };
  $('navExit').onclick = () => RootingNav.stop();
  $('navMute').onclick = () => { S.settings.navMuted = RootingNav.toggleMute(); save(); };
  $('navDone').onclick = () => navFinishStop(false);
  $('navFail').onclick = () => navFinishStop(true);
  $('navDoneMan').onclick = () => {
    if (!navStop) return;
    if (RootingNav.arrived() || confirm(`Παραδόθηκε: ${title(navStop).split(',')[0]};`)) navFinishStop(false);
  };
  $('navFailMan').onclick = () => { if (navStop && confirm(`Αποτυχία παράδοσης: ${title(navStop).split(',')[0]};`)) navFinishStop(true); };

  // Όλη η υπόλοιπη διαδρομή στο Google Maps (έως 10 στάσεις: 9 ενδιάμεσες + προορισμός)
  const GM_CHUNK = 10;
  function nextChunk() { return orderedStops().filter((s) => !s.done).slice(0, GM_CHUNK); }
  function googleFullRouteUrl(web) {
    const chunk = nextChunk();
    if (!chunk.length) return null;
    const ll = (s) => { const t = navTarget(s); return t.text ? encodeURIComponent(t.text) : `${s.lat},${s.lng}`; };
    if (!web) return `comgooglemaps://?daddr=${chunk.map(ll).join('+to:')}&directionsmode=driving`;
    const dest = chunk[chunk.length - 1];
    const raw = (s) => { const t = navTarget(s); return t.text || `${s.lat},${s.lng}`; };
    const wps = chunk.slice(0, -1).map(raw).join('|');
    return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(raw(dest))}` + (wps ? `&waypoints=${encodeURIComponent(wps)}` : '');
  }
  function openUrl(url) { window.location.href = url; }

  // ---------- Ενέργειες στάσεων ----------
  function markDone(id, val, undoable) {
    closeMapPopup();
    const s = S.stops.find((x) => x.id === id);
    if (!s) return;
    if (undoable) offerUndo(val ? `✓ Παραδόθηκε: ${title(s).split(',')[0]}` : 'Η στάση επανήλθε στο δρομολόγιο');
    const wasFailed = !!s.failed || !!s.partial;
    s.done = val; s.doneAt = val ? Date.now() : null; s.failed = false; delete s.failReason;
    if (!val && s.pin === 1) delete s.pin; // επανήλθε: η παλιά θέση δεν ισχύει πια
    delete s.partial; (s.people || []).forEach((p) => { delete p.failed; });
    if (wasFailed) hideFailReason();
    S.lastDone = val ? { id: s.id, at: Date.now(), failed: false } : null;
    save(); render();
    if (wasFailed && !val) scheduleLegs();
    else if (S.route && S.route.approx) { approxTries = 0; scheduleLegs(); } // με κάθε παράδοση ξαναζητάμε την κανονική διαδρομή
    if (val) {
      const next = orderedStops().find((x) => !x.done);
      if (next && mv) mv.panTo(next.lat, next.lng);
      if (navigator.vibrate) navigator.vibrate(30);
      // στάση με 2+ πελάτες: «Παραδόθηκαν και οι N» με κουμπί για την περίπτωση που κάποιος δεν παρέλαβε
      if (multiPeople(s)) toastBtn(`✓ Παραδόθηκαν και οι ${namedPeople(s).length} πελάτες`, 'Κάποιος δεν παρέλαβε', () => chooseFailed(s, (idx) => applyFailed(s, idx)));
    }
  }
  // ---------- Στάση με πολλούς πελάτες: αποτυχία για κάποιους μόνο ----------
  function failedPeople(s) { return (s.people || []).filter((p) => p.name && p.failed); }
  function namedPeople(s) { return (s.people || []).filter((p) => p.name); }
  function multiPeople(s) { return !!s && !s.hub && !s.pickup && namedPeople(s).length >= 2; }
  // «Ποιος δεν παρέλαβε;» → cb(λίστα με τους δείκτες στο s.people)
  function chooseFailed(s, cb) {
    const pp = (s.people || []).map((p, i) => ({ p, i })).filter((x) => x.p.name);
    openModal('Ποιος δεν παρέλαβε;', `<p class="muted small">${esc(title(s).split(',')[0])} — τσέκαρε όποιον <b>δεν</b> πήρε το δέμα του. Οι υπόλοιποι μετράνε ως παραδομένοι.</p>
      <div class="who-pick">${pp.map(({ p, i }) => `<label class="who-row"><input type="checkbox" data-i="${i}"> <span><b>${esc(p.name)}</b><small>${pkgsText(p.pkgs || 1)}</small></span></label>`).join('')}</div>
      <button class="btn btn-fail btn-block" id="wpOk" disabled>${ic('x')} Συνέχεια</button>
      <button class="btn btn-ghost btn-block" id="wpAll">Κανείς δεν παρέλαβε</button>
      <button class="btn btn-ghost btn-block" id="wpNo">Άκυρο</button>`, (b) => {
      const sel = () => [...b.querySelectorAll('[data-i]')].filter((c) => c.checked).map((c) => +c.dataset.i);
      b.querySelectorAll('[data-i]').forEach((c) => { c.onchange = () => { b.querySelector('#wpOk').disabled = !sel().length; }; });
      b.querySelector('#wpOk').onclick = () => { const v = sel(); closeModal(); cb(v); };
      b.querySelector('#wpAll').onclick = () => { closeModal(); cb(pp.map((x) => x.i)); };
      b.querySelector('#wpNo').onclick = () => { closeModal(); cb(null); };
    });
  }
  // idx = ποιοι απέτυχαν (null = ακύρωση). Όλοι → κανονική αποτυχία· κάποιοι → «μερική» (η στάση ολοκληρώνεται)
  function applyFailed(s, idx) {
    if (!idx) return false;
    if (idx.length >= namedPeople(s).length) { markFailedAll(s); return true; }
    const t = $('toast'); if (t.classList.contains('with-btn')) { t.classList.add('hidden'); t.classList.remove('with-btn'); }
    s.done = true; s.failed = false; s.partial = true; s.doneAt = s.doneAt || Date.now(); delete s.failReason;
    (s.people || []).forEach((p, i) => { if (idx.includes(i)) p.failed = true; else delete p.failed; });
    S.lastDone = { id: s.id, at: Date.now(), failed: false, partial: true };
    save(); render(); scheduleLegs();
    if (navigator.vibrate) navigator.vibrate([20, 60, 20]);
    askFailReason(s);
    return true;
  }
  // μήνυμα με ένα κουμπί (6″)
  function toastBtn(msg, label, fn) {
    const t = $('toast');
    t.innerHTML = '';
    const span = document.createElement('span'); span.textContent = msg;
    const b = document.createElement('button'); b.className = 'toast-btn'; b.textContent = label;
    b.onclick = () => { t.classList.add('hidden'); t.classList.remove('with-btn'); fn(); };
    t.appendChild(span); t.appendChild(b);
    t.classList.remove('hidden'); t.classList.add('with-btn');
    clearTimeout(toastT); clearTimeout(undoT); undoSnap = null;
    undoT = setTimeout(() => { t.classList.add('hidden'); t.classList.remove('with-btn'); }, 6000);
  }

  // Αποτυχία παράδοσης: βγαίνει από το δρομολόγιο (χωρίς να αλλάξει η σειρά των υπολοίπων),
  // κόκκινη πινέζα στον χάρτη, ενότητα «Αποτυχημένα»
  // ---------- Λόγος αποτυχίας ----------
  const FAIL_REASONS = ['Απών', 'Λάθος διεύθυνση', 'Άρνηση παραλαβής', 'Κλειστό', 'Άλλο'];
  let reasonTimer = null;
  function setFailReason(s, r) {
    if (r === 'Άλλο') {
      const t = prompt('Λόγος αποτυχίας:', s.failReason && !FAIL_REASONS.includes(s.failReason) ? s.failReason : '');
      if (t == null) return false;
      r = t.trim() || 'Άλλο';
    }
    s.failReason = r; save(); render();
    return true;
  }
  // Μετά το ✗: μπάρα με τους λόγους (δεν σταματά τίποτα — αν δεν πατήσεις, κλείνει μόνη της)
  function askFailReason(s) {
    let bar = $('reasonBar');
    if (!bar) { bar = document.createElement('div'); bar.id = 'reasonBar'; bar.className = 'reason-bar hidden'; document.body.appendChild(bar); }
    bar.innerHTML = `<div class="rb-head"><span>${ic('x')} Λόγος αποτυχίας; <small>${esc(s.partial ? failedPeople(s).map((p) => p.name).join(', ') : title(s).split(',')[0])}</small></span><button class="rb-undo">${ic('restore')} Αναίρεση</button><button class="rb-close" aria-label="Κλείσιμο">✕</button></div>
      <div class="rb-chips">${FAIL_REASONS.map((r) => `<button data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>`;
    const hide = () => { bar.classList.add('hidden'); clearTimeout(reasonTimer); };
    bar.querySelector('.rb-close').onclick = hide;
    bar.querySelector('.rb-undo').onclick = () => {
      hide();
      const nav = window.RootingNav && RootingNav.active();
      S.lastDone = null; markDone(s.id, false);
      toast('Η στάση επανήλθε');
      if (nav) startInAppNav(s); // πίσω στην πλοήγηση προς αυτή τη στάση
    };
    bar.querySelectorAll('[data-r]').forEach((b) => { b.onclick = () => { if (setFailReason(s, b.dataset.r)) { hide(); toast('Λόγος: ' + s.failReason); } }; });
    bar.classList.remove('hidden');
    clearTimeout(reasonTimer); reasonTimer = setTimeout(hide, 15000);
  }
  function hideFailReason() { const bar = $('reasonBar'); if (bar) bar.classList.add('hidden'); clearTimeout(reasonTimer); }

  // after: καλείται όταν τελειώσει η επιλογή (για την πλοήγηση: πάμε στην επόμενη)
  function markFailed(id, after) {
    closeMapPopup();
    const s = S.stops.find((x) => x.id === id);
    if (!s) return;
    if (multiPeople(s)) { chooseFailed(s, (idx) => { if (applyFailed(s, idx) && after) after(); }); return; }
    markFailedAll(s);
    if (after) after();
  }
  function markFailedAll(s) {
    // χωρίς ξεχωριστό μήνυμα «Αναίρεση» (κάλυπτε τους λόγους): η αναίρεση είναι μέσα στη μπάρα των λόγων
    const t = $('toast'); if (t.classList.contains('with-btn')) { t.classList.add('hidden'); t.classList.remove('with-btn'); }
    s.done = true; s.failed = true; s.doneAt = Date.now();
    delete s.partial; (s.people || []).forEach((p) => { delete p.failed; });
    S.lastDone = { id: s.id, at: Date.now(), failed: true };
    save(); render();
    scheduleLegs();
    const next = orderedStops().find((x) => !x.done);
    if (next && mv) mv.panTo(next.lat, next.lng);
    if (navigator.vibrate) navigator.vibrate([20, 60, 20]);
    askFailReason(s);
  }



  function moveStop(id, dir) {
    if (S.route) {
      const o = S.route.order, i = o.indexOf(id), j = i + dir;
      if (i < 0 || j < 0 || j >= o.length) return;
      [o[i], o[j]] = [o[j], o[i]];
      S.route.legs = null; S.route.geometry = null; scheduleLegs();
    } else {
      const a = S.stops, i = a.findIndex((s) => s.id === id), j = i + dir;
      if (i < 0 || j < 0 || j >= a.length) return;
      [a[i], a[j]] = [a[j], a[i]];
    }
    save(); render();
  }

  function deleteStop(id, undoable) {
    const st = S.stops.find((x) => x.id === id);
    if (undoable && st) offerUndo(`Διαγράφηκε: ${title(st).split(',')[0]}`);
    S.stops = S.stops.filter((s) => s.id !== id);
    if (S.route) {
      S.route.order = S.route.order.filter((x) => x !== id);
      S.route.legs = null; S.route.geometry = null; scheduleLegs();
      if (!S.route.order.length) S.route = null;
    }
    save(); render();
  }


  // ---------- Αναίρεση ----------
  let undoSnap = null, undoT = null;
  function offerUndo(msg) {
    undoSnap = JSON.stringify(S);
    const t = $('toast');
    t.innerHTML = '';
    const span = document.createElement('span'); span.textContent = msg;
    const b = document.createElement('button'); b.className = 'toast-btn'; b.textContent = 'Αναίρεση';
    b.onclick = () => {
      if (!undoSnap) return;
      const keepSettings = S.settings;
      S = JSON.parse(undoSnap); S.settings = keepSettings; undoSnap = null;
      save(); render(); t.classList.add('hidden');
    };
    t.appendChild(span); t.appendChild(b);
    t.classList.remove('hidden'); t.classList.add('with-btn');
    clearTimeout(toastT); clearTimeout(undoT);
    undoT = setTimeout(() => { t.classList.add('hidden'); t.classList.remove('with-btn'); undoSnap = null; }, 5000);
  }

  // ---------- Σύρσιμο στη λίστα: δεξιά = Παραδόθηκε, αριστερά = Διαγραφή ----------
  // ---------- Αλλαγή σειράς με σύρσιμο (από τη λαβή ⋮⋮ δεξιά) ----------
  function setPendingOrder(ids) {
    if (S.route) {
      const done = S.route.order.filter((id) => !ids.includes(id));
      S.route.order = done.concat(ids);
      S.route.legs = null; S.route.geometry = null; scheduleLegs();
    } else {
      const byId = new Map(S.stops.map((x) => [x.id, x]));
      const rest = S.stops.filter((x) => !ids.includes(x.id));
      S.stops = ids.map((id) => byId.get(id)).filter(Boolean).concat(rest);
    }
    save(); render();
  }
  function attachDrag(li) {
    const h = li.querySelector('.drag-h');
    if (!h) return;
    h.addEventListener('click', (e) => { e.stopPropagation(); });
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const list = $('stops'), body = $('sheetBody');
      const rows = [...list.children];
      const from = rows.indexOf(li);
      const rects = rows.map((r) => r.getBoundingClientRect());
      const step = rects[from].height + (rows.length > 1 ? rects[1].top - rects[0].bottom : 0);
      const y0 = e.clientY, top0 = list.getBoundingClientRect().top;
      const shift = () => top0 - list.getBoundingClientRect().top; // πόσο ανέβηκε η λίστα (κύλιση ή/και άνοιγμα της κάρτας)
      let to = from, lastY = e.clientY, raf = null;
      li.classList.add('dragging');
      document.body.classList.add('reordering');
      try { h.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (navigator.vibrate) navigator.vibrate(10);
      const paint = () => {
        const sh = shift(), dy = lastY - y0 + sh;
        li.style.transform = `translateY(${dy}px)`;
        const center = rects[from].top + rects[from].height / 2 + dy - sh;
        to = from;
        rects.forEach((r, j) => {
          if (j === from) return;
          const mid = r.top - sh + r.height / 2;
          if (j > from && center > mid) to = Math.max(to, j);
          if (j < from && center < mid) to = Math.min(to, j);
        });
        rows.forEach((r, j) => {
          if (j === from) return;
          r.style.transform = (j > from && j <= to) ? `translateY(${-step}px)` : (j < from && j >= to) ? `translateY(${step}px)` : '';
        });
      };
      // κοντά στις άκρες της κάρτας: κύλιση μόνη της
      const tick = () => {
        // Το κάτω άκρο είναι αυτό που ΦΑΙΝΕΤΑΙ: η κάρτα συνεχίζει κάτω από την οθόνη. Όσο πιο άκρη, τόσο πιο γρήγορα.
        const top = body.getBoundingClientRect().top, bottom = window.innerHeight - barH();
        const speed = (d) => 3 + Math.min(1, d / 80) * 13;
        // μόνο προς τα εκεί που σέρνεις: αν την έπιασες ήδη στην άκρη, περιμένει να κουνηθείς
        if (lastY < top + 80 && lastY < y0 - 6) body.scrollTop -= speed(top + 80 - lastY);
        else if (lastY > bottom - 100 && lastY > y0 + 6 && list.getBoundingClientRect().bottom > bottom - 50) {
          const v = speed(lastY - bottom + 100);
          if (sheetState !== 'full' && !isLand()) { // πρώτα ανεβαίνει όλη η κάρτα, μετά κυλάει η λίστα
            const y = Math.max(snapY('full'), sheetY - v);
            if (y <= snapY('full')) setSheet('full', false); else applySheet(y, false);
          } else body.scrollTop += v;
        }
        paint();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      const move = (ev) => { lastY = ev.clientY; };
      const up = () => {
        cancelAnimationFrame(raf);
        h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up);
        document.body.classList.remove('reordering');
        rows.forEach((r) => { r.style.transform = ''; });
        li.classList.remove('dragging');
        const card = li.querySelector('.stop'); if (card) card.dataset.swiped = '1'; // να μην ανοίξει η στάση
        if (sheetState !== 'full' && !isLand()) setSheet(sheetState); // είχε μισοανέβει η κάρτα
        if (to !== from) {
          const ids = rows.map((r) => r.dataset.id);
          const [m] = ids.splice(from, 1); ids.splice(to, 0, m);
          // η θέση που διάλεξες μένει και στο «Από εδώ» / «Νέα σειρά»
          const st = S.stops.find((x) => x.id === m), after = ids.slice(to + 1).map((id) => S.stops.find((x) => x.id === id));
          if (st) {
            st.pin = after.every((x) => x && x.pin === 'end') ? 'end' : 1; delete st.prio;
            // όσες ήταν «στο τέλος» και πέρασε από κάτω τους ελεύθερη στάση, κρατούν απλώς τη θέση τους
            let tail = true;
            for (let k = ids.length - 1; k >= 0; k--) { const x = S.stops.find((q) => q.id === ids[k]); if (!x) continue; if (x.pin !== 'end') tail = false; else if (!tail) x.pin = 1; }
          }
          setPendingOrder(ids);
          toast(to === ids.length - 1 ? 'Θα μείνει τελευταία και στη νέα σειρά' : `Θα μείνει ${to + 1}η και στη νέα σειρά`);
          if (navigator.vibrate) navigator.vibrate(15);
        } else if (renderLater) render();
      };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
    });
  }

  function attachSwipe(li, s) {
    const card = li.querySelector('.stop');
    let x0 = 0, y0 = 0, dx = 0, mode = null;
    card.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; mode = e.target.closest('.drag-h') ? 'no' : null; card.style.transition = 'none'; }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      const ddx = e.touches[0].clientX - x0, ddy = e.touches[0].clientY - y0;
      if (!mode) {
        if (Math.abs(ddx) > 10 && Math.abs(ddx) > Math.abs(ddy) * 1.3) mode = 'swipe';
        else if (Math.abs(ddy) > 10) mode = 'no';
        else return;
      }
      if (mode !== 'swipe') return;
      e.preventDefault();
      dx = ddx;
      card.style.transform = `translateX(${dx}px)`;
      li.classList.toggle('sw-r', dx > 0); li.classList.toggle('sw-l', dx < 0);
      li.classList.toggle('sw-armed', Math.abs(dx) > 90);
    }, { passive: false });
    card.addEventListener('touchend', () => {
      card.style.transition = 'transform .2s';
      if (mode === 'swipe' && Math.abs(dx) > 90) {
        card.style.transform = `translateX(${dx > 0 ? '100%' : '-100%'})`;
        if (navigator.vibrate) navigator.vibrate(15);
        setTimeout(() => { if (dx > 0) markDone(s.id, !s.done, true); else deleteStop(s.id, true); }, 160);
      } else { card.style.transform = ''; li.classList.remove('sw-r', 'sw-l', 'sw-armed'); }
      if (mode === 'swipe') card.dataset.swiped = '1';
    });
    card.addEventListener('click', () => {
      if (card.dataset.swiped) { delete card.dataset.swiped; return; }
      openStop(s.id);
    });
  }

  // ---------- Καρτούλα πάνω στην πινέζα ----------
  function stopPopup(id) {
    const s = S.stops.find((x) => x.id === id);
    if (!s || !mv) return;
    const el = document.createElement('div');
    el.className = 'map-popup';
    const url = navUrl(s);
    el.innerHTML = `<div class="mp-title">${esc(title(s))}</div>
      ${s.pkgs > 1 ? `<div class="mp-note"><b>${ic('package')} ${pkgsText(s.pkgs)}</b></div>` : ''}
      ${whoText(s) ? `<div class="mp-note">${ic('user')} ${esc(whoText(s))}</div>` : ''}
      ${placeNote(s) ? `<div class="mp-note"><b>${ic('pin')} ${esc(placeNote(s))}</b></div>` : ''}
      ${s.note ? `<div class="mp-note">${ic('note')} ${esc(s.note)}</div>` : ''}
      <div class="mp-btns">
        <a class="btn btn-primary" data-a="nav" href="${esc(url)}"${url.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${ic('nav')}</a>
        <button class="btn ${s.done ? 'btn-ghost' : 'btn-success'}" data-a="done">${s.done ? ic('restore') : ic('check') + ' Παραδόθηκε'}</button>
        ${!s.done ? `<button class="btn btn-fail" data-a="fail">${ic('x')}</button>` : ''}
        ${s.phone ? `<a class="btn btn-ghost" href="tel:${esc(s.phone.replace(/\s/g, ''))}">${ic('phone')}</a>` : ''}
        <button class="btn btn-ghost" data-a="more">${ic('more')}</button>
      </div>`;
    el.querySelector('[data-a="done"]').onclick = () => { mv.closePopup(); markDone(s.id, !s.done, true); };
    el.querySelector('[data-a="more"]').onclick = () => { mv.closePopup(); openStop(s.id); };
    if (inApp()) bindNavLink(el.querySelector('[data-a="nav"]'), s);
    const pf = el.querySelector('[data-a="fail"]');
    if (pf) pf.onclick = () => { mv.closePopup(); markFailed(s.id); };
    mv.popup(s.lat, s.lng, el);
  }

  // ---------- Πακέτα 10 στάσεων για το Google Maps ----------
  function chunkLabel() {
    const list = orderedStops(), ch = nextChunk();
    if (!ch.length) return 'Google Maps';
    const a = list.indexOf(ch[0]) + 1, b = list.indexOf(ch[ch.length - 1]) + 1;
    return ch.length > 1 ? `Στάσεις ${a}–${b}` : `Στάση ${a}`;
  }
  function startBatch() {
    const ch = nextChunk();
    S.batch = { ids: ch.map((x) => x.id), label: chunkLabel() };
    save();
    setTimeout(render, 300);
  }
  function renderBatchBar(list) {
    const bar = $('batchBar');
    const b = S.batch;
    const open = b && b.ids.some((id) => { const x = list.find((y) => y.id === id); return x && !x.done; });
    bar.classList.toggle('hidden', !open);
    if (!open) return;
    const restAfter = list.filter((x) => !x.done && !b.ids.includes(x.id)).slice(0, GM_CHUNK);
    $('batchText').textContent = `Στο Google Maps: ${b.label}`;
    $('btnBatchDone').innerHTML = ic('check') + (restAfter.length ? ` Τελείωσα · Επόμενες ${restAfter.length}` : ' Τελείωσα αυτές');
    $('btnBatchDone').onclick = () => {
      offerUndo(`✓ ${b.label} παραδόθηκαν`);
      b.ids.forEach((id) => { const x = S.stops.find((y) => y.id === id); if (x && !x.done) { x.done = true; x.doneAt = Date.now(); } });
      S.batch = null; save(); render();
      if (nextChunk().length) { const url = googleFullRouteUrl(); startBatch(); openUrl(url); }
    };
    $('btnBatchCancel').onclick = () => { S.batch = null; save(); render(); };
  }

  // ---------- Δορυφόρος ----------
  $('btnSat').onclick = () => {
    S.settings.satellite = !S.settings.satellite; save();
    mv.setSatellite(S.settings.satellite);
    $('btnSat').classList.toggle('on', !!S.settings.satellite);
  };

  // ---------- Modal ----------
  function openModal(title, html, onMount) {
    $('modalTitle').textContent = title;
    $('modalBody').innerHTML = html;
    $('modal').classList.remove('hidden');
    if (onMount) onMount($('modalBody'));
  }
  function closeModal() { $('modal').classList.add('hidden'); $('modalBody').innerHTML = ''; }
  // Πληκτρολόγιο iPhone: το παράθυρο ανεβαίνει ακριβώς πάνω από το πληκτρολόγιο (αντί να κρύβεται από κάτω του)
  (function keyboardAware() {
    const vv = window.visualViewport;
    if (!vv) return;
    const upd = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      const open = kb > 80;
      document.body.classList.toggle('kb-open', open);
      const r = document.documentElement.style;
      r.setProperty('--vvh', vv.height + 'px');
      r.setProperty('--vvtop', vv.offsetTop + 'px');
      // απόσταση από το κάτω μέρος του παραθύρου ως την κορυφή του πληκτρολογίου → η κάρτα κάθεται ακριβώς από πάνω
      const m = $('modal');
      const mb = m && !m.classList.contains('hidden') ? m.getBoundingClientRect().bottom : window.innerHeight;
      r.setProperty('--kbpad', Math.max(0, mb - (vv.offsetTop + vv.height)) + 'px');
      if (open && m && !m.classList.contains('hidden')) {
        // το iPhone «σπρώχνει» όλη τη σελίδα προς τα πάνω όταν ανοίγει το πληκτρολόγιο — τη γυρίζουμε πίσω
        if (vv.offsetTop > 0 || window.scrollY > 0) requestAnimationFrame(() => { window.scrollTo(0, 0); if (document.scrollingElement) document.scrollingElement.scrollTop = 0; });
        const a = document.activeElement, sh = m.querySelector('.modal-sheet');
        if (a && sh && sh.contains(a)) setTimeout(() => {
          const ar = a.getBoundingClientRect(), sr = sh.getBoundingClientRect();
          if (ar.bottom > sr.bottom - 8) sh.scrollTop += ar.bottom - sr.bottom + 12;
          else if (ar.top < sr.top + 8) sh.scrollTop -= sr.top - ar.top + 12;
        }, 60);
      }
    };
    // όσο είναι ανοιχτό ένα παράθυρο, ΤΙΠΟΤΑ από πίσω δεν κάνει scroll (μόνο το περιεχόμενο του παραθύρου, αν δεν χωράει)
    document.addEventListener('touchmove', (e) => {
      const m = $('modal');
      if (!m || m.classList.contains('hidden')) return;
      const sh = m.querySelector('.modal-sheet');
      if (e.target.closest && e.target.closest('input, textarea')) return; // επιλογή κειμένου
      if (sh && sh.contains(e.target) && sh.scrollHeight > sh.clientHeight + 1) return;
      e.preventDefault();
    }, { passive: false });
    vv.addEventListener('resize', upd);
    vv.addEventListener('scroll', upd);
    upd();
  })();
  document.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeModal));

  function openStop(id) {
    const s = S.stops.find((x) => x.id === id);
    if (!s) return;
    if (mv) mv.setView(s.lat, s.lng, Math.max(mv.getZoom(), 15));
    openModal('Στάση', `
      <p class="stop-full">${esc(title(s))}</p>
      ${s.pkgs ? `<p class="pkg-line"><b class="pkg-badge${s.pkgs > 1 ? ' multi' : ''}">${ic('package')} ${pkgsText(s.pkgs)}</b></p>` : ''}
      ${(s.people || []).length ? `<ul class="people">${s.people.map((p) => `<li><span>${ic('user')} ${esc(p.name || '—')}${(p.pkgs || 1) > 1 || s.people.length > 1 ? ` <b>· ${pkgsText(p.pkgs || 1)}</b>` : ''}</span>${p.phone ? `<a class="btn btn-ghost" href="tel:${esc(p.phone.replace(/\s/g, ''))}">${ic('phone')} ${esc(p.phone)}</a>` : ''}</li>`).join('')}</ul>` : ''}
      ${s.orig ? `<p class="muted small">Στον χάρτη: ${esc(s.label)}${s.exact === false ? ' <b class="approx">(κατά προσέγγιση — δεν βρέθηκε ο ακριβής αριθμός)</b>' : ''}</p>` : ''}
      <button class="btn btn-ghost btn-block" id="mAddr">${ic('note')} Αλλαγή διεύθυνσης</button>
      <button class="btn btn-ghost btn-block" id="mFix">${ic('locate')} Λάθος θέση; Διόρθωση</button>
      <button class="btn btn-ghost btn-block" id="mType">${ic('note')} Είδος: <b>${esc((STOP_TYPES.find((x) => x.k === stopTypeOf(s)) || {}).t || '')}</b> — αλλαγή</button>
      <div class="grid2">
        <a class="btn btn-primary" id="mNav" href="${esc(navUrl(s))}"${navUrl(s).startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${ic('nav')} Πλοήγηση</a>
        <button class="btn ${s.done ? 'btn-ghost' : 'btn-success'}" id="mDone">${s.failed ? ic('restore') + ' Επαναφορά' : (s.done ? ic('restore') + ' Δεν παραδόθηκε' : ic('check') + ' Παραδόθηκε')}</button>
      </div>
      ${!s.done ? `<button class="btn btn-fail btn-block" id="mFail">${ic('x')} Αποτυχία παράδοσης</button>` : ''}
      ${s.failed ? `<p class="fail-txt small">✗ Αποτυχημένη παράδοση — εκτός δρομολογίου. Πάτα «Επαναφορά» για να μπει ξανά.</p>
        <div class="field"><span>Λόγος αποτυχίας</span><div class="rb-chips in-modal" id="mReason">${FAIL_REASONS.map((r) => `<button data-r="${esc(r)}" class="${(s.failReason === r || (r === 'Άλλο' && s.failReason && !FAIL_REASONS.includes(s.failReason))) ? 'on' : ''}">${esc(r === 'Άλλο' && s.failReason && !FAIL_REASONS.includes(s.failReason) ? s.failReason : r)}</button>`).join('')}</div></div>` : ''}
      ${!s.done ? `<div class="field"><span>Θέση στη σειρά (ισχύει στην επόμενη βελτιστοποίηση)</span>
        <div class="mm-seg prio-seg" id="mPrio">
          <button data-p="first" class="${s.prio === 'first' ? 'on' : ''}">Πρώτα</button>
          <button data-p="" class="${!s.prio && !s.pin ? 'on' : ''}">Κανονικά</button>
          <button data-p="last" class="${s.prio === 'last' ? 'on' : ''}">Τελευταία</button>
        </div>${s.pin ? '<p class="muted small" id="mPinInfo">Την έσυρες εσύ εδώ και κρατάει τη θέση της. Πάτα «Κανονικά» για να μπαίνει πάλι όπου συμφέρει.</p>' : ''}</div>` : ''}
      <label class="field"><span>Σημείωση διεύθυνσης (τη θυμάμαι και τις επόμενες φορές)</span><input id="mPlaceNote" type="text" maxlength="200" value="${esc(placeNote(s))}" placeholder="π.χ. πίσω πόρτα, κουδούνι 2"></label>
      <label class="field"><span>Σημείωση μόνο για σήμερα</span><input id="mNote" type="text" value="${esc(s.note)}" placeholder="π.χ. θα είναι εκεί μετά τις 14:00"></label>
      <label class="field"><span>Τηλέφωνο</span><input id="mPhone" type="tel" value="${esc(s.phone)}" placeholder="69…"></label>
      ${s.phone ? `<a class="btn btn-ghost btn-block" href="tel:${esc(s.phone.replace(/\s/g, ''))}">${ic('phone')} Κλήση ${esc(s.phone)}</a>` : ''}
      <button class="btn btn-danger btn-block" id="mDel">${ic('trash')} Διαγραφή στάσης</button>`, (b) => {
      const persist = () => { setPlaceNote(s, b.querySelector('#mPlaceNote').value); s.note = b.querySelector('#mNote').value.trim(); s.phone = b.querySelector('#mPhone').value.trim(); save(); render(); };
      b.querySelector('#mNote').addEventListener('change', persist);
      b.querySelector('#mPlaceNote').addEventListener('change', persist);
      b.querySelector('#mPhone').addEventListener('change', persist);
      b.querySelector('#mDone').onclick = () => { persist(); markDone(s.id, !s.done, true); closeModal(); };
      bindNavLink(b.querySelector('#mNav'), s);
      const mf = b.querySelector('#mFail');
      if (mf) mf.onclick = () => { persist(); closeModal(); markFailed(s.id); };
      b.querySelector('#mDel').onclick = () => { deleteStop(s.id, true); closeModal(); };
      b.querySelector('#mFix').onclick = () => { persist(); fixStopPlace(s.id); };
      b.querySelector('#mAddr').onclick = () => { persist(); changeStopAddress(s.id); };
      b.querySelectorAll('#mReason [data-r]').forEach((bt) => { bt.onclick = () => { if (setFailReason(s, bt.dataset.r)) openStop(s.id); }; });
      b.querySelector('#mType').onclick = () => {
        persist();
        stopTypeDialog(Object.assign({ title: 'Είδος στάσης', label: title(s), okText: 'Αποθήκευση' }, stopTypeValues(s)), (v) => {
          applyStopType(s, v); save(); render(); toast('Αποθηκεύτηκε'); openStop(s.id);
        });
      };
      b.querySelectorAll('#mPrio button').forEach((bt) => { bt.onclick = () => {
        if (bt.dataset.p) s.prio = bt.dataset.p; else delete s.prio;
        delete s.pin;
        const pi = b.querySelector('#mPinInfo'); if (pi) pi.remove();
        save(); render();
        b.querySelectorAll('#mPrio button').forEach((x) => x.classList.toggle('on', x === bt));
        if (S.route) toast('Πάτα «Νέα σειρά» (ή «Από εδώ») για να ισχύσει');
      }; });
    });
  }

  // Πολλές στάσεις στο ίδιο σημείο
  function groupPopup(ids) {
    const list = orderedStops();
    const ss = ids.map((id) => S.stops.find((x) => x.id === id)).filter(Boolean);
    openModal(`${ss.length} στάσεις στο ίδιο σημείο`, `
      <ul class="group-list">${ss.map((s) => `<li><button class="btn btn-ghost btn-block grp-item" data-id="${s.id}">
        <span class="num">${S.route ? list.findIndex((x) => x.id === s.id) + 1 : '•'}</span>
        <span class="grp-txt"><b>${esc(title(s))}</b>${whoText(s) ? `<small>${esc(whoText(s))}</small>` : ''}${s.exact === false ? `<small class="approx">${ic('alert')} κατά προσέγγιση</small>` : ''}</span></button></li>`).join('')}</ul>
      <p class="muted small">Αν είναι διαφορετικές διευθύνσεις, κάποια μπήκε σε λάθος θέση: πάτα τη και «Λάθος θέση; Διόρθωση».</p>`, (b) => {
      b.querySelectorAll('.grp-item').forEach((bt) => { bt.onclick = () => openStop(bt.dataset.id); });
    });
  }

  // Αλλαγή διεύθυνσης στάσης: νέα διεύθυνση (π.χ. ο πελάτης ζήτησε αλλού), κρατά πελάτη, δέματα, σημείωση, σειρά
  function changeStopAddress(id) {
    const s = S.stops.find((x) => x.id === id);
    if (!s) return;
    let inp = null;
    pickPlace('Αλλαγή διεύθυνσης', `<p class="small">Τώρα: <b>${esc(title(s))}</b></p>
      <p class="muted small">Γράψε τη νέα διεύθυνση και διάλεξε το σωστό αποτέλεσμα. Ο πελάτης, τα δέματα και η σημείωση μένουν ίδια.</p>`,
    (it) => {
      const typed = inp ? inp.value.trim() : '';
      s.orig = typed && /\d/.test(typed) ? typed : it.label;
      s.label = it.label; s.lat = it.lat; s.lng = it.lng; s.exact = it.exact !== false;
      if (S.route) { S.route.legs = null; S.route.geometry = null; scheduleLegs(); }
      save(); render();
      if (mv) mv.setView(s.lat, s.lng, Math.max(mv.getZoom(), 16));
      toast('Η διεύθυνση άλλαξε' + (S.route ? ' — πάτα «Νέα σειρά» αν θες να ξαναβγεί η σειρά' : ''));
    },
    (b) => {
      inp = b.querySelector('#pSearch');
      inp.value = title(s).replace(/\s*\b\d{3}\s?\d{2}\b/, '').replace(/[,\s]+$/, '');
      inp.focus(); inp.select();
    });
  }

  // Διόρθωση θέσης στάσης: νέα αναζήτηση (προσυμπληρωμένη) ή «πάτα στον χάρτη»
  function fixStopPlace(id) {
    const s = S.stops.find((x) => x.id === id);
    if (!s) return;
    const apply = (lat, lng, label) => {
      s.lat = lat; s.lng = lng; s.label = label || s.label; s.exact = true;
      geoRemember(s.orig || s.label, { lat, lng, label: s.label }, true); // την επόμενη φορά μπαίνει κατευθείαν εδώ
      if (S.route) { S.route.legs = null; S.route.geometry = null; scheduleLegs(); }
      save(); render();
      if (mv) mv.setView(lat, lng, Math.max(mv.getZoom(), 16));
      toast('Η θέση διορθώθηκε');
    };
    pickPlace('Διόρθωση θέσης', `<p class="small"><b>${esc(title(s))}</b></p>
      <p class="muted small">Γράψε τη διεύθυνση πιο απλά (π.χ. μόνο «Κνωσού 10, Ηράκλειο») και διάλεξε το σωστό αποτέλεσμα —
      ή πάτα το κουμπί και μετά πάτα στο σωστό σημείο πάνω στον χάρτη.</p>
      <button class="btn btn-ghost btn-block" id="fixOnMap">${ic('map')} Θα το δείξω στον χάρτη</button>`,
    (it) => apply(it.lat, it.lng, it.label),
    (b) => {
      const inp = b.querySelector('#pSearch');
      inp.value = cleanQuery(title(s)).replace(/\s*\b\d{3}\s?\d{2}\b/, '').replace(/[,\s]+$/, '');
      inp.dispatchEvent(new Event('input'));
      b.querySelector('#fixOnMap').onclick = () => {
        closeModal(); setSheet('peek');
        if (mv) mv.setView(s.lat, s.lng, Math.max(mv.getZoom(), 16));
        toast('Πάτα στο σωστό σημείο στον χάρτη');
        pendingFix = (lat, lng) => apply(lat, lng);
      };
    });
  }
  let pendingFix = null;

  // Επιλογή σημείου (για αφετηρία / τέλος)
  // std = true: δείχνει και «Εδώ που είμαι», «Θα το δείξω στον χάρτη» και τα αποθηκευμένα σημεία (π.χ. Αποθήκη)
  function savePlace(it, name) {
    S.places = (S.places || []).filter((x) => x.name !== name);
    S.places.unshift({ name, label: name, lat: it.lat, lng: it.lng });
    S.places = S.places.slice(0, 8); save();
  }
  // Ζητά όνομα για ένα σημείο που δόθηκε με GPS/χάρτη· με όνομα αποθηκεύεται για την επόμενη φορά
  async function namedPlace(lat, lng) {
    const name = (prompt('Δώσε ένα όνομα για να το θυμάμαι (π.χ. Αποθήκη, Σπίτι).\nΆφησέ το κενό αν είναι μόνο για σήμερα.', '') || '').trim();
    const it = { label: name || await reverseGeocode(lat, lng), lat, lng, exact: true };
    if (name) savePlace(it, name);
    return it;
  }
  function parseLatLng(q) {
    const m = q.match(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/) || q.match(/@(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})/) || q.match(/[?&](?:q|ll|query|destination)=(-?\d{1,2}\.\d{3,})(?:,|%2C)\s*(-?\d{1,3}\.\d{3,})/i) ||
      q.match(/^\s*\(?(-?\d{1,2}\.\d{3,})\s*[,;\s]\s*(-?\d{1,3}\.\d{3,})\)?\s*$/);
    if (!m) return null;
    const lat = +m[1], lng = +m[2];
    return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  }
  function pickPlace(title, extraHtml, onPick, onMount, std) {
    const places = std ? (S.places || []) : [];
    openModal(title, `${extraHtml || ''}
      ${std ? `${places.length ? `<div class="place-list">${places.map((pl, i) => `<span class="place-chip"><button class="place-go" data-i="${i}">${ic('home')} ${esc(pl.name)}</button><button class="place-del" data-i="${i}" aria-label="Διαγραφή">✕</button></span>`).join('')}</div>` : ''}
      <div class="grid2">
        <button class="btn btn-ghost" id="pHere">${ic('locate')} Εδώ που είμαι</button>
        <button class="btn btn-ghost" id="pMap">${ic('map')} Στον χάρτη</button>
      </div>` : ''}
      <div class="search-wrap"><input id="pSearch" type="search" placeholder="Αναζήτηση διεύθυνσης ή επιχείρησης…" autocomplete="off"></div>
      <ul id="pRes" class="suggestions static"></ul>`, (b) => {
      if (std) {
        b.querySelectorAll('.place-go').forEach((bt) => { bt.onclick = () => { const pl = places[+bt.dataset.i]; onPick({ label: pl.label, lat: pl.lat, lng: pl.lng, exact: true }); closeModal(); }; });
        b.querySelectorAll('.place-del').forEach((bt) => { bt.onclick = () => { S.places.splice(+bt.dataset.i, 1); save(); bt.parentNode.remove(); }; });
        b.querySelector('#pHere').onclick = async () => {
          try {
            const pos = myPos || await getPosition(8000);
            closeModal(); onPick(await namedPlace(pos.lat, pos.lng));
          } catch (e) { toast('Δεν βρέθηκε η θέση σου'); }
        };
        b.querySelector('#pMap').onclick = () => {
          closeModal(); setSheet('peek');
          toast('Πάτα στο σημείο πάνω στον χάρτη');
          pendingFix = async (lat, lng) => onPick(await namedPlace(lat, lng));
        };
      }
      const inp = b.querySelector('#pSearch'), res = b.querySelector('#pRes');
      let t = null, seq = 0;
      inp.addEventListener('input', () => {
        clearTimeout(t);
        const q = inp.value.trim();
        if (q.length < 3) { res.innerHTML = ''; return; }
        // συντεταγμένες («35.3387, 25.1442») ή ολόκληρος σύνδεσμος Google Maps με συντεταγμένες
        const ll = parseLatLng(q);
        if (ll) {
          ++seq; res.innerHTML = '';
          const li = document.createElement('li');
          li.textContent = `Σημείο ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)} — πάτα για επιλογή`;
          li.onclick = async () => { closeModal(); if (mv) mv.setView(ll.lat, ll.lng, 16); onPick(std ? await namedPlace(ll.lat, ll.lng) : { label: await reverseGeocode(ll.lat, ll.lng), lat: ll.lat, lng: ll.lng, exact: true }); };
          res.appendChild(li);
          return;
        }
        if (/maps\.app\.goo\.gl|goo\.gl\/maps/i.test(q)) { ++seq; res.innerHTML = '<li class="muted">Ο σύντομος σύνδεσμος δεν διαβάζεται από εδώ. Στο Google Maps πάτα παρατεταμένα στο σημείο, αντίγραψε τις συντεταγμένες που βγαίνουν πάνω (π.χ. 35.33870, 25.14420) και κόλλησέ τες εδώ.</li>'; return; }
        t = setTimeout(async () => {
          const my = ++seq;
          try {
            let r = [];
            try { r = await geocode(q); } catch (e) { /* δοκιμάζουμε και τη Google */ }
            // με κλειδί Google: βρίσκει και επιχειρήσεις/σημεία που δεν έχει ο δωρεάν χάρτης
            if (googleEnabled() && q.length >= 5) {
              const g = await googleGeocode(q, searchBias()).catch(() => null);
              if (g && !r.some((x) => RootingGeo.distKm(x, g) < 0.03)) r.unshift(g);
            }
            if (my !== seq) return;
            res.innerHTML = r.length ? '' : '<li class="muted">Δεν βρέθηκε — δοκίμασε «Στον χάρτη» ή «Εδώ που είμαι»</li>';
            r.forEach((it) => {
              const li = document.createElement('li');
              li.textContent = it.label;
              li.onclick = () => { onPick(it); closeModal(); };
              res.appendChild(li);
            });
          } catch (e) { toast('Δεν υπάρχει σύνδεση'); }
        }, 350);
      });
      if (onMount) onMount(b);
    });
  }

  $('startRow').onclick = () => pickPlace('Αφετηρία',
    `<button class="btn btn-ghost btn-block" id="useGps">${ic('locate')} Χρήση τρέχουσας τοποθεσίας</button>`,
    (it) => { S.start = it; invalidateRoute(); save(); render(); fitAll(); },
    (b) => { b.querySelector('#useGps').onclick = () => { S.start = null; invalidateRoute(); save(); render(); closeModal(); }; }, true);

  $('endRow').onclick = () => pickPlace('Τέλος διαδρομής',
    `<button class="btn btn-ghost btn-block" id="endOpen">Όπου τελειώσει η τελευταία στάση</button>
     <button class="btn btn-ghost btn-block" id="endCycle">${ic('home')} Επιστροφή στην αφετηρία</button>
     <p class="muted small">…ή διάλεξε συγκεκριμένο σημείο τέλους:</p>`,
    (it) => { S.endMode = 'fixed'; S.end = it; endChanged(); toast('Τέλος διαδρομής: ' + it.label.split(',')[0]); },
    (b) => {
      b.querySelector('#endOpen').onclick = () => { S.endMode = 'open'; S.end = null; endChanged(); closeModal(); };
      b.querySelector('#endCycle').onclick = () => { S.endMode = 'cycle'; S.end = null; endChanged(); closeModal(); };
    }, true);
  // Άλλαξε το τέλος: αν υπάρχει ήδη δρομολόγιο, ξαναβγαίνει η σειρά για τις στάσεις που μένουν (οι παραδομένες μένουν ως έχουν)
  function endChanged() {
    save(); render();
    if (S.route && S.stops.some((x) => !x.done)) optimize(); else { invalidateRoute(); save(); render(); fitAll(); }
  }

  // ---------- Μαζική εισαγωγή ----------
  $('btnPaste').onclick = () => openModal('Λίστα διευθύνσεων', `
    <p class="muted small">Μία διεύθυνση σε κάθε γραμμή. Μπορείς να κάνεις αντιγραφή από Excel, Σημειώσεις, Viber κ.λπ.<br>Βάλε και περιοχή/πόλη για καλύτερο αποτέλεσμα (π.χ. «Ερμού 10, Αθήνα»).</p>
    <textarea id="bulk" rows="8" placeholder="Ερμού 10, Αθήνα&#10;Πατησίων 76, Αθήνα&#10;Λεωφ. Κηφισίας 120, Μαρούσι"></textarea>
    <button class="btn btn-primary btn-block" id="bulkGo">Προσθήκη</button>
    <div id="bulkLog" class="bulk-log"></div>`, (b) => {
    b.querySelector('#bulkGo').onclick = async () => {
      const lines = b.querySelector('#bulk').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return;
      const log = b.querySelector('#bulkLog');
      const btn = b.querySelector('#bulkGo');
      btn.disabled = true;
      if (!myPos) { btn.textContent = 'Εντοπισμός θέσης…'; try { await getPosition(6000); } catch (e) { /* συνεχίζουμε χωρίς */ } }
      const out = await geocodeBatch(lines.map((l) => ({ addr: l })), (t) => { btn.textContent = t; });
      doneAdding(b, btn, ['#bulk', 'p.muted.small']);
      showBatchResult(log, btn, out);
    };
  });



  // ---------- Μαζικός εντοπισμός (λίστα / screenshot) ----------
  // 1ος γύρος: κανονική αναζήτηση. Μετά βρίσκουμε την περιοχή όπου έπεσαν οι περισσότερες στάσεις
  // και ξαναψάχνουμε εκεί όσες δεν βρέθηκαν ή έπεσαν πολύ μακριά (π.χ. ίδιος δρόμος σε άλλη πόλη).
  function median(a) { const b = a.slice().sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; }
  async function geocodeBatch(entries, progress) {
    const res = new Array(entries.length).fill(null);
    let netErr = 0;
    const pause = () => new Promise((r) => setTimeout(r, photonTrouble > 0 ? 1500 : 350));
    // Με Google: 5 αναζητήσεις ταυτόχρονα χωρίς παύση. Χωρίς Google: μία-μία (η δωρεάν υπηρεσία μπλοκάρει)
    const par = googleEnabled() ? 5 : 1;
    let next = 0, doneN = 0;
    const lane = async () => {
      while (next < entries.length) {
        const i = next++;
        try { res[i] = await geocodeSmart(entries[i].addr); } catch (e) { res[i] = null; entries[i].err = true; }
        doneN++; progress(`Εντοπισμός ${doneN}/${entries.length}…`);
        if (par === 1) await pause();
      }
    };
    progress(`Εντοπισμός 0/${entries.length}…`);
    await Promise.all(Array.from({ length: Math.min(par, entries.length) }, lane));
    const pts = res.filter(Boolean).concat(S.stops.filter((s) => !s.done));
    if (pts.length >= 2) {
      const center = { lat: median(pts.map((p) => p.lat)), lng: median(pts.map((p) => p.lng)) };
      const redo = entries.map((_, i) => i).filter((i) => !res[i] || RootingGeo.distKm(center, res[i]) > 40);
      for (let n = 0; n < redo.length; n++) {
        const i = redo[n];
        progress(`Δεύτερη προσπάθεια ${n + 1}/${redo.length}…`);
        try {
          const r = await geocodeSmart(entries[i].addr, center);
          if (r) { res[i] = r; entries[i].err = false; }
          else if (res[i]) res[i] = null; // ήταν σε λάθος πόλη
        } catch (e) { entries[i].err = true; }
        await pause();
      }
    }
    const failed = [];
    let added = 0;
    entries.forEach((e, i) => {
      const r = res[i];
      if (!r) { failed.push(e); if (e.err) netErr++; return; }
      if (e.hub) { S.stops.push(hubStop(e.hub, e.addr, r)); rememberHub(e.hub, e.addr, r); added++; return; }
      if (e.pickup) { S.stops.push(pickupStop(e, r)); added++; return; }
      const people = (e.people || []).map((p) => ({ name: p.name, phone: p.phone, pkgs: p.pkgs || 1 }));
      S.stops.push({ id: uid(), label: r.label, lat: r.lat, lng: r.lng, note: people.length ? '' : (e.name || ''), phone: e.phone || '', orig: e.addr, exact: r.exact, done: false,
        pkgs: e.pkgs || (people.length ? people.reduce((a, p) => a + p.pkgs, 0) : undefined), people: people.length ? people : undefined, codes: e.codes || undefined, store: e.store || undefined });
      added++;
    });
    if (added) { invalidateRoute(); save(); render(); fitAll(); }
    return { added, failed, netErr };
  }

  function doneAdding(b, btn, hideSel) {
    hideSel.forEach((sel) => b.querySelectorAll(':scope > ' + sel).forEach((el) => { el.style.display = 'none'; }));
    btn.style.display = 'none';
    btn.disabled = true;
  }
  // Αποτέλεσμα + κουμπί «Ξαναδοκίμασε» για όσες δεν βρέθηκαν
  function showBatchResult(logEl, btn, out, rerun) {
    const { added, failed, netErr } = out;
    logEl.innerHTML = `<p>✓ Προστέθηκαν ${added} στάσεις.</p>` + (failed.length ? `
      <p class="err">Δεν βρέθηκαν στον χάρτη (${failed.length}):</p>
      <ul class="failed-list">${failed.map((f, i) => {
        const r = rejected.get(f.addr);
        return `<li>${esc(f.addr)}${r ? `<div class="sugg">Google: ${esc(r.label)} <button class="btn btn-ghost sugg-btn" data-i="${i}">${ic('check')} Αυτό είναι</button></div>` : ''}</li>`;
      }).join('')}</ul>
      ${netErr ? `<p class="muted small">⚠️ Η υπηρεσία αναζήτησης δεν απαντούσε για ${netErr} από αυτές. Περίμενε λίγο και πάτα «Ξαναδοκίμασε».</p>` : ''}
      <button class="btn btn-ghost btn-block" id="retryFailed">${ic('repeat')} Ξαναδοκίμασε όσες δεν βρέθηκαν</button>
      <p class="muted small">Όσες δεν βρίσκονται ούτε έτσι, λείπουν από τον δωρεάν χάρτη. Πρόσθεσέ τες από την αναζήτηση γράφοντας μόνο τον δρόμο ή πάτα παρατεταμένα στο σημείο πάνω στον χάρτη.</p>` : '');
    logEl.querySelectorAll('.sugg-btn').forEach((bt) => {
      bt.onclick = () => {
        const f = failed[+bt.dataset.i], r = rejected.get(f.addr);
        if (!r) return;
        S.stops.push({ id: uid(), label: r.label, lat: r.lat, lng: r.lng, note: f.name || '', phone: f.phone || '', orig: f.addr, exact: r.exact, done: false });
        rejected.delete(f.addr);
        invalidateRoute(); save(); render();
        bt.closest('li').remove();
        toast('Προστέθηκε: ' + f.addr.split(',')[0]);
      };
    });
    if (failed.length) {
      logEl.querySelector('#retryFailed').onclick = async () => {
        logEl.querySelector('#retryFailed').disabled = true;
        failed.forEach((f) => { f.err = false; });
        const rb = logEl.querySelector('#retryFailed');
        const again = await geocodeBatch(failed, (t) => { rb.textContent = t; });
        again.added += added;
        showBatchResult(logEl, btn, again, rerun);
      };
    } else setTimeout(closeModal, 600);
  }

  // ---------- Διευθύνσεις από screenshot ----------
  // Δύο χωριστά κουμπιά: «Screenshot» (ο παλιός τρόπος, μόνο εικόνες) και «Βίντεο» (εγγραφή οθόνης)
  $('btnShot').onclick = () => { $('shotInput').value = ''; $('shotInput').click(); };
  $('btnVideo').onclick = () => { $('videoInput').value = ''; $('videoInput').click(); };
  $('shotInput').addEventListener('change', (e) => importShots(Array.from(e.target.files || []), false));
  $('videoInput').addEventListener('change', (e) => importShots(Array.from(e.target.files || []), true));
  async function importShots(files, asVideo) {
    if (!files.length) return;
    // Βίντεο (εγγραφή οθόνης): γίνεται λίγα καθαρά καρέ, που διαβάζονται όπως τα screenshots
    let videoGaps = 0, fromVideo = 0;
    const videoFrames = new Set();
    const isVideo = (f) => asVideo && !/^image\//.test(f.type);
    if (asVideo && files.some(isVideo)) {
      const out = [];
      try {
        for (const f of files) {
          if (!isVideo(f)) { out.push(f); continue; }
          busy(true, 'Κοιτάζω το βίντεο…');
          const r = await RootingVideo.extractFrames(f, (p) => busy(true, `Κοιτάζω το βίντεο… ${Math.round(p * 100)}%`));
          out.push(...r.files); r.files.forEach((x) => videoFrames.add(x)); videoGaps += r.gaps; fromVideo += r.files.length;
        }
      } catch (err) {
        console.error(err); busy(false);
        toast('Δεν ήταν δυνατή η ανάγνωση του βίντεο: ' + err.message);
        return;
      }
      files = out;
      if (!files.length) { busy(false); toast('Δεν βρέθηκαν καρέ στο βίντεο'); return; }
    }
    const found = [], perImage = [], allAmbig = [];
    try {
      // 2 screenshots ταυτόχρονα (όταν είναι 3+), η σειρά διατηρείται για την ένωση κομμένων καρτελών
      const results = new Array(files.length);
      let nextIdx = 0, doneN = 0;
      if (S.settings.googleKey && S.settings.visionOcr) await paidGate('vision');
      const useVision = visionOn();
      let visionFail = null, viaGoogle = 0;
      const lanes = useVision ? Math.min(4, files.length) : (files.length >= 3 ? 2 : 1);
      busy(true, files.length > 1 ? `Διαβάζω ${files.length} εικόνες…` : 'Διαβάζω την εικόνα…');
      const lane = async (slot) => {
        while (nextIdx < files.length) {
          const i = nextIdx++;
          results[i] = await RootingOCR.recognize(files[i], (m) => {
            if (/loading|initializ/.test(m.status) && !doneN) busy(true, 'Προετοιμασία αναγνώρισης κειμένου…\n(μόνο την πρώτη φορά αργεί)');
            else if (files.length === 1 && m.status === 'recognizing text') busy(true, `Διαβάζω την εικόνα… ${Math.round((m.progress || 0) * 100)}%`);
          }, slot % 2, useVision && !visionFail && visionOn() ? { key: S.settings.googleKey } : null);
          if (results[i].via === 'google') { viaGoogle++; countVision(1); }
          else if (results[i].visionError && !visionFail) visionFail = results[i].visionError; // μία αποτυχία -> οι υπόλοιπες στο κινητό
          doneN++;
          if (files.length > 1) busy(true, `Διαβάζω εικόνες… ${doneN}/${files.length}`);
        }
      };
      await Promise.all(Array.from({ length: lanes }, (_, k) => lane(k)));
      results.forEach(({ text, ambig }, i) => {
        const r = RootingOCR.extractImage(text);
        if (videoFrames.has(files[i]) && r && !Array.isArray(r)) r.video = true; // καρέ βίντεο: άλλος τρόπος ένωσης (βλ. mergeAcross)
        perImage.push(r); allAmbig.push(...ambig);
      });
      if (visionFail) toast('Η ανάγνωση Google δεν δούλεψε (' + String(visionFail).slice(0, 80) + ') — διάβασα στο κινητό');
      if (videoGaps) toast(`Σε ${videoGaps === 1 ? 'ένα σημείο' : videoGaps + ' σημεία'} το βίντεο κύλησε πολύ γρήγορα — έλεγξε τη μέτρηση καρτών (ή ξαναγράψε πιο αργά)`);
    } catch (err) {
      console.error(err);
      busy(false);
      toast('Δεν ήταν δυνατή η ανάγνωση: ' + err.message);
      return;
    }
    busy(false);
    // ίδια διεύθυνση = μία στάση (με όλους τους πελάτες/δέματα), επικαλύψεις screenshots μετράνε μία φορά
    found.push(...RootingOCR.groupCards(RootingOCR.fixAreas(RootingOCR.applyAmbig(RootingOCR.mergeAcross(perImage), allAmbig))));
    const items = found.map((g) => {
      const m = matchExisting(g);
      return Object.assign({}, g, { dup: !!(m && m.dup), mergeInto: m && !m.dup ? m.stop.id : null });
    });
    reviewFound(items, perImage.some((x) => x && x.depot), fromVideo ? files.filter((f) => videoFrames.has(f)) : null);
  }

  // Υπάρχει ήδη στάση στην ίδια διεύθυνση; dup = ίδια δέματα (κωδικοί/ονόματα), αλλιώς θα προστεθούν σε αυτήν
  function matchExisting(g) {
    if (g.pickup) {
      const st = S.stops.find((x) => !x.failed && !x.done && x.pickup && RootingOCR.key(x.pickup.name) === RootingOCR.key(g.pickup.name) && RootingOCR.key(x.orig || '') === RootingOCR.key(g.address));
      return st ? { stop: st, dup: true } : null;
    }
    if (g.hub) {
      const st = S.stops.find((x) => !x.failed && !x.done && x.hub && hubKey(x.hub) === hubKey(g.hub));
      return st ? { stop: st, dup: true } : null;
    }
    const k = RootingOCR.addrKey(g.address);
    if (k.length < 4) return null;
    const st = S.stops.find((x) => !x.failed && RootingOCR.addrKey(x.orig || x.label) === k);
    if (!st) return null;
    const stCodes = st.codes || [];
    const names = (st.people || []).map((p) => RootingOCR.key(p.name)).concat([RootingOCR.key(st.note || '')]);
    const dup = (stCodes.length && (g.codes || []).length) ? RootingOCR.codesOverlap(stCodes, g.codes)
      : (g.people || []).every((p) => names.includes(RootingOCR.key(p.name)));
    return { stop: st, dup };
  }
  function pkgsText(n) { return n === 1 ? '1 δέμα' : `${n} δέματα`; }
  // ---------- Locker / Clever Point ----------
  // Η καρτέλα τους δεν έχει διεύθυνση: τη γράφει ο χρήστης μία φορά και τη θυμόμαστε ανά όνομα σημείου.
  function hubKind(h) { return h.kind === 'locker' ? 'Locker' : 'Clever Point'; }
  function hubKey(h) { return h.kind + ':' + RootingOCR.key(h.name || ''); }
  function hubMem(h) { return (S.hubs || {})[hubKey(h)] || null; }
  function rememberHub(h, addr, r) {
    S.hubs = S.hubs || {};
    S.hubs[hubKey(h)] = { addr, lat: r.lat, lng: r.lng, label: r.label, exact: r.exact !== false };
    save();
  }
  // Παραλαβή από κατάστημα: ξεχωριστή στάση με ωράριο και πλήθος πακέτων προς παραλαβή
  function pickupNote(pu) { return [pu.pkgs ? pu.pkgs + (pu.pkgs === 1 ? ' πακέτο' : ' πακέτα') + ' για παραλαβή' : '', pu.info || ''].filter(Boolean).join(' · '); }
  function pickupStop(e, r) {
    const pu = e.pickup;
    return { id: uid(), label: r.label, lat: r.lat, lng: r.lng, note: pickupNote(pu), phone: e.phone || '', orig: e.addr, exact: r.exact !== false, done: false,
      pickup: { name: pu.name || '', window: pu.window || '', pkgs: pu.pkgs || 0 }, people: [{ name: pu.name || 'Κατάστημα', phone: e.phone || '', pkgs: 1 }] };
  }
  function hubNote(h) { return [h.pickup ? 'Παραλαβή: ' + h.pickup : '', h.ret ? 'Επιστροφή: ' + h.ret : ''].filter(Boolean).join(' · '); }
  function hubStop(h, addr, r) {
    return { id: uid(), label: r.label, lat: r.lat, lng: r.lng, note: hubNote(h), phone: '', orig: addr, exact: r.exact !== false, done: false,
      hub: { kind: h.kind, name: h.name || '' }, pkgs: h.deliver || undefined, people: [{ name: h.name || hubKind(h), phone: '', pkgs: h.deliver || 1 }] };
  }
  // «Μαρία (2) · Νίκος (1)» ή η σημείωση για παλιές στάσεις
  function whoText(s) {
    if (s.hub) return hubKind(s.hub) + (s.hub.name ? ' · ' + s.hub.name : '');
    if (s.store) { const pp = (s.people || []).filter((p) => p.name); const nm = pp.length ? pp[0].name : (s.note || ''); return 'Κατάστημα' + (nm ? ' · ' + nm : '') + (s.pkgs > 1 ? ` (${s.pkgs})` : ''); }
    if (s.pickup) return 'Παραλαβή' + (s.pickup.window ? ' ' + s.pickup.window : '') + (s.pickup.name ? ' · ' + s.pickup.name : '');
    const pp = (s.people || []).filter((p) => p.name);
    if (!pp.length) return '';
    const showN = pp.length > 1 || pp.some((p) => (p.pkgs || 1) > 1);
    return pp.map((p) => (s.partial ? (p.failed ? '✗ ' : '✓ ') : '') + p.name + (showN ? ` (${p.pkgs || 1})` : '')).join(' · ');
  }

  function reviewFound(items, depot, frames) {
    if (!items.length) {
      openModal('Δεν βρέθηκαν διευθύνσεις', `<p>Δεν αναγνώρισα διευθύνσεις στην εικόνα.</p>
        <p class="muted small">Βεβαιώσου ότι οι διευθύνσεις φαίνονται καθαρά, ή χρησιμοποίησε «📋 Λίστα διευθύνσεων».</p>`);
      return;
    }
    openModal(`Βρέθηκαν ${items.length} διευθύνσεις`, `
      ${frames && frames.length ? `<p class="muted small frames-note">Από το βίντεο κράτησα ${frames.length} καρέ. Αν λείπουν κάρτες, <button type="button" class="linkish" id="shareFrames">αποθήκευσέ τα</button> και στείλε τα για έλεγχο.</p>` : ''}
      <div class="tally">
        <div id="tallyTxt" class="tally-txt"></div>
        <div class="tally-q">Τι γράφει η εφαρμογή courier;</div>
        <label class="tally-in"><span>Καρτέλες (σύνολο)</span><input id="tallyN" type="number" inputmode="numeric" min="0" placeholder="π.χ. 48"></label>
        <div id="tallyRes" class="tally-res"></div>
        <label class="tally-in"><span>Στάσεις</span><input id="tallyS" type="number" inputmode="numeric" min="0" placeholder="π.χ. 41"></label>
        <div id="tallyResS" class="tally-res"></div>
      </div>
      <p class="muted small">Έλεγξε και διόρθωσε αν χρειάζεται. Ξετσέκαρε όσες δεν θέλεις.${items.some((x) => x.check) ? ` <b class="approx">${ic('alert')} Κοίτα πρώτα τις πορτοκαλί γραμμές.</b>` : ''}</p>
      <ul class="found-list">${items.map((it, i) => `
        <li${it.check ? ' class="needs-check"' : ''}>
          <input type="checkbox" id="fc${i}" ${it.dup || it.fragment ? '' : 'checked'}>
          <div class="found-body">
            ${it.hub ? `<div class="hub-head"><b class="hub-badge hub-${it.hub.kind}">${ic('home')} ${hubKind(it.hub)}</b> <b>${esc(it.hub.name || '')}</b></div>` : ''}
            ${it.store && !it.pickup && !it.hub ? `<div class="hub-head"><b class="hub-badge hub-store">${ic('home')} Παράδοση σε κατάστημα</b></div>` : ''}
            ${it.pickup ? `<div class="hub-head"><b class="hub-badge hub-pickup">${ic('home')} Παραλαβή${it.pickup.window ? ' ' + esc(it.pickup.window) : ''}</b> <b>${esc(it.pickup.name || '')}</b></div>` : ''}
            <input type="text" id="fa${i}" value="${esc(it.hub ? ((hubMem(it.hub) || {}).addr || '') : it.address)}"${it.hub ? ` placeholder="Γράψε τη διεύθυνση του ${hubKind(it.hub)}"` : ''}>
            <small id="fs${i}">${it.pickup ? [it.pickup.pkgs ? `<b class="pkg-badge">${ic('package')} παραλαβή ${it.pickup.pkgs} ${it.pickup.pkgs === 1 ? 'πακέτου' : 'πακέτων'}</b>` : '', it.phone ? ic('phone') + ' ' + esc(it.phone) : '', esc(it.pickup.info || ''), it.dup ? '<b>υπάρχει ήδη</b>' : ''].filter(Boolean).join(' · ') : it.hub ? [it.hub.deliver ? `<b class="pkg-badge">${ic('package')} ${pkgsText(it.hub.deliver)}</b>` : '', esc(hubNote(it.hub)),
              it.dup ? '<b>υπάρχει ήδη</b>' : '', hubMem(it.hub) ? `<span class="hub-mem">${ic('check')} τη θυμάμαι από άλλη μέρα</span>` : `<span class="hub-ask">${ic('alert')} γράψε τη διεύθυνση μία φορά — θα τη θυμάμαι</span>`].filter(Boolean).join(' · ') : [it.pkgs > 1 ? `<b class="pkg-badge">${ic('package')} ${pkgsText(it.pkgs)}</b>` : '', (it.people || []).length ? ic('user') + ' ' + esc(whoText(it)) : (it.name ? ic('user') + ' ' + esc(it.name) : ''), it.phone ? ic('phone') + ' ' + esc(it.phone) : '', it.dup ? '<b>υπάρχει ήδη</b>' : '', it.mergeInto ? `<b class="merge-note">${ic('plus')} θα μπει στη στάση που υπάρχει ήδη σε αυτή τη διεύθυνση</b>` : '', it.ambig ? `<span class="ambig">${ic('alert')} Αριθμός: <button class="chip-sm on" data-i="${i}" data-v="a">${esc(it.ambig.a)}</button> ή <button class="chip-sm" data-i="${i}" data-v="b">${esc(it.ambig.b)}</button>;</span>` : '', it.fragment ? `<b>${ic('alert')} κομμάτι διεύθυνσης — συμπλήρωσε την οδό</b>` : ''].filter(Boolean).join(' · ')}</small>
            ${it.check ? `<div class="check-row">${ic('alert')} Ίσως η ίδια καρτέλα του <b>${esc(it.check.name || 'πελάτη')}</b> πιάστηκε σε δύο screenshots. Πόσα δέματα;
              <button class="chip-sm" data-ck="${i}" data-v="${it.pkgs - it.check.minus}">${pkgsText(it.pkgs - it.check.minus)}</button>
              <button class="chip-sm" data-ck="${i}" data-v="${it.pkgs}">${pkgsText(it.pkgs)}</button></div>` : ''}
          </div>
        </li>`).join('')}</ul>
      <button class="btn btn-primary btn-block" id="foundGo">Προσθήκη</button>
      <div id="foundLog" class="bulk-log"></div>`, (b) => {
      const sf = b.querySelector('#shareFrames');
      if (sf) sf.onclick = async () => {
        try {
          if (navigator.canShare && navigator.canShare({ files: frames })) { await navigator.share({ files: frames }); return; }
        } catch (e) { if (e && e.name === 'AbortError') return; }
        // χωρίς κοινοποίηση: κατέβασμα ένα-ένα
        frames.forEach((f, i) => setTimeout(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }, i * 300));
      };
      const btn = b.querySelector('#foundGo');
      const count = () => items.filter((_, i) => b.querySelector('#fc' + i).checked && b.querySelector('#fa' + i).value.trim()).length;
      // σύνολα για σύγκριση με την εφαρμογή courier
      const tally = () => {
        const on = items.filter((_, i) => b.querySelector('#fc' + i).checked || items[i].dup);
        const cust = on.filter((x) => !x.hub && !x.pickup), hubs = on.filter((x) => x.hub || x.pickup);
        const cards = cust.reduce((a, x) => a + (x.cards || 1), 0);
        const pk = cust.reduce((a, x) => a + (x.pkgs || 1), 0);
        // η εφαρμογή courier μετράει: στάση = μία ανά διεύθυνση (όσοι πελάτες κι αν είναι) + κάθε Locker/Clever Point· καρτέλες = όλες + Locker/Clever Point
        const stopsA = cust.length;
        const dep = depot ? 1 : 0; // η επιστροφή στην αποθήκη μετράει +1 στην εφαρμογή courier
        b.querySelector('#tallyTxt').innerHTML = `Βρήκα <b>${cards + hubs.length + dep}</b> καρτέλες` + (hubs.length || dep ? ` (${cards} πελατών${hubs.length ? ` + ${hubs.length} Locker/Clever Point/Παραλαβές` : ''}${dep ? ' + 1 αποθήκη' : ''})` : '') + ` · <b>${stopsA + hubs.length + dep}</b> στάσεις · ${pk} δέματα πελατών`;
        const nS = parseInt(b.querySelector('#tallyS').value, 10), resS = b.querySelector('#tallyResS');
        if (!(nS > 0)) resS.innerHTML = '';
        else if (nS === stopsA + hubs.length + dep) resS.innerHTML = `<span class="ok-txt">${ic('check')} Ταιριάζει</span>`;
        else {
          const d = nS - (stopsA + hubs.length + dep);
          resS.innerHTML = `<span class="fail-txt">${ic('alert')} Δεν ταιριάζει: ${d > 0 ? `λείπουν ~${d} στάσεις. Μήπως λείπει screenshot, ή ενώθηκαν δύο διαφορετικές διευθύνσεις;` : `περισσεύουν ~${-d}. Μήπως η ίδια διεύθυνση γράφτηκε με δύο τρόπους και βγήκε δύο στάσεις;`}</span>`;
        }
        const n = parseInt(b.querySelector('#tallyN').value, 10), res = b.querySelector('#tallyRes');
        if (!(n > 0)) { res.innerHTML = ''; return; }
        if (n === cards + hubs.length + dep) res.innerHTML = `<span class="ok-txt">${ic('check')} Ταιριάζει</span>`;
        else {
          const d = n - (cards + hubs.length + dep);
          res.innerHTML = `<span class="fail-txt">${ic('alert')} Δεν ταιριάζει: ${d > 0 ? `λείπουν ~${d}` : `περισσεύουν ~${-d}`}. ${d > 0 ? 'Μήπως λείπει κάποιο screenshot ή κομμάτι λίστας;' : 'Μήπως κάποια καρτέλα μετρήθηκε δύο φορές (δες τις πορτοκαλί);'}</span>`;
        }
      };
      b.querySelector('#tallyN').addEventListener('input', tally);
      b.querySelector('#tallyS').addEventListener('input', tally);
      b.querySelectorAll('[data-ck]').forEach((ch) => {
        ch.onclick = () => {
          const it = items[+ch.dataset.ck], v = +ch.dataset.v;
          const diff = it.pkgs - v;
          it.pkgs = v;
          const pp = (it.people || []).find((p) => p.name === it.check.name) || (it.people || [])[0];
          if (pp) pp.pkgs = Math.max(1, (pp.pkgs || 1) - diff);
          it.cards = Math.max(1, (it.cards || 1) - diff);
          it.check.minus = 0;
          ch.parentNode.querySelectorAll('.chip-sm').forEach((x) => x.classList.toggle('on', x === ch));
          tally();
        };
      });
      const upd0 = () => { btn.textContent = `Προσθήκη ${count()} στάσεων`; btn.disabled = !count(); };
      const upd = () => { upd0(); tally(); };
      items.forEach((_, i) => { b.querySelector('#fc' + i).addEventListener('change', upd); b.querySelector('#fa' + i).addEventListener('input', upd); });
      // Locker/Clever Point που δεν έχουμε ξαναδεί: δοκιμάζουμε να τα βρει η Google από το όνομα (ο χρήστης ελέγχει)
      if (googleEnabled()) items.forEach((it, i) => {
        if (!it.hub || !it.hub.name || hubMem(it.hub)) return;
        const ref = myPos || stopsCenter() || S.lastPos;
        const q = it.hub.name.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
        googleGeocode(q, ref).then((g) => {
          const inp = b.querySelector('#fa' + i);
          if (!g || !inp || inp.value.trim() || (ref && RootingGeo.distKm(ref, g) > 25)) return;
          inp.value = g.label; upd();
          const note = b.querySelector('#fs' + i + ' .hub-ask');
          if (note) note.innerHTML = `${ic('search')} βρέθηκε από τη Google — έλεγξε ότι είναι σωστό`;
        }).catch(() => {});
      });
      b.querySelectorAll('.chip-sm').forEach((ch) => {
        ch.onclick = () => {
          const it = items[+ch.dataset.i];
          b.querySelector('#fa' + ch.dataset.i).value = ch.dataset.v === 'a' ? it.ambig.addrA : it.ambig.addrB;
          ch.parentNode.querySelectorAll('.chip-sm').forEach((x) => x.classList.toggle('on', x === ch));
        };
      });
      upd();
      btn.onclick = async () => {
        const chosen = items.map((it, i) => ({ it, on: b.querySelector('#fc' + i).checked, addr: b.querySelector('#fa' + i).value.trim() }))
          .filter((x) => x.on && x.addr);
        btn.disabled = true;
        if (!myPos) { btn.textContent = 'Εντοπισμός θέσης…'; try { await getPosition(6000); } catch (e) { /* συνεχίζουμε χωρίς */ } }
        // στάσεις που υπάρχουν ήδη στην ίδια διεύθυνση: προσθέτουμε πελάτες/δέματα, χωρίς νέα αναζήτηση
        let merged = 0;
        chosen.filter((x) => x.it.mergeInto).forEach((x) => {
          const st = S.stops.find((y) => y.id === x.it.mergeInto);
          if (!st) return;
          if (!st.people) st.people = st.note ? [{ name: st.note, phone: st.phone || '', pkgs: st.pkgs || 1 }] : [];
          (x.it.people || []).forEach((p) => st.people.push({ name: p.name, phone: p.phone, pkgs: p.pkgs || 1 }));
          st.pkgs = (st.pkgs || 1) + (x.it.pkgs || 1);
          st.codes = (st.codes || []).concat(x.it.codes || []);
          if (!st.phone) st.phone = x.it.phone || '';
          if (st.done && !st.failed) { st.done = false; st.doneAt = null; } // νέο δέμα σε παραδομένη διεύθυνση -> ξανά στη λίστα
          merged++;
        });
        let hubsKnown = 0;
        // Locker/Clever Point με γνωστή διεύθυνση (ίδια με την αποθηκευμένη): χωρίς νέα αναζήτηση
        chosen.filter((x) => x.it.hub).forEach((x) => {
          const m = hubMem(x.it.hub);
          if (m && m.addr === x.addr) { S.stops.push(hubStop(x.it.hub, x.addr, m)); x.known = true; hubsKnown++; }
        });
        if (hubsKnown) invalidateRoute();
        merged += hubsKnown;
        if (merged) { save(); render(); }
        const out = await geocodeBatch(chosen.filter((x) => !x.it.mergeInto && !x.known).map((x) => ({ addr: x.addr, name: x.it.name, phone: x.it.phone, pkgs: x.it.pkgs, people: x.it.people, codes: x.it.codes, hub: x.it.hub, pickup: x.it.pickup, store: x.it.store })), (t) => { btn.textContent = t; });
        out.added += merged;
        // οι στάσεις μπήκαν: η λίστα και το κουμπί φεύγουν (όχι ξανά «Προσθήκη» = διπλές στάσεις).
        // Μένει μόνο το αποτέλεσμα, και για όσες δεν βρέθηκαν το «Ξαναδοκίμασε» που ψάχνει ΜΟΝΟ αυτές.
        doneAdding(b, btn, ['.found-list', '.tally', 'p.muted.small']);
        showBatchResult(b.querySelector('#foundLog'), btn, out);
      };
    });
  }

  $('btnClear').onclick = () => {
    if (!S.stops.length) return;
    openModal('Καθαρισμός', `
      <button class="btn btn-ghost btn-block" id="clrDone">Διαγραφή μόνο των ολοκληρωμένων</button>
      <button class="btn btn-danger btn-block" id="clrAll">Διαγραφή όλων των στάσεων</button>`, (b) => {
      b.querySelector('#clrDone').onclick = () => {
        const ids = new Set(S.stops.filter((s) => s.done).map((s) => s.id));
        S.stops = S.stops.filter((s) => !ids.has(s.id));
        if (S.route) { S.route.order = S.route.order.filter((x) => !ids.has(x)); S.route.legs = null; S.route.geometry = null; if (!S.route.order.length) S.route = null; else scheduleLegs(); }
        save(); render(); closeModal();
      };
      b.querySelector('#clrAll').onclick = () => { S.stops = []; S.route = null; save(); render(); closeModal(); };
    });
  };

  // ---------- Ρυθμίσεις ----------
  $('btnSettings').onclick = () => openSettings(false);
  async function testGoogleKey(info) {
    if (!S.settings.googleKey) return;
    info.textContent = 'Δοκιμή κλειδιού…';
    googleBadKeyWarned = true;
    try {
      const r = await googleGeocode('Ερμού 10, Αθήνα', null);
      info.textContent = (r ? `✅ Λειτουργεί! Βρήκε: ${r.label}.` : '⚠️ Το κλειδί δουλεύει αλλά δεν βρέθηκε η δοκιμαστική διεύθυνση.') +
        (mv && mv.kind === 'google' ? ' Χάρτης Google ενεργός.' : '');
    } catch (e) {
      info.textContent = '❌ Δεν δουλεύει: ' + (e.message || e.code || e) + '. Έλεγξε ότι ενεργοποίησες «Maps JavaScript API» και «Geocoding API» και τον περιορισμό ιστότοπου.';
    }
    googleBadKeyWarned = false;
  }
  // Τα δωρεάν όρια της Google μετράνε ανά ημερολογιακό μήνα: μηδενίζονται την 1η κάθε μήνα
  // (μεσάνυχτα ώρας Καλιφόρνιας = 10:00 ή 11:00 το πρωί ώρα Ελλάδας). Οι δικοί μας μετρητές μηδενίζονται τα μεσάνυχτα της 1ης.
  function resetText() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const days = Math.ceil((next - now) / 86400000);
    const when = next.toLocaleDateString('el-GR', { day: 'numeric', month: 'long' });
    return `Μηδενίζεται την ${when} (${days === 1 ? 'αύριο' : 'σε ' + days + ' μέρες'}), κάθε 1η του μήνα.`;
  }
  function openSettings(runTest) {
    const g = googleFullRouteUrl(true);
    openModal('Ρυθμίσεις', `
      <label class="field"><span>Πλοήγηση με</span>
        <select id="sNav">
          <option value="apple">Apple Χάρτες</option>
          <option value="google">Google Maps</option>
          <option value="waze">Waze</option>
          <option value="inapp">Μέσα στην εφαρμογή (με φωνή)</option>
        </select></label>
      <label class="vision-row" style="margin:4px 0 10px"><input id="sCarAudio" type="checkbox" ${S.settings.carAudio ? 'checked' : ''}> <span><b>Φωνή από το αυτοκίνητο (CarPlay/Bluetooth)</b><br><small class="muted">Το αυτοκίνητο κόβει το τέλος της φράσης. Με αυτό, κρατάει ανοιχτό τον ήχο του αυτοκινήτου με έναν ήχο που δεν ακούγεται, ώστε να ακούς ολόκληρες τις οδηγίες.</small></span></label>
      <label class="vision-row" style="margin:4px 0 12px"><input id="sNavFlat" type="checkbox" ${S.settings.navFlat ? 'checked' : ''}> <span><b>Απλός χάρτης στην πλοήγηση</b><br><small class="muted">Από πάνω, χωρίς κλίση και 3D κτίρια. Λιγότερη μπαταρία και ζέστη. Ισχύει από την επόμενη πλοήγηση.</small></span></label>
      <label class="field"><span>Χρόνος σε κάθε στάση (λεπτά)</span>
        <input id="sSvc" type="number" min="0" max="120" inputmode="numeric" value="${S.settings.serviceMin}"></label>
      ${g ? `<a class="btn btn-ghost btn-block" href="${esc(g)}" target="_blank" rel="noopener">${ic('globe')} Όλη η διαδρομή στο Google Maps (μέσω browser)</a><p class="muted small">Χρησιμοποίησέ το μόνο αν δεν ανοίγει η εφαρμογή Google Maps.</p>` : ''}
      <div class="card google-card">
        <b>Αναζήτηση Google</b> <span class="muted small">${S.settings.googleKey ? (googleEnabled() ? '✅ ενεργή' : '⏸ έφτασε το μηνιαίο όριο') : 'ανενεργή'}</span>
        <p class="muted small">Βρίσκει τις διευθύνσεις με ακριβή αριθμό, όπως το Spoke. Βάλε εδώ το δικό σου κλειδί (Google Maps Platform).</p>
        <input id="sGKey" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="AIza…" value="${esc(S.settings.googleKey || '')}">
        <div class="grid2" style="margin-top:8px">
          <button class="btn btn-primary" id="sGSave">Αποθήκευση &amp; δοκιμή</button>
          <button class="btn btn-ghost" id="sGDel">Αφαίρεση</button>
        </div>
        <p class="muted small" id="sGInfo"></p>
        <div class="paid-status">${ic('alert')} <b>Δικλείδα χρέωσης:</b> στο 80% του δωρεάν ορίου σε προειδοποιώ, και στο όριο σε ρωτάω αν θες να συνεχίσεις δωρεάν ή με χρέωση.
          ${['geo', 'map', 'vision', 'routes'].filter((k) => paidChoice(k)).map((k) => `<br>• ${METERS[k].name}: <b class="${paidChoice(k) === 'paid' ? 'fail-txt' : 'ok-txt'}">${paidChoice(k) === 'paid' ? 'συνεχίζω ΜΕ ΧΡΕΩΣΗ' : 'συνεχίζω δωρεάν'}</b> ως το τέλος του μήνα`).join('')}
          ${['geo', 'map', 'vision', 'routes'].some((k) => paidChoice(k)) ? '<br><button class="btn btn-ghost" id="sPaidReset" style="margin-top:6px">Αλλαγή επιλογής (θα με ξαναρωτήσει)</button>' : ''}</div>
        <p class="muted small">Αυτόν τον μήνα: <b>${googleUsage()}</b> / 10.000 αναζητήσεις · <b>${mapUsage()}</b> / 10.000 ανοίγματα χάρτη (δωρεάν). Στις 9.500 η εφαρμογή γυρνάει μόνη της στα δωρεάν, για να μη χρεωθείς.<br><small class="reset-note">${resetText()}</small></p>
        ${S.settings.googleKey ? `
        <div class="vision-box">
          <label class="vision-row"><input id="sVision" type="checkbox" ${S.settings.visionOcr ? 'checked' : ''}> <span><b>Ανάγνωση screenshots με Google</b><br><small class="muted">Πιο ακριβής και γρήγορη. Τα screenshots στέλνονται στη Google για ανάγνωση.</small></span></label>
          <p class="muted small">Αυτόν τον μήνα: <b>${visionUsage()}</b> / 1.000 εικόνες (δωρεάν). Στις 950 γυρνάει μόνη της στην ανάγνωση του κινητού.<br><small class="reset-note">${resetText()}</small></p>
          <button class="btn btn-ghost btn-block" id="sVisionTest">Δοκιμή ανάγνωσης Google</button>
          <p class="muted small" id="sVisionInfo"></p>
        </div>
        <div class="vision-box">
          <label class="vision-row"><input id="sGNav" type="checkbox" ${S.settings.googleNav ? 'checked' : ''}> <span><b>Πλοήγηση με διαδρομές Google</b><br><small class="muted">Σωστοί μονόδρομοι και απαγορεύσεις στροφής. Ισχύει για την πλοήγηση μέσα στην εφαρμογή.</small></span></label>
          <p class="muted small">Αυτόν τον μήνα: <b>${routesUsage()}</b> / 10.000 διαδρομές (δωρεάν). Στις 9.500 σε ρωτάω πριν συνεχίσω.<br><small class="reset-note">${resetText()}</small></p>
          <button class="btn btn-ghost btn-block" id="sGNavTest">Δοκιμή διαδρομών Google</button>
          <p class="muted small" id="sGNavInfo"></p>
        </div>
        <label class="field" style="margin-top:10px"><span>Χάρτης</span>
          <select id="sMapEng"><option value="google">Google (περιστροφή, κίνηση)</option><option value="free">Δωρεάν (OpenStreetMap)</option></select></label>
        <label class="field"><span>Map ID (για περιστροφή/3D — προαιρετικό)</span>
          <input id="sMapId" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="π.χ. 8f3a…" value="${esc(S.settings.googleMapId || '')}"></label>
        <button class="btn btn-ghost btn-block" id="sMapSave">Εφαρμογή ρυθμίσεων χάρτη</button>
        <p class="muted small">Τώρα: ${mv && mv.kind === 'google' ? 'χάρτης Google' : 'δωρεάν χάρτης'}.</p>` : ''}
      </div>
      <button class="btn btn-ghost btn-block" id="sExport">${ic('download')} Εξαγωγή στάσεων (κείμενο)</button>
      <div class="card google-card">
        <b>Αντίγραφο ασφαλείας</b>
        <p class="muted small">Σώζει σε ένα αρχείο όλα όσα έχει η εφαρμογή: στάσεις, ρυθμίσεις, κλειδί Google, διευθύνσεις Locker/Clever Point και τη μνήμη διευθύνσεων (${Object.keys(geoLoad()).length}). Κράτα το στα Αρχεία ή στο iCloud — αν σβηστεί η εφαρμογή ή αλλάξεις κινητό, το ξαναφορτώνεις από εδώ.</p>
        <div class="grid2">
          <button class="btn btn-primary" id="sBackup">${ic('download')} Αποθήκευση</button>
          <button class="btn btn-ghost" id="sRestore">${ic('restore')} Επαναφορά</button>
        </div>
        <input id="sRestoreFile" type="file" accept=".json,application/json" hidden>
        <p class="muted small">${S.settings.lastBackup ? 'Τελευταίο αντίγραφο: ' + new Date(S.settings.lastBackup).toLocaleDateString('el-GR') : 'Δεν έχεις κρατήσει ακόμα αντίγραφο.'} Το αρχείο περιέχει το κλειδί σου — μην το στέλνεις σε άλλους.</p>
      </div>
      <p class="muted small">Χάρτες: © OpenStreetMap contributors. Δρομολόγηση: OSRM. Αναζήτηση: ${S.settings.googleKey ? 'Google, ' : ''}Photon / Nominatim.<br>Τα δεδομένα σου αποθηκεύονται μόνο σε αυτό το κινητό.<br>Έκδοση ${APP_VERSION}</p>`, (b) => {
      b.querySelector('#sBackup').onclick = () => doBackup();
      const rf = b.querySelector('#sRestoreFile');
      b.querySelector('#sRestore').onclick = () => { rf.value = ''; rf.click(); };
      rf.onchange = async () => {
        const f = rf.files && rf.files[0];
        if (!f) return;
        try {
          const o = JSON.parse(await f.text());
          if (!o || o.app !== 'rooting' || !o.state || !Array.isArray(o.state.stops)) throw new Error('bad');
          const when = o.at ? new Date(o.at).toLocaleString('el-GR', { dateStyle: 'short', timeStyle: 'short' }) : '';
          if (!confirm(`Επαναφορά αντιγράφου ${when} με ${o.state.stops.length} στάσεις;\nΌ,τι έχει τώρα η εφαρμογή θα αντικατασταθεί.`)) return;
          localStorage.setItem(STORE_KEY, JSON.stringify(o.state));
          if (o.geo && typeof o.geo === 'object') localStorage.setItem(GEO_KEY, JSON.stringify(o.geo));
          if (o.notes && typeof o.notes === 'object') localStorage.setItem(NOTES_KEY, JSON.stringify(o.notes));
          location.reload();
        } catch (e) { toast('Το αρχείο δεν είναι αντίγραφο ασφαλείας του Rooting'); }
      };
      const pr = b.querySelector('#sPaidReset');
      if (pr) pr.onclick = () => { ['geo', 'map', 'vision', 'routes'].forEach((k) => setPaid(k, '')); toast('Εντάξει — θα σε ξαναρωτήσω στο όριο'); openSettings(false); };
      const gnav = b.querySelector('#sGNav');
      if (gnav) {
        gnav.onchange = () => { S.settings.googleNav = gnav.checked; save(); };
        b.querySelector('#sGNavTest').onclick = async () => {
          const gi = b.querySelector('#sGNavInfo');
          gi.textContent = 'Δοκιμή…';
          try {
            const a = myPos || S.lastPos || { lat: 35.3387, lng: 25.1442 };
            const r = await RootingNav.googleRoute(a, { lat: a.lat + 0.008, lng: a.lng - 0.01 }, S.settings.googleKey);
            countRoutes();
            gi.innerHTML = `✅ Δουλεύει. Διαδρομή ${Math.round(r.total)} μ με ${r.steps.length} οδηγίες. Πρώτη: «${esc((r.steps[1] || r.steps[0]).text)}»`;
            if (!gnav.checked) { gnav.checked = true; S.settings.googleNav = true; save(); }
          } catch (e) {
            const m = String(e.message || e);
            gi.textContent = '❌ ' + (/has not been used|disabled|not enabled|SERVICE_DISABLED/i.test(m) ? 'Το Routes API δεν είναι ενεργοποιημένο στον λογαριασμό σου (βήμα 1).'
              : /blocked|not authorized|referer|API key not valid|restrict/i.test(m) ? 'Το κλειδί δεν επιτρέπει το Routes API (βήμα 2: περιορισμοί κλειδιού).'
              : /billing/i.test(m) ? 'Χρειάζεται ενεργή χρέωση στον λογαριασμό Google Cloud.' : '') + ' [' + m.slice(0, 140) + ']';
          }
        };
      }
      const vis = b.querySelector('#sVision');
      if (vis) {
        vis.onchange = () => { S.settings.visionOcr = vis.checked; save(); };
        b.querySelector('#sVisionTest').onclick = async () => {
          const vi = b.querySelector('#sVisionInfo');
          vi.textContent = 'Δοκιμή…';
          try {
            // μικρή εικόνα με γνωστό κείμενο
            const c = document.createElement('canvas'); c.width = 520; c.height = 120;
            const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 520, 120); x.fillStyle = '#000'; x.font = 'bold 44px sans-serif'; x.fillText('Δοκιμή 2468', 30, 78);
            const t = await RootingOCR.visionRecognize(c.toDataURL('image/jpeg', 0.9).split(',')[1], S.settings.googleKey);
            countVision(1);
            if (/2468/.test(t)) { vi.innerHTML = '✅ Δουλεύει. Διάβασε: «' + esc(t.trim()) + '»'; if (!vis.checked) { vis.checked = true; S.settings.visionOcr = true; save(); } }
            else vi.textContent = '⚠️ Απάντησε, αλλά διάβασε: «' + t.trim() + '»';
          } catch (e) {
            const m = String(e.message || e);
            vi.textContent = '❌ ' + (/has not been used|disabled|not enabled|SERVICE_DISABLED/i.test(m) ? 'Το Cloud Vision API δεν είναι ενεργοποιημένο στον λογαριασμό σου (βήμα 1).'
              : /blocked|not authorized|referer|API key not valid|restrict/i.test(m) ? 'Το κλειδί δεν επιτρέπει το Cloud Vision API (βήμα 2: περιορισμοί κλειδιού).'
              : /billing/i.test(m) ? 'Χρειάζεται ενεργή χρέωση στον λογαριασμό Google Cloud.' : '') + ' [' + m.slice(0, 140) + ']';
          }
        };
      }
      b.querySelector('#sNavFlat').onchange = (e) => { S.settings.navFlat = e.target.checked; save(); };
      b.querySelector('#sCarAudio').onchange = (e) => { S.settings.carAudio = e.target.checked; save(); if (RootingNav.setCarAudio) RootingNav.setCarAudio(e.target.checked); };
      const sel = b.querySelector('#sNav');
      sel.value = S.settings.navApp;
      sel.onchange = () => { S.settings.navApp = sel.value; save(); render(); };
      const svc = b.querySelector('#sSvc');
      svc.onchange = () => { S.settings.serviceMin = Math.max(0, +svc.value || 0); save(); render(); };
      const info = b.querySelector('#sGInfo');
      // αλλαγή κλειδιού/χάρτη -> επαναφόρτωση (η Google φορτώνεται μία φορά ανά σελίδα) και αυτόματη δοκιμή
      const reloadAndTest = () => { try { sessionStorage.setItem('rooting.testGoogle', '1'); } catch (e) { /* ignore */ } location.reload(); };
      b.querySelector('#sGSave').onclick = () => {
        const k = b.querySelector('#sGKey').value.trim();
        if (!k) return;
        S.settings.googleKey = k; save();
        info.textContent = 'Επαναφόρτωση…';
        reloadAndTest();
      };
      b.querySelector('#sGDel').onclick = () => { delete S.settings.googleKey; save(); location.reload(); };
      const eng = b.querySelector('#sMapEng');
      if (eng) {
        eng.value = S.settings.mapEngine === 'free' ? 'free' : 'google';
        b.querySelector('#sMapSave').onclick = () => {
          S.settings.mapEngine = eng.value;
          S.settings.googleMapId = b.querySelector('#sMapId').value.trim();
          save(); reloadAndTest();
        };
      }
      b.querySelector('#sExport').onclick = async () => {
        const txt = orderedStops().map((s, i) => `${i + 1}. ${s.failed ? '✗ ' : (s.partial ? '✓✗ ' : (s.done ? '✓ ' : ''))}${s.label}${s.failReason ? ' [' + s.failReason + ']' : ''}${s.note ? ' — ' + s.note : ''}${s.phone ? ' — ' + s.phone : ''}`).join('\n');
        try {
          if (navigator.share) await navigator.share({ title: 'Στάσεις', text: txt });
          else { await navigator.clipboard.writeText(txt); toast('Αντιγράφηκε'); }
        } catch (e) { /* ακυρώθηκε */ }
      };
      if (runTest) testGoogleKey(info);
    });
  }

  // ---------- Αντίγραφο ασφαλείας ----------
  // Σώζει στάσεις, ρυθμίσεις (και κλειδί), Locker και τη μνήμη διευθύνσεων σε ένα αρχείο (Αρχεία / iCloud).
  async function doBackup() {
    const data = JSON.stringify({ app: 'rooting', v: 1, at: new Date().toISOString(), state: S, geo: geoLoad(), notes: notesLoad() });
    const name = `rooting-backup-${new Date().toISOString().slice(0, 10)}.json`;
    const ok = (msg) => { S.settings.lastBackup = Date.now(); delete S.settings.backupSnooze; save(); toast(msg); return true; };
    try {
      const file = new File([data], name, { type: 'application/json' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Rooting — αντίγραφο ασφαλείας' }); return ok('Το αντίγραφο είναι έτοιμο'); }
    } catch (e) { if (e && e.name === 'AbortError') return false; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return ok('Το αντίγραφο κατέβηκε');
  }
  // Υπενθύμιση μία φορά την εβδομάδα (όχι στη μέση της δουλειάς): στο άνοιγμα χωρίς εκκρεμείς στάσεις, ή μόλις τελειώσεις όλες.
  const WEEK = 7 * 86400000;
  function backupDue() {
    const now = Date.now();
    S.settings.firstUse = S.settings.firstUse || now;
    if (S.settings.backupSnooze && S.settings.backupSnooze > now) return false;
    const geoN = Object.keys(geoLoad()).length;
    if (geoN < 10 && !Object.keys(S.hubs || {}).length && !(S.places || []).length) return false; // τίποτα πολύτιμο ακόμα
    const since = S.settings.lastBackup || S.settings.firstUse;
    return now - since >= WEEK;
  }
  function maybeBackupReminder(force) {
    try {
      if (!backupDue() || RootingNav.active() || !$('modal').classList.contains('hidden')) return;
      if (!force && S.stops.some((x) => !x.done && !x.failed)) return; // όχι πριν/στη μέση του δρομολογίου
      const geoN = Object.keys(geoLoad()).length;
      const days = S.settings.lastBackup ? Math.floor((Date.now() - S.settings.lastBackup) / 86400000) : 0;
      openModal('Αντίγραφο ασφαλείας', `<p>${S.settings.lastBackup ? `Έχεις <b>${days} μέρες</b> να κρατήσεις αντίγραφο.` : 'Δεν έχεις κρατήσει ακόμα αντίγραφο.'}</p>
        <p>Όλα μένουν μόνο σε αυτό το κινητό — και η <b>μνήμη ${geoN} διευθύνσεων</b> με όσες έχεις διορθώσει με το χέρι. Αν χαθεί ή αλλάξει το κινητό, χάνονται.</p>
        <p class="muted small">Πάτα «Αποθήκευση» και διάλεξε <b>«Αποθήκευση στα Αρχεία»</b> (π.χ. iCloud Drive). Το αρχείο περιέχει και το κλειδί σου — μην το στέλνεις σε άλλους.</p>
        <button class="btn btn-primary btn-block" id="bkNow">${ic('download')} Αποθήκευση τώρα</button>
        <button class="btn btn-ghost btn-block" id="bkLater">Αργότερα</button>`, (b) => {
        b.querySelector('#bkNow').onclick = async () => { if (await doBackup()) closeModal(); };
        b.querySelector('#bkLater').onclick = () => { S.settings.backupSnooze = Date.now() + 2 * 86400000; save(); closeModal(); }; // ξανά σε 2 μέρες
      });
    } catch (e) { /* ignore */ }
  }

  // ---------- Οδηγός πρώτης ρύθμισης (για νέους οδηγούς) ----------
  // Το βήμα σώζεται στο κινητό: αν κλείσει την εφαρμογή για να πάει στη Google, ξαναβρίσκει τον οδηγό εκεί που έμεινε.
  // Εμφανίζεται μόνος του σε όποιον δεν έχει κλειδί, ώσπου να τελειώσει ή να διαλέξει «Χωρίς Google».
  const GAPI = [
    ['geocoding-backend.googleapis.com', 'Geocoding API', 'εύρεση διευθύνσεων'],
    ['maps-backend.googleapis.com', 'Maps JavaScript API', 'χάρτης Google'],
    ['routes.googleapis.com', 'Routes API', 'διαδρομές με μονόδρομους'],
    ['vision.googleapis.com', 'Cloud Vision API', 'ανάγνωση screenshots/βίντεο']
  ];
  const isStandalone = () => !!(navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches));
  function guideState() { S.settings.guide = S.settings.guide || { step: 0, apis: {} }; return S.settings.guide; }
  function guideSteps() {
    const ext = (href, txt) => `<a class="btn btn-primary btn-block" href="${href}" target="_blank" rel="noopener">${ic('globe')} ${txt}</a>`;
    const st = [];
    st.push({ t: 'Καλώς ήρθες!', h: `<p>Το Rooting βγάζει τη σειρά των στάσεων και σε πηγαίνει με φωνή. Διευθύνσεις βάζεις από <b>screenshots</b>, <b>βίντεο</b> ή λίστα.</p>
      <p>Δουλεύει <b>και χωρίς τίποτα</b> (δωρεάν χάρτες). Με ένα δικό σου <b>κλειδί Google</b> όμως βρίσκει τις διευθύνσεις με ακριβή αριθμό και διαβάζει τα screenshots πολύ καλύτερα.</p>
      <p class="muted small">Το κλειδί είναι δικό σου και μένει μόνο στο κινητό σου. Ο οδηγός θέλει ~10 λεπτά και θυμάται πού έμεινες — μπορείς να κλείσεις την εφαρμογή και να συνεχίσεις μετά.</p>` });
    if (!isStandalone()) st.push({ t: 'Βάλ’ την στην αρχική οθόνη', h: `<ol class="guide-ol"><li>Στο Safari πάτα το κουμπί <b>Κοινοποίηση</b> (τετράγωνο με βελάκι ⬆️) κάτω στη μέση.</li>
      <li>Διάλεξε <b>«Προσθήκη στην οθόνη Αφετηρίας»</b> → <b>Προσθήκη</b>.</li><li>Κλείσε το Safari και άνοιξε το <b>Rooting</b> από το εικονίδιο. Ο οδηγός θα συνεχίσει από εκεί.</li></ol>
      <p class="muted small">Έτσι ανοίγει σαν κανονική εφαρμογή, σε όλη την οθόνη, και δουλεύει και χωρίς internet.</p>` });
    st.push({ t: 'Λογαριασμός Google Cloud', h: `<ol class="guide-ol"><li>Άνοιξε το Google Cloud και συνδέσου με το Gmail σου. Δέξου τους όρους.</li>
      <li>Πάνω-πάνω πάτα <b>«Επιλογή έργου»</b> → <b>«Νέο έργο»</b>, δώσε όνομα π.χ. <b>Rooting</b> → <b>Δημιουργία</b>.</li></ol>${ext('https://console.cloud.google.com/projectcreate', 'Άνοιγμα Google Cloud')}
      <p class="muted small">Όταν τελειώσεις, πάτα <b>«Τέλος»/«Done»</b> πάνω αριστερά για να γυρίσεις εδώ.</p>` });
    st.push({ t: 'Χρέωση (κάρτα)', h: `<p>Η Google ζητάει κάρτα, αλλά δίνει <b>δωρεάν όρια κάθε μήνα</b> (π.χ. 10.000 αναζητήσεις διευθύνσεων, 1.000 εικόνες). Ένας οδηγός μένει συνήθως μέσα σε αυτά.</p>
      <p>Η εφαρμογή <b>μετράει</b> μόνη της και <b>σε ρωτάει πριν περάσεις</b> το δωρεάν όριο — δεν χρεώνεσαι χωρίς να το ξέρεις.</p>
      <ol class="guide-ol"><li>Άνοιξε τη Χρέωση → <b>«Σύνδεση λογαριασμού χρέωσης»</b> / <b>«Δημιουργία»</b>.</li><li>Βάλε τα στοιχεία της κάρτας και σύνδεσέ τον με το έργο <b>Rooting</b>.</li></ol>${ext('https://console.cloud.google.com/billing', 'Άνοιγμα Χρέωσης')}` });
    const g = guideState();
    st.push({ t: 'Ενεργοποίηση υπηρεσιών', h: `<p>Πάτα καθένα, και στη σελίδα που ανοίγει πάτα το μπλε <b>«Ενεργοποίηση» / «Enable»</b>. Μετά τσέκαρέ το εδώ.</p>
      <div class="guide-apis">${GAPI.map(([id, name, what]) => `<div class="guide-api"><label><input type="checkbox" data-api="${id}" ${g.apis && g.apis[id] ? 'checked' : ''}> <b>${name}</b><br><small class="muted">${what}</small></label>
        <a class="btn btn-ghost" href="https://console.cloud.google.com/apis/library/${id}" target="_blank" rel="noopener">Άνοιγμα</a></div>`).join('')}</div>` });
    st.push({ t: 'Δημιουργία κλειδιού', h: `<ol class="guide-ol"><li>Άνοιξε τα <b>Διαπιστευτήρια</b> → <b>«+ Δημιουργία διαπιστευτηρίων»</b> → <b>«Κλειδί API»</b>.</li>
      <li>Αν σε ρωτήσει, στους <b>περιορισμούς εφαρμογής</b> διάλεξε <b>«Ιστότοποι»</b> και πρόσθεσε:<br><code class="guide-code">${esc(location.origin)}/*</code>
      <button class="btn btn-ghost btn-sm" id="gCopyOrigin">Αντιγραφή</button></li>
      <li>Στους <b>περιορισμούς API</b> διάλεξε τις 4 υπηρεσίες του προηγούμενου βήματος. <b>Αποθήκευση</b>.</li>
      <li>Πάτα <b>«Εμφάνιση κλειδιού»</b> και <b>αντιγραφή</b> (ξεκινάει με <b>AIza</b>…).</li></ol>${ext('https://console.cloud.google.com/apis/credentials', 'Άνοιγμα Διαπιστευτηρίων')}
      <p class="muted small">Οι περιορισμοί κάνουν το κλειδί άχρηστο για οποιονδήποτε άλλο, ακόμα κι αν το δει.</p>` });
    st.push({ t: 'Επικόλληση κλειδιού', h: `<p>Επικόλλησε εδώ το κλειδί που αντέγραψες:</p>
      <input id="gKey" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="AIza…" value="${esc(S.settings.googleKey || '')}">
      <div class="row-btns"><button class="btn btn-ghost" id="gPaste">${ic('list')} Επικόλληση</button><button class="btn btn-primary" id="gSave">Αποθήκευση & δοκιμή</button></div>
      <p class="muted small" id="gInfo"></p>`, last: true });
    return st;
  }
  function openGuide(runTest) {
    const g = guideState();
    const steps = guideSteps();
    g.step = Math.max(0, Math.min(g.step || 0, steps.length - 1));
    const st = steps[g.step];
    openModal(`${st.t}`, `<div class="guide-prog">Βήμα ${g.step + 1} από ${steps.length}<div class="progress"><div style="width:${Math.round((g.step + 1) / steps.length * 100)}%"></div></div></div>
      <div class="guide-body">${st.h}</div>
      <div class="guide-nav">${g.step ? '<button class="btn btn-ghost" id="gBack">‹ Πίσω</button>' : ''}${st.last ? '' : '<button class="btn btn-primary" id="gNext">Επόμενο ›</button>'}</div>
      <button class="linkish guide-skip" id="gSkip">${g.step === 0 ? 'Χωρίς Google — ξεκίνα με τα δωρεάν' : 'Άφησέ το για αργότερα (θα το βρεις στο ☰)'}</button>`, (b) => {
      const go = (d) => { g.step += d; save(); openGuide(); };
      if (b.querySelector('#gBack')) b.querySelector('#gBack').onclick = () => go(-1);
      if (b.querySelector('#gNext')) b.querySelector('#gNext').onclick = () => go(1);
      b.querySelector('#gSkip').onclick = () => { g.done = true; save(); closeModal(); toast('Ο οδηγός είναι στο ☰ → «Οδηγός ρύθμισης»'); };
      b.querySelectorAll('[data-api]').forEach((c) => { c.onchange = () => { g.apis = g.apis || {}; g.apis[c.dataset.api] = c.checked; save(); }; });
      const co = b.querySelector('#gCopyOrigin');
      if (co) co.onclick = async () => { try { await navigator.clipboard.writeText(location.origin + '/*'); toast('Αντιγράφηκε'); } catch (e) { toast('Κράτα το πατημένο και «Αντιγραφή»'); } };
      const paste = b.querySelector('#gPaste');
      if (paste) paste.onclick = async () => {
        try { const t = (await navigator.clipboard.readText() || '').trim(); const m = t.match(/AIza[0-9A-Za-z_-]{30,}/); b.querySelector('#gKey').value = m ? m[0] : t; }
        catch (e) { toast('Κράτα πατημένο το πεδίο και διάλεξε «Επικόλληση»'); }
      };
      const sv = b.querySelector('#gSave');
      if (sv) sv.onclick = () => {
        const k = b.querySelector('#gKey').value.trim();
        const info = b.querySelector('#gInfo');
        if (!/^AIza[0-9A-Za-z_-]{30,}$/.test(k)) { info.textContent = '⚠️ Αυτό δεν μοιάζει με κλειδί Google (ξεκινάει με AIza…). Αντίγραψέ το ξανά.'; return; }
        S.settings.googleKey = k; S.settings.visionOcr = true; S.settings.googleNav = true; save();
        info.textContent = 'Επαναφόρτωση…';
        try { sessionStorage.setItem('rooting.guideTest', '1'); } catch (e) { /* ignore */ }
        location.reload();
      };
      if (runTest && b.querySelector('#gInfo')) {
        const info = b.querySelector('#gInfo');
        testGoogleKey(info).then(() => {
          if (/^✅/.test(info.textContent)) {
            g.done = true; save();
            info.innerHTML = esc(info.textContent) + '<br><b>Έτοιμο!</b> Η εφαρμογή χρησιμοποιεί πλέον το κλειδί σου. <button class="btn btn-success btn-block" id="gEnd" style="margin-top:8px">Ξεκίνα</button>';
            info.querySelector('#gEnd').onclick = () => closeModal();
          }
        });
      }
    });
  }
  $('btnGuide').onclick = () => { setMenu(false); const g = guideState(); if (g.done && !S.settings.googleKey) g.step = Math.min(g.step || 0, 1); g.done = false; save(); openGuide(); };

  $('btnLocate').onclick = async () => {
    try { const p = await getPosition(); if (mv) mv.setView(p.lat, p.lng, 15); startWatch(); }
    catch (e) { toast(e.message); }
  };

  // ---------- Βελτιστοποίηση ----------
  function haversine(a, b) {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLng = (b.lng - a.lng) * toR;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  async function fetchJson(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 15000);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j.code && j.code !== 'Ok') throw new Error(j.message || j.code);
      return j;
    } finally { clearTimeout(t); }
  }

  async function getMatrix(points) {
    let down = false;
    if (points.length <= MAX_MATRIX) {
      try {
        const coords = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
        const j = await fetchJson(`${OSRM}/table/v1/driving/${coords}?annotations=duration,distance`);
        // αντικατάσταση null (μη προσβάσιμα) με εκτίμηση
        const D = j.durations.map((row, i) => row.map((v, k) => v == null ? haversine(points[i], points[k]) / 8 : v));
        return { D, approx: false };
      } catch (e) { down = true; console.warn('OSRM table', e); }
    }
    // Εκτίμηση με ευθεία απόσταση (~30 χλμ/ώρα αστικά, συντελεστής δρόμου 1.3)
    const D = points.map((a) => points.map((b) => haversine(a, b) * 1.3 / 8.3));
    return { D, approx: true, down };
  }

  async function getRouteGeometry(seq) {
    const coords = seq.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const j = await fetchJson(`${OSRM}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`);
    const r = j.routes[0];
    return {
      geometry: r.geometry.coordinates.map((c) => [c[1], c[0]]),
      legs: r.legs.map((l) => ({ duration: l.duration, distance: l.distance }))
    };
  }

  // ---------- Τι λαμβάνει υπόψη η σειρά, πέρα από τον χρόνο οδήγησης ----------
  // (α) Περπάτημα: δύο σημεία σε απόσταση ως WALK_M μέτρα -> αν με τα πόδια είναι πιο γρήγορα από τον
  //     γύρο με το αυτοκίνητο (μονόδρομοι, διαχωριστικό), μετράει ο χρόνος με τα πόδια.
  const WALK_M = 80, WALK_SPEED = 1.1; // μέτρα, μέτρα/δευτερόλεπτο
  function walkSec(a, b) { const d = haversine(a, b); return d <= WALK_M ? (d * 1.2) / WALK_SPEED : Infinity; }
  function applyWalkMatrix(D, points) {
    for (let i = 1; i < points.length; i++) for (let j = 1; j < points.length; j++) {
      if (i === j) continue;
      const w = walkSec(points[i], points[j]);
      if (w < D[i][j]) D[i][j] = w;
    }
  }
  // το ίδιο για τους χρόνους/αποστάσεις που δείχνουμε (η γραμμή στον χάρτη μένει η διαδρομή του αυτοκινήτου)
  function applyWalkLegs(seq, legs) {
    if (!legs) return legs;
    for (let k = 1; k < seq.length - 0 && k - 1 < legs.length; k++) {
      if (k - 1 === 0) continue; // από την αφετηρία οδηγούμε πάντα
      const w = walkSec(seq[k - 1], seq[k]);
      if (legs[k - 1] && w < legs[k - 1].duration) legs[k - 1] = { duration: w, distance: haversine(seq[k - 1], seq[k]) * 1.2 };
    }
    return legs;
  }
  // (β) Προτεραιότητα: στάσεις «πρώτα» μπαίνουν πριν από όλες τις άλλες, «τελευταία» μετά από όλες.
  const PRIO_PENALTY = 1e7;
  function prioGroup(st) { return st && st.prio === 'first' ? 0 : (st && st.prio === 'last' ? 2 : 1); }
  function applyPrioMatrix(D, points, nStops) {
    const g = (i) => prioGroup(points[i]);
    const lowest = Math.min(...Array.from({ length: nStops }, (_, k) => g(k + 1)));
    for (let i = 1; i <= nStops; i++) {
      if (g(i) > lowest) D[0][i] += PRIO_PENALTY;                       // η πρώτη στάση πρέπει να είναι από την πρώτη ομάδα
      for (let j = 1; j <= nStops; j++) if (i !== j && g(j) < g(i)) D[i][j] += PRIO_PENALTY; // ποτέ πίσω σε προηγούμενη ομάδα
    }
  }

  // (γ) Πρώτη πάει η πιο κοντινή (σε χρόνο οδήγησης) από εκεί που είσαι· οι υπόλοιπες στη γρηγορότερη συνολική σειρά.
  //     Μετά το applyPrioMatrix: αν υπάρχουν «πρώτα», η πιο κοντινή διαλέγεται ανάμεσα σε αυτές.
  // (δ) Στάσεις που έσυρε ο χρήστης στη λίστα (s.pin): κρατούν τη θέση τους και οργανώνονται μόνο οι υπόλοιπες.
  //     'end' = την άφησε στο τέλος: μένει στο τέλος ακόμα κι αν προστεθούν νέες στάσεις.
  function pinnedSlots(todo) { // { θέση (από 0): δείκτης στάσης στον πίνακα (από 1) }
    const slots = {}, n = todo.length;
    const tail = todo.map((x, i) => i).filter((i) => todo[i].pin === 'end');
    tail.forEach((i, k) => { slots[n - tail.length + k] = i + 1; });
    todo.forEach((x, i) => {
      if (!x.pin || x.pin === 'end') return;
      let at = i;
      while (at > 0 && slots[at] != null) at--;
      if (slots[at] == null) slots[at] = i + 1;
    });
    return slots;
  }
  const FIRST_PENALTY = 1e6;
  function applyNearestFirst(D, nStops, slots) {
    if (slots[0] != null) return; // την πρώτη την έχει βάλει ο χρήστης
    const held = new Set(Object.values(slots));
    let near = 0;
    for (let i = 1; i <= nStops; i++) if (!held.has(i) && (!near || D[0][i] < D[0][near])) near = i;
    if (!near) return;
    for (let i = 1; i <= nStops; i++) if (i !== near) D[0][i] += FIRST_PENALTY;
  }

  async function optimize() {
    closeMapPopup();
    const todo = orderedStops().filter((s) => !s.done);
    const doneList = orderedStops().filter((s) => s.done);
    if (!todo.length) return;
    busy(true, 'Βρίσκω την τοποθεσία σου…');
    try {
      let origin;
      // Αν έχουμε ήδη ξεκινήσει (κάποιες ολοκληρωμένες), ξεκινάμε από την τρέχουσα θέση
      const resumed = doneList.length > 0;
      if (S.start && !resumed) origin = Object.assign({}, S.start);
      else {
        try {
          const p = await getPosition(10000);
          origin = { label: 'Η θέση μου', lat: p.lat, lng: p.lng };
        } catch (e) {
          if (S.start) origin = Object.assign({}, S.start);
          else if (resumed) { const l = doneList[doneList.length - 1]; origin = { label: l.label, lat: l.lat, lng: l.lng }; }
          else { busy(false); toast(e.message + '. Όρισε αφετηρία χειροκίνητα.'); $('startRow').click(); return; }
        }
      }
      const mode = S.endMode === 'cycle' ? 'cycle' : (S.endMode === 'fixed' && S.end ? 'fixed' : 'open');
      const points = [origin, ...todo];
      if (mode === 'fixed') points.push(S.end);
      if (mode === 'cycle' && resumed && S.start) {
        // επιστροφή στην αρχική αφετηρία: τη χειριζόμαστε ως σταθερό τέλος
        points.push(S.start);
      }
      const realMode = (mode === 'cycle' && resumed && S.start) ? 'fixed' : mode;

      busy(true, `Υπολογισμός αποστάσεων για ${todo.length} στάσεις…`);
      const { D, approx, down } = await getMatrix(points);
      busy(true, 'Βρίσκω την καλύτερη σειρά…');
      await new Promise((r) => setTimeout(r, 30));
      applyWalkMatrix(D, points);
      const hasPrio = todo.some((x) => x.prio);
      if (hasPrio) applyPrioMatrix(D, points, todo.length);
      const slots = pinnedSlots(todo);
      applyNearestFirst(D, todo.length, slots);
      // τα ωράρια των καταστημάτων ΔΕΝ μετράνε στη σειρά (δεν ισχύουν πάντα): φαίνονται μόνο στην κάρτα της στάσης
      let orderIdx = solveRoute(D, realMode, { slots, timeLimitMs: todo.length > 40 ? 3000 : 1500 });
      orderIdx = pullForward(D, orderIdx, realMode, { slots, budget: 60 }); // «αφού περνάς, άφησέ την»
      let orderedTodo = orderIdx.map((i) => points[i]);
      // δικλείδα: αν παρ' όλα αυτά κάτι βγήκε εκτός ομάδας, το ταξινομούμε (σταθερά) ανά ομάδα
      if (hasPrio) {
        const free = orderedTodo.filter((x) => !x.pin).map((x, k) => ({ x, k })).sort((a, b) => (prioGroup(a.x) - prioGroup(b.x)) || (a.k - b.k)).map((o) => o.x);
        orderedTodo = orderedTodo.map((x) => (x.pin ? x : free.shift()));
      }

      const seq = [origin, ...orderedTodo];
      if (realMode === 'fixed') seq.push(points[points.length - 1]);
      else if (realMode === 'cycle') seq.push(origin);

      let geometry = null, legs = null, approxGeom = approx;
      busy(true, 'Σχεδιάζω τη διαδρομή…');
      try {
        if (down) throw new Error('OSRM'); // μόλις δεν απάντησε: δεν περιμένουμε δεύτερη φορά, ξαναζητιέται μόνη της σε λίγο
        const g = await getRouteGeometry(seq);
        geometry = g.geometry; legs = applyWalkLegs(seq, g.legs);
      } catch (e) {
        approxGeom = true;
        geometry = seq.map((p) => [p.lat, p.lng]);
        legs = [];
        for (let i = 0; i < seq.length - 1; i++) {
          const d = haversine(seq[i], seq[i + 1]) * 1.3;
          legs.push({ distance: d, duration: d / 8.3 });
        }
      }
      // legs: ένα για κάθε στάση + (προαιρετικά) το τελευταίο προς το τέλος
      const doneIds = doneList.map((s) => s.id);
      S.route = {
        order: [...doneIds, ...orderedTodo.map((s) => s.id)],
        legs: [...doneIds.map(() => ({ duration: 0, distance: 0 })), ...legs],
        geometry,
        startedAt: Date.now(),
        pre: doneIds.length,
        origin,
        approx: approxGeom
      };
      save(); render(); fitAll();
      busy(false);
      toast(approxGeom ? 'Η διαδρομή υπολογίστηκε κατά προσέγγιση (πρόβλημα σύνδεσης με τον server δρομολόγησης).' : 'Η διαδρομή είναι έτοιμη!');
      approxTries = 0; retryApprox();
      setSheet('peek'); setTimeout(fitAll, 320);
    } catch (e) {
      console.error(e);
      busy(false);
      toast('Κάτι πήγε στραβά: ' + e.message);
    }
  }
  $('btnOptimize').onclick = optimize;

  // ---------- Βοηθητικά UI ----------
  let toastT = null;
  function toast(msg) {
    const t = $('toast');
    t.classList.remove('with-btn'); undoSnap = null;
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.add('hidden'), 3200);
  }
  function busy(on, text) {
    $('busy').classList.toggle('hidden', !on);
    if (text) $('busyText').textContent = text;
  }


  // ---------- Λειτουργία οδήγησης ----------
  let driveOpen = false, wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
      else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { /* δεν υποστηρίζεται */ }
  }
  document.addEventListener('visibilitychange', () => { if (driveOpen && document.visibilityState === 'visible') keepAwake(true); });

  function openDrive() {
    closeMapPopup();
    if (!S.route) { toast('Κάνε πρώτα βελτιστοποίηση διαδρομής'); return; }
    driveOpen = true; $('drive').classList.remove('hidden'); keepAwake(true); renderDrive();
  }
  function closeDrive() { driveOpen = false; $('drive').classList.add('hidden'); keepAwake(false); }

  // «↶ Αναίρεση» της τελευταίας στάσης (μένει 15 λεπτά, ακόμα κι αφού γυρίσεις από το Google Maps)
  function lastDoneStop() {
    const l = S.lastDone;
    if (!l || Date.now() - l.at > 15 * 60000) return null;
    const s = S.stops.find((x) => x.id === l.id);
    return s && s.done ? s : null;
  }
  function undoLastHtml(cls) {
    const s = lastDoneStop();
    return s ? `<button class="btn ${cls}" data-undo-last>${ic('undo')} Αναίρεση: ${esc(title(s).split(',')[0])} <small>(${s.failed ? 'αποτυχία' : (s.partial ? 'μερική' : 'παραδόθηκε')})</small></button>` : '';
  }
  function bindUndoLast(root) {
    root.querySelectorAll('[data-undo-last]').forEach((b) => {
      b.onclick = () => { const s = lastDoneStop(); if (!s) return; S.lastDone = null; markDone(s.id, false); toast('Η στάση επανήλθε ως επόμενη'); };
    });
  }

  function renderDrive() {
    const list = orderedStops();
    const next = list.find((s) => !s.done);
    const etas = computeEtas(list);
    const done = list.filter((s) => s.done).length;
    $('dProgress').textContent = `${done}/${list.length} παραδόθηκαν`;
    if (!next) {
      $('dBody').innerHTML = `<div class="d-finish">🎉<br>Τελείωσες όλες τις στάσεις!</div>`;
      return;
    }
    const idx = list.indexOf(next);
    const after = list.slice(idx + 1).find((s) => !s.done);
    const eta = etas[next.id];
    const n = nextChunk().length;
    $('dBody').innerHTML = `
      ${undoLastHtml('d-undo')}
      <div class="d-label">Στάση ${idx + 1} από ${list.length}${eta ? ' · άφιξη ~' + fmtClock(eta.at) : ''}</div>
      <div class="d-title">${esc(title(next))}</div>
      ${next.pkgs ? `<div class="d-note"><b class="pkg-badge${next.pkgs > 1 ? ' multi' : ''}">${ic('package')} ${pkgsText(next.pkgs)}</b></div>` : ''}
      ${whoText(next) ? `<div class="d-note">${ic('user')} ${esc(whoText(next))}</div>` : ''}
      ${next.note ? `<div class="d-note">${ic('note')} ${esc(next.note)}</div>` : ''}
      ${next.phone ? `<a class="btn btn-ghost d-call" href="tel:${esc(next.phone.replace(/\s/g, ''))}">${ic('phone')} ${esc(next.phone)}</a>` : ''}
      <button class="btn btn-success d-big" id="dDoneGo"><span>${ic('check')} Παραδόθηκε</span><small>${after ? 'και πλοήγηση στην επόμενη' : 'τελευταία στάση'}</small></button>
      <div class="d-row">
        <button class="btn btn-primary d-mid" id="dNav">${ic('nav')} Πλοήγηση</button>
        <button class="btn btn-ghost d-mid" id="dDoneOnly">${ic('check')} Μόνο παραδόθηκε</button>
      </div>
      <button class="btn btn-ghost d-mid d-wide" id="dFull">${ic('map')} ${chunkLabel()} στο Google Maps</button>
      <button class="btn btn-fail d-mid d-wide" id="dFail">${ic('x')} Αποτυχία παράδοσης</button>`;
    $('dNav').onclick = () => navigateTo(next);
    $('dFull').onclick = () => { const u = googleFullRouteUrl(); startBatch(); openUrl(u); };
    $('dDoneOnly').onclick = () => markDone(next.id, true, true);
    $('dFail').onclick = () => markFailed(next.id);
    bindUndoLast($('dBody'));
    $('dDoneGo').onclick = () => {
      markDone(next.id, true);
      const nn = orderedStops().find((s) => !s.done);
      if (nn) navigateTo(nn);
    };
  }
  if ($('btnDrive')) $('btnDrive').onclick = openDrive;
  $('dClose').onclick = closeDrive;

  // ---------- Κάρτα που σέρνεται (κάτω / μέση / πάνω) ----------
  const sheet = $('sheet'), sheetBody = $('sheetBody');
  let sheetState = 'half', sheetY = 0;
  function vh() { return document.getElementById('app').clientHeight; }
  function safeTop() { return parseInt(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0; }
  function barH() { const b = $('optimizeBar'); return getComputedStyle(b).display === 'none' ? 0 : b.offsetHeight; }
  // Ύψος «κάτω» θέσης: φαίνεται η επόμενη στάση (με τα κουμπιά της) ή η αναζήτηση
  function peekHeight() {
    const next = $('nextCard');
    const el = !next.classList.contains('hidden') ? $('nextActions') : $('addBlock');
    const bodyTop = sheetBody.getBoundingClientRect().top - sheet.getBoundingClientRect().top;
    const elBottom = el.getBoundingClientRect().bottom - sheetBody.getBoundingClientRect().top + sheetBody.scrollTop;
    const safeB = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')) || 0;
    return Math.min(vh() * 0.6, bodyTop + elBottom + 14 + (barH() || safeB));
  }
  function snapY(state) {
    const H = vh();
    if (state === 'full') return safeTop() + 56;
    if (state === 'half') return Math.max(safeTop() + 120, H * 0.48);
    return Math.max(H * 0.4, H - peekHeight());
  }
  function applySheet(y, animate) {
    sheetY = y;
    sheet.classList.toggle('anim', !!animate);
    sheet.style.transform = `translateY(${y}px)`;
    document.documentElement.style.setProperty('--sheet-top', y + 'px');
  }
  // Οριζόντια οθόνη (κινητό στη βάση): η λίστα γίνεται στήλη αριστερά, ο χάρτης δεξιά
  function isLand() { return window.innerWidth > window.innerHeight && window.innerHeight < 560; }
  function setSheet(state, animate = true) {
    sheetState = state;
    document.body.classList.toggle('land', isLand());
    if (isLand()) {
      sheet.classList.add('full');
      sheet.style.transform = 'none';
      document.documentElement.style.setProperty('--sheet-top', '0px');
      document.documentElement.style.setProperty('--map-bottom', '0px');
      return;
    }
    sheet.classList.toggle('full', state === 'full');
    if (state !== 'full') sheetBody.scrollTop = 0;
    applySheet(snapY(state), animate);
    // ο χάρτης «τελειώνει» εκεί που αρχίζει η κάρτα (εκτός από την πάνω θέση)
    const visible = vh() - snapY(state === 'full' ? 'half' : state);
    document.documentElement.style.setProperty('--map-bottom', Math.max(0, visible) + 'px');
  }
  // ο browser μερικές φορές «σπρώχνει» τη σελίδα όταν ανοίγει το πληκτρολόγιο — την επαναφέρουμε
  $('app').addEventListener('scroll', () => { $('app').scrollTop = 0; });
  (function sheetGestures() {
    let y0 = 0, x0s = 0, t0 = 0, startY = 0, mode = null, fromHandle = false, lastY = 0, lastT = 0, vel = 0;
    const order = ['peek', 'half', 'full'];
    sheet.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || isLand()) { mode = 'scroll'; return; }
      y0 = lastY = e.touches[0].clientY; x0s = e.touches[0].clientX; t0 = lastT = Date.now(); startY = sheetY; mode = null; vel = 0;
      fromHandle = !!e.target.closest('.sheet-handle');
      if (e.target.closest('.drag-h')) mode = 'scroll'; // αλλαγή σειράς, όχι μετακίνηση κάρτας
    }, { passive: true });
    sheet.addEventListener('touchmove', (e) => {
      if (e.touches.length !== 1 || isLand()) return;
      const y = e.touches[0].clientY, dy = y - y0;
      if (!mode) {
        const dxs = e.touches[0].clientX - x0s;
        if (Math.abs(dy) < 6 && Math.abs(dxs) < 6) return;
        if (Math.abs(dxs) > Math.abs(dy) && !fromHandle) { mode = 'h'; return; } // οριζόντιο σύρσιμο στάσης
        if (fromHandle || sheetState !== 'full') mode = 'drag';
        else if (sheetBody.scrollTop <= 0 && dy > 0) mode = 'drag';
        else mode = 'scroll';
      }
      if (mode !== 'drag') return;
      e.preventDefault(); // σταματάει και το «τράβηγμα για ανανέωση»
      const now = Date.now();
      vel = (y - lastY) / Math.max(1, now - lastT); lastY = y; lastT = now;
      const minY = snapY('full'), maxY = vh() - 90;
      applySheet(Math.min(maxY, Math.max(minY, startY + dy)), false);
    }, { passive: false });
    sheet.addEventListener('touchend', () => {
      if (mode !== 'drag') return;
      mode = null;
      let target = nearestState();
      if (Math.abs(vel) > 0.45) {
        // γρήγορο «πέταγμα»: πάει στην επόμενη θέση προς την κατεύθυνση της κίνησης
        const ys = order.map((st) => ({ st, y: snapY(st) }));
        if (vel < 0) { const up = ys.filter((o) => o.y < sheetY - 10).sort((a, b) => b.y - a.y)[0]; target = up ? up.st : 'full'; }
        else { const dn = ys.filter((o) => o.y > sheetY + 10).sort((a, b) => a.y - b.y)[0]; target = dn ? dn.st : 'peek'; }
      }
      setSheet(target);
    });
    function nearestState() {
      let best = 'half', d = Infinity;
      order.forEach((st) => { const dd = Math.abs(snapY(st) - sheetY); if (dd < d) { d = dd; best = st; } });
      return best;
    }
    // πάτημα στο χερούλι: εναλλαγή κάτω <-> μέση/πάνω
    $('sheetHandle').addEventListener('click', () => setSheet(sheetState === 'peek' ? 'half' : (sheetState === 'half' ? 'full' : 'peek')));
    // ποντίκι (υπολογιστής): σύρσιμο από το χερούλι
    $('sheetHandle').addEventListener('mousedown', (e) => {
      const y0m = e.clientY, s0 = sheetY;
      const mm = (ev) => applySheet(Math.min(vh() - 90, Math.max(snapY('full'), s0 + ev.clientY - y0m)), false);
      const mu = () => { window.removeEventListener('mousemove', mm); window.removeEventListener('mouseup', mu); setSheet(nearestState()); };
      window.addEventListener('mousemove', mm); window.addEventListener('mouseup', mu);
    });
  })();
  window.addEventListener('resize', () => setSheet(sheetState, false));
  window.addEventListener('orientationchange', () => setTimeout(() => { setSheet(sheetState, false); if (!RootingNav.active()) fitAll(); }, 350));
  // πληκτρολόγιο: η αναζήτηση ανεβαίνει πάνω για να μην κρύβεται
  searchEl.addEventListener('focus', () => setSheet('full'));
  $('btnReopt').onclick = optimize;

  // ---------- Επιλογή χάρτη ----------
  const MAP_MONTH_LIMIT = 9500;
  // Διαδρομές πλοήγησης από Google (Routes API): 10.000 δωρεάν τον μήνα -> σταματάμε στις 9.500
  const ROUTES_MONTH_LIMIT = 9500;
  function routesUsage() { const u = S.settings.routesUsage || {}; return u.month === monthKey() ? u.count : 0; }
  function routesOn() { return !!S.settings.googleKey && !!S.settings.googleNav && (routesUsage() < ROUTES_MONTH_LIMIT || paidChoice('routes') === 'paid'); }
  function countRoutes() { S.settings.routesUsage = { month: monthKey(), count: routesUsage() + 1 }; save(); warn80('routes'); }
  // Ανάγνωση screenshots με Google (Cloud Vision): 1.000 δωρεάν εικόνες τον μήνα -> σταματάμε στις 950
  const VISION_MONTH_LIMIT = 950;
  function visionUsage() { const u = S.settings.visionUsage || {}; return u.month === monthKey() ? u.count : 0; }
  function visionOn() { return !!S.settings.googleKey && !!S.settings.visionOcr && (visionUsage() < VISION_MONTH_LIMIT || paidChoice('vision') === 'paid'); }
  function countVision(n) { S.settings.visionUsage = { month: monthKey(), count: visionUsage() + (n || 1) }; save(); warn80('vision'); }
  function mapUsage() { const u = S.settings.mapUsage || {}; return u.month === monthKey() ? u.count : 0; }
  function useGoogleMap() { return !!S.settings.googleKey && S.settings.mapEngine !== 'free' && (mapUsage() < MAP_MONTH_LIMIT || paidChoice('map') === 'paid') && !googleAuthFailed; }
  async function startMap() {
    const el = $('map');
    const center = myPos || S.lastPos || (S.stops[0] ? { lat: S.stops[0].lat, lng: S.stops[0].lng } : (S.start || DEFAULT_CENTER));
    if (S.settings.googleKey && S.settings.mapEngine !== 'free' && !googleAuthFailed) await paidGate('map');
    if (useGoogleMap()) {
      try {
        await loadGoogleCore();
        mv = await RootingMapView.createGoogle(el, center, S.settings.googleMapId, googleScheme());
        S.settings.mapUsage = { month: monthKey(), count: mapUsage() + 1 }; save(); warn80('map');
      } catch (e) { console.warn('Google map', e); mv = null; el.innerHTML = ''; }
    }
    if (!mv) mv = RootingMapView.createLeaflet(el, center);
    mv.onLongPress(onMapLongPress);
    if (mv.onTap) mv.onTap((lat, lng) => { if (pendingFix) { const f = pendingFix; pendingFix = null; f(lat, lng); } });
    $('btnTraffic').classList.toggle('hidden', !mv.canTraffic);
    $('btnSat').classList.toggle('hidden', !mv.canSatellite);
    if (mv.canSatellite && S.settings.satellite) { mv.setSatellite(true); $('btnSat').classList.add('on'); }
    if (mv.canRotate) mv.onRotate((rot) => $('btnNorth').classList.toggle('hidden', !rot));
    applyTheme();
    showMe();
  }
  function onGoogleAuthFailure() {
    if (mv && mv.kind === 'google') {
      toast('Ο χάρτης Google δεν δέχτηκε το κλειδί — χρησιμοποιείται ο δωρεάν χάρτης');
      $('map').innerHTML = ''; mv = null;
      const el = $('map').cloneNode(false); $('map').replaceWith(el);
      mv = RootingMapView.createLeaflet(el, DEFAULT_CENTER);
      mv.onLongPress(onMapLongPress);
      if (mv.onTap) mv.onTap((lat, lng) => { if (pendingFix) { const f = pendingFix; pendingFix = null; f(lat, lng); } });
      $('btnTraffic').classList.add('hidden'); $('btnNorth').classList.add('hidden'); $('btnSat').classList.add('hidden');
      applyTheme(); render(); fitAll(); showMe();
    }
  }
  let trafficOn = false;
  $('btnTraffic').onclick = () => { trafficOn = !trafficOn; mv.setTraffic(trafficOn); $('btnTraffic').classList.toggle('on', trafficOn); };
  $('btnNorth').onclick = () => mv.resetNorth();

  // ---------- Εμφάνιση: Αυτόματο / Ανοιχτό / Σκούρο ----------
  const sysDark = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : { matches: false };
  function themeSetting() { return S.settings.theme || 'auto'; }
  function wantDark() { const t = themeSetting(); return t === 'dark' || (t === 'auto' && sysDark.matches); }
  function googleScheme() { const t = themeSetting(); return t === 'dark' ? 'DARK' : t === 'light' ? 'LIGHT' : 'FOLLOW_SYSTEM'; }
  function applyTheme() {
    const t = themeSetting(), dark = wantDark();
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b0f17' : '#2563eb');
    $('map').classList.toggle('dark-tiles', !!(mv && mv.kind === 'leaflet' && dark));
    document.querySelectorAll('#themeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.theme === t));
  }
  // ο χάρτης Google δεν αλλάζει χρώμα αφού φορτώσει: τον ξαναφορτώνουμε στην ίδια θέση
  async function restartMapForTheme() {
    if (!mv || mv.kind !== 'google') return;
    const rendered = mv.scheme === 'FOLLOW_SYSTEM' ? sysDark.matches : mv.scheme === 'DARK';
    if (rendered === wantDark() && (mv.scheme === 'FOLLOW_SYSTEM') === (themeSetting() === 'auto')) return;
    if (window.RootingNav && RootingNav.active()) return; // όχι στη μέση της πλοήγησης
    const c = mv.getCenter(), z = mv.getZoom();
    const el = $('map').cloneNode(false); $('map').replaceWith(el);
    mv = null; trafficOn = false; $('btnTraffic').classList.remove('on');
    await startMap();
    mv.setView(c.lat, c.lng, z);
    render();
  }
  function setTheme(t) { S.settings.theme = t; save(); applyTheme(); restartMapForTheme(); }
  document.querySelectorAll('#themeSeg button').forEach((b) => { b.onclick = () => setTheme(b.dataset.theme); });
  if (sysDark.addEventListener) sysDark.addEventListener('change', () => { if (themeSetting() === 'auto') applyTheme(); });
  applyTheme();

  // ---------- Μενού χάρτη (☰) ----------
  function setMenu(open) {
    $('mapMenu').classList.toggle('hidden', !open);
    $('btnMenu').classList.toggle('open', open);
    $('btnMenu').setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  $('btnMenu').onclick = (e) => { e.stopPropagation(); setMenu($('mapMenu').classList.contains('hidden')); };
  $('mapMenu').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('pointerdown', (e) => { if (!$('mapMenu').classList.contains('hidden') && !e.target.closest('.map-ctrls')) setMenu(false); }, true);
  $('btnSettings').addEventListener('click', () => setMenu(false));
  $('btnReport').onclick = () => { setMenu(false); openReport(); };

  // ---------- Αναφορά ημέρας ----------
  function reportData() {
    const all = orderedStops();
    const done = all.filter((x) => x.done && !x.failed), fail = all.filter((x) => x.failed || x.partial), pend = all.filter((x) => !x.done);
    // μερική στάση: τα δέματα όσων παρέλαβαν μετράνε στα παραδομένα, των υπολοίπων στις αποτυχίες
    const fpk = (x) => failedPeople(x).reduce((a, p) => a + (p.pkgs || 1), 0);
    const pk = (x) => (x.pickup ? 0 : (x.partial ? Math.max(0, (x.pkgs || 1) - fpk(x)) : (x.pkgs || 1)));
    const pkF = (x) => (x.partial ? fpk(x) : pk(x));
    const times = all.filter((x) => x.done && x.doneAt).map((x) => x.doneAt).sort((a, b) => a - b);
    const byReason = new Map();
    fail.forEach((x) => { const r = x.failReason || 'χωρίς λόγο'; if (!byReason.has(r)) byReason.set(r, []); byReason.get(r).push(x); });
    return { all, done, fail, pend, pkDone: done.reduce((a, x) => a + pk(x), 0), pkFail: fail.reduce((a, x) => a + pkF(x), 0),
      pickups: done.filter((x) => x.pickup), first: times[0], last: times[times.length - 1], byReason };
  }
  function fmtSpan(ms) { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}ω ${m % 60}'` : `${m}'`; }
  function reportText(r) {
    const d = new Date().toLocaleDateString('el-GR', { weekday: 'long', day: 'numeric', month: 'numeric' });
    const line = (x) => '  • ' + title(x).split(',').slice(0, 2).join(',') + (x.partial ? ' — ' + failedPeople(x).map((p) => p.name).join(', ') + ' (μόνο)' : (whoText(x) ? ' — ' + whoText(x) : ''));
    const out = [`Αναφορά ${d}`, '',
      `✓ Παραδόθηκαν: ${r.done.length} στάσεις (${r.pkDone} δέματα)`,
      `✗ Αποτυχίες: ${r.fail.length} στάσεις (${r.pkFail} δέματα)`];
    if (r.pickups.length) out.push(`↑ Παραλαβές από κατάστημα: ${r.pickups.length}`);
    if (r.pend.length) out.push(`… Εκκρεμούν: ${r.pend.length}`);
    if (r.first) out.push(`Ώρες: ${fmtClock(r.first)} – ${fmtClock(r.last)} (${fmtSpan(r.last - r.first)})`);
    r.byReason.forEach((xs, reason) => { out.push('', `✗ ${reason} (${xs.length}):`); xs.forEach((x) => out.push(line(x))); });
    if (r.pend.length) { out.push('', 'Εκκρεμούν:'); r.pend.forEach((x) => out.push(line(x))); }
    return out.join('\n');
  }
  function openReport() {
    const r = reportData();
    if (!r.all.length) { toast('Δεν υπάρχουν στάσεις σήμερα'); return; }
    const rows = (xs) => xs.map((x) => { const w = x.partial ? failedPeople(x).map((p) => p.name).join(', ') + ' (μόνο αυτός/ή)' : whoText(x); return `<li><b>${esc(title(x).split(',')[0])}</b>${w ? `<small>${esc(w)}</small>` : ''}</li>`; }).join('');
    openModal('Αναφορά ημέρας', `
      <div class="rep-tiles">
        <div class="rep-tile ok"><b>${r.done.length}</b><span>παραδόθηκαν</span><small>${r.pkDone} δέματα</small></div>
        <div class="rep-tile bad"><b>${r.fail.length}</b><span>αποτυχίες${r.fail.some((x) => x.partial) ? ' <small>(και μερικές)</small>' : ''}</span><small>${r.pkFail} δέματα</small></div>
        <div class="rep-tile"><b>${r.pend.length}</b><span>εκκρεμούν</span><small>${r.first ? fmtClock(r.first) + '–' + fmtClock(r.last) : '&nbsp;'}</small></div>
      </div>
      ${r.first ? `<p class="muted small">Από την πρώτη ως την τελευταία ολοκλήρωση: <b>${fmtSpan(r.last - r.first)}</b>${r.pickups.length ? ` · ${r.pickups.length} παραλαβές από κατάστημα` : ''}</p>` : ''}
      ${[...r.byReason.entries()].map(([reason, xs]) => `<div class="rep-sec"><h4 class="fail-txt">${ic('x')} ${esc(reason)} (${xs.length})</h4><ul class="rep-list">${rows(xs)}</ul></div>`).join('')}
      ${r.pend.length ? `<div class="rep-sec"><h4>Εκκρεμούν (${r.pend.length})</h4><ul class="rep-list">${rows(r.pend)}</ul></div>` : ''}
      <div class="grid2" style="margin-top:12px">
        <button class="btn btn-primary" id="repShare">${ic('download')} Κοινοποίηση</button>
        <button class="btn btn-ghost" id="repCopy">Αντιγραφή</button>
      </div>`, (b) => {
      const txt = reportText(r);
      b.querySelector('#repShare').onclick = async () => {
        try { if (navigator.share) { await navigator.share({ title: 'Αναφορά ημέρας', text: txt }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
        b.querySelector('#repCopy').click();
      };
      b.querySelector('#repCopy').onclick = async () => {
        try { await navigator.clipboard.writeText(txt); toast('Αντιγράφηκε'); } catch (e) { toast('Δεν ήταν δυνατή η αντιγραφή'); }
      };
    });
  }

  // ---------- Εκκίνηση ----------
  render();
  setSheet(S.route ? 'peek' : 'half', false);
  startMap().then(() => {
    render();
    if (S.route && (!S.route.legs || S.route.approx)) scheduleLegs(); // στατιστικά που χάθηκαν παλιότερα / διαδρομή κατά προσέγγιση
    // Άνοιγμα: πρώτα στην τελευταία γνωστή θέση, μετά στη σημερινή μόλις τη βρει το GPS
    if (S.lastPos) mv.setView(S.lastPos.lat, S.lastPos.lng, 15);
    else if (S.stops.length) fitAll();
    getPosition(15000).then((pos) => { mv.setView(pos.lat, pos.lng, 15); startWatch(); })
      .catch(() => { if (!S.lastPos && S.stops.length) fitAll(); });
    // μετά από αλλαγή κλειδιού: δοκιμή και εμφάνιση αποτελέσματος
    try {
      if (sessionStorage.getItem('rooting.testGoogle')) { sessionStorage.removeItem('rooting.testGoogle'); openSettings(true); }
      else if (sessionStorage.getItem('rooting.guideTest')) { sessionStorage.removeItem('rooting.guideTest'); openGuide(true); }
      // νέος οδηγός (χωρίς κλειδί): ο οδηγός ρύθμισης ανοίγει μόνος του, εκεί που είχε μείνει
      else if (!S.settings.googleKey && !(S.settings.guide && S.settings.guide.done)) openGuide();
      else setTimeout(() => maybeBackupReminder(false), 2500);
    } catch (e) { /* ignore */ }
  });
  // ---------- Αυτόματη ενημέρωση ----------
  // Η εφαρμογή στην αρχική οθόνη του iPhone κρατάει δικό της αντίγραφο. Ελέγχουμε το version.json
  // (χωρίς cache) στο άνοιγμα και κάθε φορά που επιστρέφεις στην εφαρμογή· αν άλλαξε, ανανεώνουμε.
  let updateT = null;
  function updateMustWait() {
    const el = document.activeElement;
    return RootingNav.active() || !$('busy').classList.contains('hidden') || !$('modal').classList.contains('hidden') ||
      !!document.querySelector('.video-tap, .reason-bar:not(.hidden)') || !!(el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && el.value);
  }
  // Είναι ολόκληρη η έκδοση v στη μνήμη; (ο service worker τα γράφει όλα μαζί ή τίποτα)
  async function versionReady(v) {
    for (let i = 0; i < 40; i++) {
      if (await caches.has('rooting-v' + v)) {
        const c = await caches.open('rooting-v' + v), keys = await c.keys();
        const good = async () => { const r = await c.match('app.js'); return !!r && (await r.text()).includes(`APP_VERSION = '${v}'`); };
        if (await good()) return true;
        if (keys.length) { // το GitHub έδωσε ακόμα παλιό αρχείο: ξανακατεβάζουμε από πάνω, χωρίς να σβήσουμε τίποτα
          for (const q of keys) { const r = await RootingGeo.fetchT(q.url, { cache: 'reload' }, 15000); if (r.ok) await c.put(q, r); }
          return good();
        }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  }
  // ζητάμε από το κινητό να μη σβήνει μόνο του τα δεδομένα της εφαρμογής όταν λείπει χώρος
  if (!DEMO && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  let updating = false;
  async function checkForUpdate() {
    if (updating) return;
    updating = true;
    try { await checkForUpdate0(); } finally { updating = false; }
  }
  async function checkForUpdate0() {
    try {
      const r = await RootingGeo.fetchT('version.json?t=' + Date.now(), { cache: 'no-store' }, 10000);
      if (!r.ok) return;
      const v = String((await r.json()).version);
      if (v === APP_VERSION) return;
      // ποτέ στη μέση της δουλειάς (η ανανέωση κλείνει την πλοήγηση και χάνει όσα διαβάζονται): ξαναδοκιμάζουμε σε λίγο
      if (updateMustWait()) { clearTimeout(updateT); updateT = setTimeout(checkForUpdate, 20000); return; }
      let tried = null;
      try { tried = sessionStorage.getItem('rooting.updatedTo'); } catch (e) { /* ignore */ }
      if (tried === v) return; // ήδη προσπαθήσαμε σε αυτή τη συνεδρία — όχι ατέρμονες ανανεώσεις
      // Πρώτα κατεβαίνει ΟΛΟΚΛΗΡΗ η νέα έκδοση και μετά ανανεώνουμε. Αν χαθεί το σήμα στη μέση, μένει η παλιά και δουλεύει.
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      const later = (ms) => { clearTimeout(updateT); updateT = setTimeout(checkForUpdate, ms); };
      if (reg) {
        await reg.update().catch(() => {});
        if (!(await versionReady(v))) { later(60000); return; }
      }
      if (updateMustWait()) { later(20000); return; } // άρχισες κάτι όσο κατέβαινε
      try { sessionStorage.setItem('rooting.updatedTo', v); } catch (e) { /* ignore */ }
      toast('Νέα έκδοση — ανανέωση…');
      setTimeout(() => location.reload(), 600);
    } catch (e) { /* χωρίς σύνδεση: συνεχίζουμε με ό,τι έχουμε */ }
  }
  checkForUpdate();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {}));
  }
})();
