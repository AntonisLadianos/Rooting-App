/*
 * Λύτης διαδρομής (Traveling Salesman Problem).
 * Πίνακας κόστους D[i][j] (χρόνος οδήγησης από i προς j, μπορεί να είναι ασύμμετρος).
 * Ο κόμβος 0 είναι πάντα η αφετηρία.
 * mode:
 *   'open'  -> τελειώνει σε όποια στάση βγει καλύτερα
 *   'cycle' -> επιστρέφει στην αφετηρία
 *   'fixed' -> τελειώνει στον κόμβο n-1 (συγκεκριμένο τέλος)
 * Επιστρέφει τη σειρά των στάσεων (indices του πίνακα, χωρίς αφετηρία/τέλος).
 */
(function (global) {
  'use strict';

  /*
   * Κόστος σειράς: χρόνος οδήγησης. Με opts.windows (ωράρια): προσομοίωση ώρας άφιξης —
   *   νωρίς  -> αναμονή μέχρι να ανοίξει (μετράει σαν χρόνος)
   *   αργά   -> μεγάλη ποινή ανά δευτερόλεπτο καθυστέρησης
   * windows[i] = [ανοίγει, κλείνει] σε δευτερόλεπτα από τώρα, ή null. opts.serviceSec = χρόνος σε κάθε στάση.
   */
  const LATE_PENALTY = 40;
  function makeCost(D, mode, opts) {
    opts = opts || {};
    const n = D.length, endIdx = mode === 'fixed' ? n - 1 : -1;
    const W = opts.windows && opts.windows.some(Boolean) ? opts.windows : null;
    const svc = opts.serviceSec || 0;
    if (!W) {
      return (perm) => {
        let c = D[0][perm[0]];
        for (let i = 0; i < perm.length - 1; i++) c += D[perm[i]][perm[i + 1]];
        const last = perm[perm.length - 1];
        if (mode === 'cycle') c += D[last][0];
        else if (mode === 'fixed') c += D[last][endIdx];
        return c;
      };
    }
    return (perm) => {
      let t = 0, pen = 0, prev = 0;
      for (let i = 0; i < perm.length; i++) {
        const j = perm[i];
        t += D[prev][j];
        const w = W[j];
        if (w) {
          if (t < w[0]) t = w[0];                       // αναμονή
          else if (t > w[1]) pen += (t - w[1]) * LATE_PENALTY;
        }
        t += svc; prev = j;
      }
      if (mode === 'cycle') t += D[prev][0];
      else if (mode === 'fixed') t += D[prev][endIdx];
      return t + pen;
    };
  }
  // Ποιες στάσεις χάνουν το ωράριό τους με αυτή τη σειρά (για προειδοποίηση)
  function lateStops(D, order, opts) {
    const W = opts && opts.windows; if (!W) return [];
    const svc = opts.serviceSec || 0, out = [];
    let t = 0, prev = 0;
    order.forEach((j) => { t += D[prev][j]; const w = W[j]; if (w) { if (t < w[0]) t = w[0]; else if (t > w[1] + 60) out.push(j); } t += svc; prev = j; });
    return out;
  }

  /*
   * Στάσεις που έβαλε ο χρήστης σε συγκεκριμένη θέση: opts.slots = { θέση: στάση }.
   * Ο αλγόριθμος οργανώνει μόνο τις υπόλοιπες, αλλά το κόστος μετράει ολόκληρη τη διαδρομή.
   */
  function withSlots(free, slots) {
    const out = [], n = free.length + Object.keys(slots).length;
    for (let i = 0, k = 0; i < n; i++) out.push(slots[i] != null ? slots[i] : free[k++]);
    return out;
  }

  function solveRoute(D, mode, opts) {
    opts = opts || {};
    const slots = opts.slots && Object.keys(opts.slots).length ? opts.slots : null;
    if (!slots) return solveFree(D, mode, opts, null);
    return withSlots(solveFree(D, mode, opts, slots), slots);
  }
  function solveFree(D, mode, opts, slots) {
    const timeLimit = opts.timeLimitMs || 1500;
    const n = D.length;
    const endIdx = mode === 'fixed' ? n - 1 : -1;
    const nodes = [];
    const held = new Set(slots ? Object.values(slots) : []);
    for (let i = 1; i < n; i++) if (i !== endIdx && !held.has(i)) nodes.push(i);
    const m = nodes.length;
    if (m <= 1) return nodes.slice();

    const full = makeCost(D, mode, opts);
    const cost = slots ? (p) => full(withSlots(p, slots)) : full;

    // Ακριβής λύση για λίγες στάσεις
    if (m <= 8) return bruteForce(nodes, cost);

    const t0 = Date.now();
    let best = nearestNeighbor(D, nodes, mode, endIdx);
    best = localSearch(best, cost);
    let bestCost = cost(best);

    // Iterated Local Search με double-bridge διαταραχές
    let cur = best.slice();
    let curCost = bestCost;
    let iter = 0;
    while (Date.now() - t0 < timeLimit && iter < 5000) {
      iter++;
      const cand = localSearch(doubleBridge(cur), cost);
      const cc = cost(cand);
      if (cc < curCost - 1e-9) {
        cur = cand; curCost = cc;
        if (cc < bestCost - 1e-9) { best = cand.slice(); bestCost = cc; }
      } else if (Math.random() < 0.05) {
        cur = best.slice(); curCost = bestCost;
      }
    }
    return best;
  }

  function bruteForce(nodes, cost) {
    let best = null, bestCost = Infinity;
    const perm = nodes.slice();
    const used = new Array(nodes.length).fill(false);
    const cur = [];
    (function rec() {
      if (cur.length === nodes.length) {
        const c = cost(cur);
        if (c < bestCost) { bestCost = c; best = cur.slice(); }
        return;
      }
      for (let i = 0; i < perm.length; i++) {
        if (used[i]) continue;
        used[i] = true; cur.push(perm[i]);
        rec();
        cur.pop(); used[i] = false;
      }
    })();
    return best;
  }

  function nearestNeighbor(D, nodes, mode, endIdx) {
    const left = new Set(nodes);
    const out = [];
    let at = 0;
    while (left.size) {
      let bj = -1, bd = Infinity;
      for (const j of left) if (D[at][j] < bd) { bd = D[at][j]; bj = j; }
      out.push(bj); left.delete(bj); at = bj;
    }
    return out;
  }

  function localSearch(perm, cost) {
    let p = perm.slice();
    let c = cost(p);
    let improved = true;
    while (improved) {
      improved = false;
      // 2-opt: αναστροφή τμήματος
      for (let i = 0; i < p.length - 1; i++) {
        for (let j = i + 1; j < p.length; j++) {
          const q = p.slice(0, i).concat(p.slice(i, j + 1).reverse(), p.slice(j + 1));
          const qc = cost(q);
          if (qc < c - 1e-9) { p = q; c = qc; improved = true; }
        }
      }
      // Or-opt: μετακίνηση τμήματος 1-3 στάσεων σε άλλη θέση
      for (let len = 1; len <= 3; len++) {
        for (let i = 0; i + len <= p.length; i++) {
          const seg = p.slice(i, i + len);
          const rest = p.slice(0, i).concat(p.slice(i + len));
          for (let k = 0; k <= rest.length; k++) {
            if (k === i) continue;
            for (const s of [seg, seg.slice().reverse()]) {
              const q = rest.slice(0, k).concat(s, rest.slice(k));
              const qc = cost(q);
              if (qc < c - 1e-9) { p = q; c = qc; improved = true; break; }
            }
            if (improved) break;
          }
          if (improved) break;
        }
        if (improved) break;
      }
    }
    return p;
  }

  function doubleBridge(p) {
    const n = p.length;
    if (n < 8) {
      const q = p.slice();
      const a = Math.floor(Math.random() * n), b = Math.floor(Math.random() * n);
      [q[a], q[b]] = [q[b], q[a]];
      return q;
    }
    const cuts = [];
    while (cuts.length < 3) {
      const x = 1 + Math.floor(Math.random() * (n - 1));
      if (!cuts.includes(x)) cuts.push(x);
    }
    cuts.sort((a, b) => a - b);
    const [a, b, c] = cuts;
    return p.slice(0, a).concat(p.slice(c), p.slice(b, c), p.slice(a, b));
  }

  /*
   * «Αφού περνάς, άφησέ την»: μετά τη βέλτιστη σειρά, φέρνει μπροστά όποια στάση χωράει νωρίτερα
   * σχεδόν χωρίς επιπλέον χρόνο (ισοπαλίες: το δρομολόγιο ξαναπερνά από τον ίδιο δρόμο αργότερα).
   *   eps    : μέγιστος επιπλέον χρόνος ανά μετακίνηση (δευτ.)
   *   budget : μέγιστος συνολικός επιπλέον χρόνος (δευτ.)
   */
  function pullForward(D, order, mode, opts) {
    opts = opts || {};
    const eps = opts.eps == null ? 20 : opts.eps;
    const n = D.length, endIdx = mode === 'fixed' ? n - 1 : -1;
    const cost = makeCost(D, mode, opts);
    const slots = Object.entries(opts.slots || {});
    let cur = order.slice();
    if (cur.length < 3) return cur;
    const base = cost(cur);
    const budget = opts.budget == null ? Math.max(60, base * 0.01) : opts.budget;
    let curCost = base;
    const t0 = Date.now();
    for (let i = 0; i < cur.length - 1; i++) {
      if (Date.now() - t0 > (opts.timeLimitMs || 400)) break;
      // Από το σημείο που βρισκόμαστε (prev), ποια από τις επόμενες στάσεις συναντάμε πρώτη ΚΑΙ μπορεί να γίνει
      // τώρα σχεδόν χωρίς επιπλέον χρόνο; (η τωρινή επόμενη έχει κόστος 0, άρα είναι πάντα υποψήφια)
      const prev = i ? cur[i - 1] : 0;
      let best = { d: 0, cand: null, near: D[prev][cur[i]] };
      for (let j = i + 1; j < cur.length; j++) {
        const near = D[prev][cur[j]];
        if (near >= best.near) continue;
        const cand = cur.slice(0, i).concat([cur[j]], cur.slice(i, j), cur.slice(j + 1));
        if (slots.some(([k, v]) => cand[k] !== v)) continue; // θα κουνούσε στάση που κλείδωσε ο χρήστης
        const d = cost(cand) - curCost;
        if (d <= eps && curCost + d - base <= budget) best = { d, cand, near };
      }
      if (best.cand) { cur = best.cand; curCost += best.d; }
    }
    return cur;
  }

  global.solveRoute = solveRoute;
  global.pullForward = pullForward;
  global.lateStops = lateStops;
  if (typeof module !== 'undefined') module.exports = { solveRoute, pullForward, lateStops };
})(typeof window !== 'undefined' ? window : globalThis);
