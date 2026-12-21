// Walls engine: exact, event-driven ball physics + genetic-algorithm solver.
// Shared verbatim by the page, the Web Worker and the Node test harness.
var WALLS = (function () {
  'use strict';
  // Measured from the recording (1 unit = 1/100 of the 255 px reference box width):
  // ball 25.5 px across, white walls 12.9 px, red exits 6.4 px, yellow bricks 10.5 px, ghost walls ~11 px,
  // flight speed 255-510 px/s depending on the flick (constant in flight).
  var R_BALL = 5.0, HW = 2.53, SPEED = 200, SPEED_MIN = 100, SPEED_MAX = 200, CHUNK = 1 / 120, EPS = 1e-9;
  // Slingshot (measured from the second recording): the ball rests on an anchor, can be pulled back at most
  // 20 units (4 ball radii), and on release flies from the pulled position back through the anchor at
  // 10 units/s per unit of pull (full pull = 200 units/s = 510 px/s, the top speed seen in the first video).
  var PULL_MAX = 20, PULL_MIN = 3, SPEED_PER_PULL = 10;
  var HW_KIND = { wall: 2.53, red: 1.25, yellow: 2.05, ghost: 2.15, pink: 2.53, door: 2.53, portal: 2.53 };
  var SOLIDS = { wall: 1, red: 1, yellow: 1, pink: 1, ghost: 1, door: 1 };

  // ---------- level preparation ----------
  function prep(level) {
    var L = {
      name: level.name || 'Level', count: level.count | 0,
      r: level.r || R_BALL, hw: HW, speed: level.speed || SPEED,
      spawn: level.spawn ? level.spawn.slice() : [50, 150],
      fixedSpawn: !!level.fixedSpawn, zone: null, maxPull: level.maxPull || PULL_MAX,
      segs: [], arcs: [], circles: [], hasMoving: false, period: 1, src: level
    };
    (level.segs || []).forEach(function (s, i) {
      var o = { ax: s.a[0], ay: s.a[1], bx: s.b[0], by: s.b[1], k: s.k || 'wall', c: s.c || null, pair: s.pair, side: s.side || 0, e0: s.e0, e1: s.e1, move: s.move || null, i: i, hw: s.hw || HW_KIND[s.k || 'wall'] || HW };
      if (o.move) {
        L.hasMoving = true;
        L.period = Math.max(L.period, motionPeriod(o.move));
      }
      L.segs.push(o);
    });
    (level.arcs || []).forEach(function (a) {
      L.arcs.push({ cx: a.c[0], cy: a.c[1], rad: a.rad, a0: a.a0, a1: a.a1, k: a.k || 'wall' });
    });
    (level.circles || []).forEach(function (c) {
      var cm = c.move && c.move.type === 'hop' ? c.move : null;
      if (cm) { L.hasMoving = true; L.period = Math.max(L.period, 2 * (cm.dwell + cm.travel)); }
      L.circles.push({ x: c.p[0], y: c.p[1], rad: c.rad || 6, k: c.k, c: c.c || null, ang: c.ang || 0, move: cm });
    });
    segEnds(L.segs);
    // portal partners
    L.segs.forEach(function (s) {
      if (s.k === 'portal') s.partner = L.segs.filter(function (o) { return o !== s && o.k === 'portal' && o.c === s.c; })[0];
    });
    // static bounds of the box
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    function ext(x, y) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
    L.segs.forEach(function (s) { if (!s.move) { ext(s.ax, s.ay); ext(s.bx, s.by); } });
    L.arcs.forEach(function (a) { ext(a.cx - a.rad, a.cy - a.rad); ext(a.cx + a.rad, a.cy + a.rad); });
    L.bounds = [x0 - L.hw, y0 - L.hw, x1 + L.hw, y1 + L.hw];
    L.nCp = L.circles.filter(function (c) { return c.k === 'checkpoint'; }).length;
    L.nPink = L.segs.filter(function (s) { return s.k === 'pink'; }).length;
    L.reds = L.segs.filter(function (s) { return s.k === 'red'; });
    L.diag = Math.hypot(x1 - x0, y1 - y0);
    L.arcs.forEach(function (A) {
      A.full = ((A.a1 - A.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) > 2 * Math.PI - 1e-5 || Math.abs(A.a1 - A.a0) >= 2 * Math.PI - 1e-5;
      A.e0x = A.cx + Math.cos(A.a0) * A.rad; A.e0y = A.cy + Math.sin(A.a0) * A.rad; A.e1x = A.cx + Math.cos(A.a1) * A.rad; A.e1y = A.cy + Math.sin(A.a1) * A.rad;
    });
    L.maxTravel = (L.count + 12) * L.diag * 6 + 4000;
    compile(L);
    // levels whose state never changes along a flight: any point on a trajectory is an equivalent start
    L.shiftable = !L.hasMoving && L.reds.length > 0 && L.circles.length === 0 &&
      L.segs.every(function (q) { return q.k === 'wall' || q.k === 'red'; }) && L.arcs.every(function (a) { return a.k === 'wall'; });
    buildReach(L);
    return L;
  }

  // Square ends: an end is extended by hw only where it meets another wall at an angle (a corner),
  // so corners are filled but a wall that continues straight into an exit stays flush with it.
  function segEnds(segs) {
    segs.forEach(function (s) {
      s.ext0 = 0; s.ext1 = 0; if (s.move) return;
      var ux = s.bx - s.ax, uy = s.by - s.ay, l = Math.sqrt(ux * ux + uy * uy); if (!l) return; ux /= l; uy /= l;
      segs.forEach(function (o) {
        if (o === s || o.move || o.k === 'portal') return;
        var vx = o.bx - o.ax, vy = o.by - o.ay, m = Math.sqrt(vx * vx + vy * vy); if (!m) return;
        if (Math.abs(ux * vy / m - uy * vx / m) < 1e-6) return;
        var at0 = (Math.abs(o.ax - s.ax) < 1e-6 && Math.abs(o.ay - s.ay) < 1e-6) || (Math.abs(o.bx - s.ax) < 1e-6 && Math.abs(o.by - s.ay) < 1e-6);
        var at1 = (Math.abs(o.ax - s.bx) < 1e-6 && Math.abs(o.ay - s.by) < 1e-6) || (Math.abs(o.bx - s.bx) < 1e-6 && Math.abs(o.by - s.by) < 1e-6);
        if (at0) s.ext0 = Math.max(s.ext0, o.hw); if (at1) s.ext1 = Math.max(s.ext1, o.hw);
      });
      // an end measured from a picture (or set in the creator) wins over the corner rule
      if (s.e0 != null) s.ext0 = s.e0; if (s.e1 != null) s.ext1 = s.e1;
    });
  }
  // thickness + end extensions for raw level JSON segments (used by the editor's renderer)
  function segMeta(rawSegs) {
    var o = rawSegs.map(function (s) { return { ax: s.a[0], ay: s.a[1], bx: s.b[0], by: s.b[1], k: s.k || 'wall', move: s.move, e0: s.e0, e1: s.e1, hw: s.hw || HW_KIND[s.k || 'wall'] || HW }; });
    segEnds(o); return o;
  }
  // Checkpoints can hop between two spots (measured: wait ~2.0 s, slide ~0.13 s, carrying a caught ball).
  function cpAt(C0, t, out) {
    var m = C0.move; out[0] = C0.x; out[1] = C0.y; if (!m) return out;
    var P = 2 * (m.dwell + m.travel), u = ((t % P) + P) % P, f;
    if (u < m.dwell) f = 0; else if (u < m.dwell + m.travel) f = (u - m.dwell) / m.travel;
    else if (u < 2 * m.dwell + m.travel) f = 1; else f = 1 - (u - 2 * m.dwell - m.travel) / m.travel;
    f = f * f * (3 - 2 * f); out[0] += m.dx * f; out[1] += m.dy * f; return out;
  }
  // ---------- moving walls ----------
  // slide:  smooth back-and-forth (sine) by ±(dx,dy) over `period`
  // linear: constant-speed back-and-forth between the start and +(dx,dy) over `period` (there and back)
  // hop:    waits `dwell`, slides `travel` seconds (eased) to +(dx,dy), waits, slides back
  // rot:    turns around (cx,cy) at w rad/s
  // swing:  pendulum around (cx,cy): angle = amp * sin(2*pi*t/period + ph)
  function motionPeriod(m) {
    if (m.type === 'rot') return 2 * Math.PI / Math.abs(m.w || 1);
    if (m.type === 'hop') return 2 * (m.dwell + m.travel);
    return m.period || 2;
  }
  function moveFrac(m, t) { // translation fraction for slide / linear / hop
    var ph = m.ph || 0;
    if (m.type === 'slide') return Math.sin(2 * Math.PI * t / m.period + ph);
    if (m.type === 'linear') { var u = t / m.period + ph / (2 * Math.PI); u -= Math.floor(u); return u < 0.5 ? 2 * u : 2 - 2 * u; }
    var P = 2 * (m.dwell + m.travel), v = (((t + ph / (2 * Math.PI) * P) % P) + P) % P, f; // hop
    if (v < m.dwell) f = 0; else if (v < m.dwell + m.travel) f = (v - m.dwell) / m.travel;
    else if (v < 2 * m.dwell + m.travel) f = 1; else f = 1 - (v - 2 * m.dwell - m.travel) / m.travel;
    return f * f * (3 - 2 * f);
  }
  // moving segment geometry at time t
  function segAt(s, t, out) {
    var m = s.move;
    if (!m) { out[0] = s.ax; out[1] = s.ay; out[2] = s.bx; out[3] = s.by; return out; }
    if (m.type === 'rot' || m.type === 'swing') {
      var a = m.type === 'rot' ? m.w * t + (m.ph || 0) : m.amp * Math.sin(2 * Math.PI * t / m.period + (m.ph || 0)), c = Math.cos(a), sn = Math.sin(a);
      var ux = s.ax - m.cx, uy = s.ay - m.cy, vx = s.bx - m.cx, vy = s.by - m.cy;
      out[0] = m.cx + ux * c - uy * sn; out[1] = m.cy + ux * sn + uy * c;
      out[2] = m.cx + vx * c - vy * sn; out[3] = m.cy + vx * sn + vy * c;
    } else {
      var f = moveFrac(m, t);
      out[0] = s.ax + m.dx * f; out[1] = s.ay + m.dy * f; out[2] = s.bx + m.dx * f; out[3] = s.by + m.dy * f;
    }
    return out;
  }

  // ---------- flat, precomputed geometry (built once per level) ----------
  var K_WALL = 0, K_RED = 1, K_YEL = 2, K_PINK = 3, K_GHOST = 4, K_DOOR = 5, K_PORTAL = 6;
  var KIND = { wall: 0, red: 1, yellow: 2, pink: 3, ghost: 4, door: 5, portal: 6 };
  var ST = 14; // stride: ax ay bx by ux uy len hw midx midy boundR ext0 ext1 pad
  function compile(L) {
    var n = L.segs.length, G = new Float64Array(n * ST), kind = new Int8Array(n), col = new Int8Array(n), mov = new Uint8Array(n), pad = new Int8Array(n);
    var colors = {}, nc = 0;
    function cidx(c) { if (c == null) return -1; if (!(c in colors)) colors[c] = nc++; return colors[c]; }
    L.segs.forEach(function (s, i) {
      kind[i] = KIND[s.k] | 0; col[i] = cidx(s.c); mov[i] = s.move ? 1 : 0; pad[i] = s.k === 'portal' && s.side ? (s.side > 0 ? 1 : -1) : 0;
      fillGeo(G, i * ST, s.ax, s.ay, s.bx, s.by, s.hw, L.r, s.ext0, s.ext1);
    });
    var nC = L.circles.length, CG = new Float64Array(nC * 4), ck = new Int8Array(nC), cc = new Int8Array(nC);
    L.circles.forEach(function (c, i) {
      CG[i * 4] = c.x; CG[i * 4 + 1] = c.y; CG[i * 4 + 2] = c.k === 'arrow' ? c.rad * 0.5 : c.rad; CG[i * 4 + 3] = c.ang;
      ck[i] = c.k === 'checkpoint' ? 0 : c.k === 'key' ? 1 : 2; cc[i] = cidx(c.c);
    });
    L.staticOverlap = function (x, y, margin) { // ball at (x,y) would overlap (or come within margin of) a fixed solid wall
      var rr = (L.r + (margin || 0)) * (L.r + (margin || 0));
      for (var i = 0; i < n; i++) { if (mov[i]) continue; var kk = kind[i]; if (kk === K_GHOST || kk === K_PORTAL || kk === K_RED) continue;
        var o = i * ST, ux = G[o + 4], uy = G[o + 5], rx = x - G[o], ry = y - G[o + 1], ps = rx * ux + ry * uy, pn = ry * ux - rx * uy, x0 = -G[o + 11], x1 = G[o + 6] + G[o + 12], hw = G[o + 7];
        var qs = ps < x0 ? x0 : ps > x1 ? x1 : ps, qn = pn < -hw ? -hw : pn > hw ? hw : pn; if ((ps - qs) * (ps - qs) + (pn - qn) * (pn - qn) < rr - 1e-6) return true; }
      return false;
    };
    L.colorNames = Object.keys(colors).sort(function (a, b) { return colors[a] - colors[b]; });
    L.C = { G: G, kind: kind, col: col, mov: mov, pad: pad, n: n, CG: CG, ck: ck, cc: cc, nC: nC, tmp: new Float64Array(ST),
      broken: new Uint8Array(n), thru: new Float64Array(n), ghost: new Uint8Array(n), pink: new Uint8Array(n), cp: new Uint8Array(nC) };
  }
  function fillGeo(G, o, ax, ay, bx, by, hw, r, e0, e1) {
    e0 = e0 || 0; e1 = e1 || 0;
    var ex = bx - ax, ey = by - ay, len = Math.sqrt(ex * ex + ey * ey);
    G[o] = ax; G[o + 1] = ay; G[o + 2] = bx; G[o + 3] = by;
    G[o + 4] = len > 0 ? ex / len : 1; G[o + 5] = len > 0 ? ey / len : 0; G[o + 6] = len; G[o + 7] = hw;
    G[o + 8] = (ax + bx) / 2; G[o + 9] = (ay + by) / 2; G[o + 10] = len / 2 + Math.max(e0, e1) + hw * 1.4143 + r + 1e-6; G[o + 11] = e0; G[o + 12] = e1;
  }

  // ---------- exact ray tests (ball centre p, unit dir d) ----------
  var HN = new Float64Array(2); // normal of the last hit
  // Ray vs a square-ended wall (a rectangle from a to b, extended by hw past each end, hw thick)
  // grown by the ball radius r: a rounded rectangle. Only "entering" hits count; returns t or -1.
  function rayBox(px, py, dx, dy, G, o, r, tmax) {
    // quick reject with the bounding circle
    var mx = px - G[o + 8], my = py - G[o + 9], bb = mx * dx + my * dy, Rb = G[o + 10], cc = mx * mx + my * my - Rb * Rb;
    if (cc > 0 && (bb > 0 || bb * bb < cc)) return -1;
    var ax = G[o], ay = G[o + 1], ux = G[o + 4], uy = G[o + 5], len = G[o + 6], hw = G[o + 7], R = hw + r;
    var rx = px - ax, ry = py - ay;
    var ps = rx * ux + ry * uy, pn = ry * ux - rx * uy;
    var ds = dx * ux + dy * uy, dn = dy * ux - dx * uy;
    var t, q, x0 = -G[o + 11], x1 = len + G[o + 12];
    // moving away from the wall's band or past its ends: no contact possible (skips most walls on most bounces)
    if (pn >= R - 1e-7 ? dn >= 0 : (-pn >= R - 1e-7 && dn <= 0)) return -1;
    if (ps <= x0 - r + 1e-7 ? ds <= 0 : (ps >= x1 + r - 1e-7 && ds >= 0)) return -1;
    // long faces
    if (pn >= R - 1e-7 && dn < 0) { t = (pn - R) / -dn; q = ps + ds * t; if (t > EPS && t < tmax && q >= x0 && q <= x1) { HN[0] = -uy; HN[1] = ux; return t; } }
    else if (-pn >= R - 1e-7 && dn > 0) { t = (-pn - R) / dn; q = ps + ds * t; if (t > EPS && t < tmax && q >= x0 && q <= x1) { HN[0] = uy; HN[1] = -ux; return t; } }
    // square ends
    var e0 = x0 - r, e1 = x1 + r;
    if (ps <= e0 + 1e-7 && ds > 0) { t = (e0 - ps) / ds; q = pn + dn * t; if (t > EPS && t < tmax && q >= -hw && q <= hw) { HN[0] = -ux; HN[1] = -uy; return t; } }
    else if (ps >= e1 - 1e-7 && ds < 0) { t = (ps - e1) / -ds; q = pn + dn * t; if (t > EPS && t < tmax && q >= -hw && q <= hw) { HN[0] = ux; HN[1] = uy; return t; } }
    // rounded corners (radius r) at the four rectangle corners
    var best = tmax, found = 0, bnx = 0, bny = 0, r2 = r * r;
    for (var c = 0; c < 4; c++) {
      var cs = c < 2 ? x0 : x1, cn = (c & 1) ? hw : -hw;
      var ox = rx - (ux * cs - uy * cn), oy = ry - (uy * cs + ux * cn);  // ball relative to corner
      var b2 = ox * dx + oy * dy; if (b2 >= 0) continue;
      var c2 = ox * ox + oy * oy - r2; if (c2 < -1e-7) continue;
      var disc = b2 * b2 - c2; if (disc < 0) continue;
      t = -b2 - Math.sqrt(disc);
      if (t > EPS && t < best) { best = t; found = 1; bnx = (ox + dx * t) / r; bny = (oy + dy * t) / r; }
    }
    if (!found) return -1;
    HN[0] = bnx; HN[1] = bny; return best;
  }
  // ray crossing the thin centre line of a segment (triggers)
  function rayCross(px, py, dx, dy, G, o, tmax) {
    var ex = G[o + 2] - G[o], ey = G[o + 3] - G[o + 1], den = dx * ey - dy * ex;
    if (den < 1e-14 && den > -1e-14) return -1;
    var qx = G[o] - px, qy = G[o + 1] - py;
    var t = (qx * ey - qy * ex) / den, s = (qx * dy - qy * dx) / den;
    return t > EPS && t < tmax && s >= 0 && s <= 1 ? t : -1;
  }
  function rayCircleIn(px, py, dx, dy, cx, cy, R, tmax) {
    var mx = px - cx, my = py - cy, b = mx * dx + my * dy;
    if (b >= 0) return -1;
    var c = mx * mx + my * my - R * R;
    if (c < 0) return -1;
    var disc = b * b - c; if (disc < 0) return -1;
    var t = -b - Math.sqrt(disc);
    return t > EPS && t < tmax ? t : -1;
  }
  function angIn(a, a0, a1) {
    var tw = 2 * Math.PI, span = ((a1 - a0) % tw + tw) % tw, x = ((a - a0) % tw + tw) % tw;
    return x <= span;
  }
  function rayArc(px, py, dx, dy, A, R, tmax) {
    var best = tmax, found = 0, bnx = 0, bny = 0;
    var mx = px - A.cx, my = py - A.cy, b = mx * dx + my * dy, d2 = mx * mx + my * my;
    var Ro = A.rad + R, c = d2 - Ro * Ro, t, hx, hy;
    if (c >= -1e-7 && b < 0) {
      var disc = b * b - c;
      if (disc >= 0) {
        t = -b - Math.sqrt(disc);
        if (t > EPS && t < best) { hx = mx + dx * t; hy = my + dy * t; if (A.full || angIn(Math.atan2(hy, hx), A.a0, A.a1)) { best = t; found = 1; bnx = hx / Ro; bny = hy / Ro; } }
      }
    }
    var Ri = A.rad - R;
    if (!found && Ri > 0 && d2 <= Ri * Ri + 1e-7) {
      var disc2 = b * b - (d2 - Ri * Ri);
      if (disc2 >= 0) {
        t = -b + Math.sqrt(disc2);
        if (t > EPS && t < best) { hx = mx + dx * t; hy = my + dy * t; if (A.full || angIn(Math.atan2(hy, hx), A.a0, A.a1)) { best = t; found = 1; bnx = -hx / Ri; bny = -hy / Ri; } }
      }
    }
    if (!A.full) for (var e = 0; e < 2; e++) {
      var cx = e ? A.e1x : A.e0x, cy = e ? A.e1y : A.e0y;
      var qx = px - cx, qy = py - cy, bb = qx * dx + qy * dy, cc = qx * qx + qy * qy - R * R;
      if (cc < -1e-7 || bb >= 0) continue;
      var di = bb * bb - cc; if (di < 0) continue;
      t = -bb - Math.sqrt(di);
      if (t > EPS && t < best) { best = t; found = 1; bnx = (px + dx * t - cx) / R; bny = (py + dy * t - cy) / R; }
    }
    if (!found) return -1;
    HN[0] = bnx; HN[1] = bny; return best;
  }

  // ---------- simulation (one code path for solver and playback, so results match bit for bit) ----------
  function snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open) {
    var k = {}; for (var i = 0; i < L.colorNames.length; i++) if (keys & (1 << i)) k[L.colorNames[i]] = 1;
    return { left: left, bounces: bounces, broken: C.broken.slice(), solidGhost: C.ghost.slice(), pinkHit: C.pink.slice(), cp: C.cp.slice(), keys: k, cpDone: cpDone, pinkDone: pinkDone, open: open };
  }
  function newState(L) { var C = L.C; return { left: L.count, bounces: 0, broken: new Uint8Array(C.n), solidGhost: new Uint8Array(C.n), pinkHit: new Uint8Array(C.n), cp: new Uint8Array(C.nC), keys: {}, cpDone: 0, pinkDone: 0, open: false }; }
  function cloneState(s) { return s; }

  // gene = [x, y, theta, t0]; opts.rec -> record path nodes with state snapshots
  function simulate(L, g, opts) {
    var rec = opts && opts.rec ? [] : null;
    var C = L.C, G = C.G, kind = C.kind, col = C.col, mov = C.mov, pad = C.pad, n = C.n, CG = C.CG, ck = C.ck, cc = C.cc, nC = C.nC;
    var broken = C.broken, ghost = C.ghost, pinkHit = C.pink, cpHit = C.cp, thru = C.thru;
    broken.fill(0); ghost.fill(0); pinkHit.fill(0); cpHit.fill(0); thru.fill(-1);
    var maxTravel = (opts && opts.maxTravel) || L.maxTravel;
    var px = g[0], py = g[1], dx = Math.cos(g[2]), dy = Math.sin(g[2]), t = g[3] || 0, t0 = t;
    var left = opts && opts.count != null ? opts.count : L.count, bounces = 0, keys = 0, cpDone = 0, pinkDone = 0, nCp = L.nCp, nPink = L.nPink;
    var open = left === 0 && nCp === 0 && nPink === 0, pts = opts && opts.pts, redLog = opts && opts.redLog;
    var R = L.hw + L.r, rb = L.r, speed = g[4] || L.speed, travel = 0, guard = 0, moving = L.hasMoving, horizon0 = moving ? speed * CHUNK : 1e7, stage = 0, cpos = [0, 0];
    var B = L.bounds, bx0 = B[0] - L.r, by0 = B[1] - L.r, bx1 = B[2] + L.r, by1 = B[3] + L.r;
    var arcs = L.arcs, nA = arcs.length, tmp = C.tmp, segs = L.segs, circ = L.circles;
    var lastBx = px, lastBy = py, openRay = open ? [px, py, dx, dy] : null;
    var result = 'timeout', shaping = 0, deathX = 0, deathY = 0, capIdx = -1;
    if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'launch' });
    while (guard++ < 4e6) {
      var best = moving ? speed * CHUNK : 1e7, ev = 0, idx = -1, enx = 0, eny = 0, th, hvx = 0, hvy = 0;
      for (var i = 0; i < n; i++) {
        var k = kind[i], o = i * ST, GG = G;
        if (k === K_RED) { if (open) continue; }
        else if (k === K_YEL) { if (broken[i]) continue; }
        else if (k === K_DOOR) { if (keys & (1 << col[i])) continue; }
        if (mov[i]) {
          segAt(segs[i], t, geoTmp); segAt(segs[i], t + 1e-4, geoTmp2);
          fillGeo(tmp, 0, geoTmp[0], geoTmp[1], geoTmp[2], geoTmp[3], G[o + 7], rb, G[o + 11], G[o + 12]); GG = tmp; o = 0;
          if (k !== K_PORTAL && !(k === K_GHOST && !ghost[i])) {
            if (thru[i] > t) continue; // passing over a pinched ball
            // in the wall's frame the wall stands still and the ball moves with (ball velocity - wall velocity)
            var sp0 = ((px - tmp[0]) * tmp[4] + (py - tmp[1]) * tmp[5]) / (tmp[6] || 1); sp0 = sp0 < 0 ? 0 : sp0 > 1 ? 1 : sp0;
            var wvx = ((geoTmp2[0] - geoTmp[0]) * (1 - sp0) + (geoTmp2[2] - geoTmp[2]) * sp0) * 1e4, wvy = ((geoTmp2[1] - geoTmp[1]) * (1 - sp0) + (geoTmp2[3] - geoTmp[3]) * sp0) * 1e4;
            var rvx = dx * speed - wvx, rvy = dy * speed - wvy, rl = Math.sqrt(rvx * rvx + rvy * rvy);
            if (rl > 1e-9) {
              pushOut(px, py, tmp, rb);
              // pinched against a fixed wall: let the moving wall pass over the ball rather than push it through
              if (PO[2] > 0) { if (L.staticOverlap(PO[0], PO[1], 0)) { thru[i] = t + 0.3; continue; } px = PO[0]; py = PO[1]; }
              th = rayBox(px, py, rvx / rl, rvy / rl, tmp, 0, rb, best * rl / speed);
              if (th > 0) { th = th * speed / rl; if (th < best) { best = th; ev = 1; idx = i; enx = HN[0]; eny = HN[1]; hvx = wvx; hvy = wvy; } }
            }
            continue;
          }
        }
        if (k === K_PORTAL) { th = pad[i] ? rayBox(px, py, dx, dy, GG, o, rb, best) : rayCross(px, py, dx, dy, GG, o, best); if (th > 0) { best = th; ev = 3; idx = i; enx = HN[0]; eny = HN[1]; } }
        else if (k === K_GHOST && !ghost[i]) { th = rayCross(px, py, dx, dy, GG, o, best); if (th > 0) { best = th; ev = 2; idx = i; } }
        else { th = rayBox(px, py, dx, dy, GG, o, rb, best); if (th > 0) { best = th; ev = 1; idx = i; enx = HN[0]; eny = HN[1]; } }
      }
      for (var a = 0; a < nA; a++) {
        if (arcs[a].k === 'red' && open) continue;
        th = rayArc(px, py, dx, dy, arcs[a], R, best);
        if (th > 0) { best = th; ev = 4; idx = a; enx = HN[0]; eny = HN[1]; }
      }
      for (var c = 0; c < nC; c++) {
        var q = ck[c];
        if (q === 0 ? cpHit[c] : q === 1 ? (keys & (1 << cc[c])) : 0) continue;
        if (circ[c].move) { cpAt(circ[c], t, cpos); th = rayCircleIn(px, py, dx, dy, cpos[0], cpos[1], CG[c * 4 + 2], best); }
        else th = rayCircleIn(px, py, dx, dy, CG[c * 4], CG[c * 4 + 1], CG[c * 4 + 2], best);
        if (th > 0) { best = th; ev = 5; idx = c; }
      }
      var tout = 1e18, tq;
      if (dx > 0) { tq = (bx1 - px) / dx; if (tq < tout) tout = tq; } else if (dx < 0) { tq = (bx0 - px) / dx; if (tq < tout) tout = tq; }
      if (dy > 0) { tq = (by1 - py) / dy; if (tq < tout) tout = tq; } else if (dy < 0) { tq = (by0 - py) / dy; if (tq < tout) tout = tq; }
      if (tout > EPS && tout < best) { best = tout; ev = 6; }

      px += dx * best; py += dy * best; t += best / speed; travel += best;
      if (travel > maxTravel) { result = 'timeout'; break; }
      if (ev === 0) continue;

      if (ev === 1 || ev === 4) {
        var kk = ev === 1 ? kind[idx] : (arcs[idx].k === 'red' ? K_RED : K_WALL);
        if (kk === K_RED && redLog && ev === 1) {
          var ro = idx * ST, rux = G[ro + 4], ruy = G[ro + 5];
          var ca = Math.abs((G[ro] - px) * dy - (G[ro + 1] - py) * dx), cb = Math.abs((G[ro + 2] - px) * dy - (G[ro + 3] - py) * dx);
          var face = Math.abs(enx * rux + eny * ruy) < 1e-9 && Math.abs(enx * rux + eny * ruy) < 2;
          redLog.push(bounces + 1, face && ca >= G[ro + 7] + rb + 1e-6 && cb >= G[ro + 7] + rb + 1e-6 ? 1 : 0);
          kk = K_WALL; // reflect like a wall and keep flying
        }
        if (kk === K_RED) {
          result = 'red'; deathX = px; deathY = py;
          if (ev === 1) {
            var oo = idx * ST, half = G[oo + 6] / 2;
            var e1x = px - G[oo], e1y = py - G[oo + 1], e2x = px - G[oo + 2], e2y = py - G[oo + 3];
            var dE = Math.sqrt(Math.min(e1x * e1x + e1y * e1y, e2x * e2x + e2y * e2y));
            shaping = Math.max(0, 1 - dE / (half + 1e-9));
          }
          break;
        }
        if (left === 0) { result = 'over'; deathX = px; deathY = py; break; }
        left--; bounces++;
        if (ev === 1) {
          if (kk === K_YEL) broken[idx] = 1;
          else if (kk === K_PINK && !pinkHit[idx]) { pinkHit[idx] = 1; pinkDone++; }
        }
        if ((hvx || hvy) && (hvx * enx + hvy * eny) > 0 && L.staticOverlap(px, py, 0.6)) {
          // pinched between a moving wall and a fixed one: the moving wall passes over the ball (the ball keeps going)
          thru[idx] = t + 0.3; left++; bounces--;
        } else if (hvx || hvy) { // moving wall: reflect in its frame, keep the ball's constant speed, always leave the wall
          var rx2 = dx * speed - hvx, ry2 = dy * speed - hvy, rdn = rx2 * enx + ry2 * eny;
          rx2 -= 2 * rdn * enx; ry2 -= 2 * rdn * eny; dx = rx2 + hvx; dy = ry2 + hvy;
          var nl0 = Math.sqrt(dx * dx + dy * dy) || 1; dx /= nl0; dy /= nl0;
          var need = (hvx * enx + hvy * eny) / speed + 0.02, have = dx * enx + dy * eny;
          if (have < need) { dx += (need - have) * enx; dy += (need - have) * eny; nl0 = Math.sqrt(dx * dx + dy * dy); dx /= nl0; dy /= nl0; }
        } else {
          var dn = dx * enx + dy * eny;
          dx -= 2 * dn * enx; dy -= 2 * dn * eny;
          var nl = Math.sqrt(dx * dx + dy * dy); dx /= nl; dy /= nl;
        }
        open = left === 0 && cpDone === nCp && pinkDone === nPink;
        lastBx = px; lastBy = py; if (open && !openRay) openRay = [px, py, dx, dy];
        if (pts) pts.push(px, py, dx, dy);
        if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'bounce', obj: ev === 1 ? 's' + idx : 'a' + idx });
      } else if (ev === 2) {
        ghost[idx] = 1;
        if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'ghost' });
      } else if (ev === 3) {
        var P = segs[idx], Q = P.partner;
        if (Q && pad[idx]) {
          // Portal pads (blue strip on a white block, as in the game): touching the strip sends the ball out of the
          // partner's strip. The frame turns with the pads: the inward normal of one becomes the outward normal of the
          // other, so speed is kept and the exit spot mirrors the entry spot along the strip.
          var ga2 = segAt(P, t, [0, 0, 0, 0]), gb2 = segAt(Q, t, [0, 0, 0, 0]);
          var ax1 = ga2[2] - ga2[0], ay1 = ga2[3] - ga2[1], la = Math.sqrt(ax1 * ax1 + ay1 * ay1), tx1 = ax1 / la, ty1 = ay1 / la;
          var ax2 = gb2[2] - gb2[0], ay2 = gb2[3] - gb2[1], lb = Math.sqrt(ax2 * ax2 + ay2 * ay2), tx2 = ax2 / lb, ty2 = ay2 / lb;
          var sP = P.side > 0 ? 1 : -1, sQ = Q.side > 0 ? 1 : -1;
          var n1x = -ty1 * sP, n1y = tx1 * sP, n2x = -ty2 * sQ, n2y = tx2 * sQ;
          var mx1 = (ga2[0] + ga2[2]) / 2, my1 = (ga2[1] + ga2[3]) / 2, mx2 = (gb2[0] + gb2[2]) / 2, my2 = (gb2[1] + gb2[3]) / 2;
          var off = ((px - mx1) * tx1 + (py - my1) * ty1) / la; off = off < -0.5 ? -0.5 : off > 0.5 ? 0.5 : off;
          // rotation R with R(n1) = -n2 and R(t1) = -t2 (a proper rotation, like stepping through a doorway)
          var da = dx * tx1 + dy * ty1, dnn = -Math.abs(dx * n1x + dy * n1y) - 1e-9; // always leave the partner outwards
          if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'portalIn' });
          dx = -da * tx2 - dnn * n2x; dy = -da * ty2 - dnn * n2y;
          var dl = Math.sqrt(dx * dx + dy * dy); dx /= dl; dy /= dl;
          var gap = Q.hw + rb + 1e-6;
          px = mx2 - off * lb * tx2 + n2x * gap; py = my2 - off * lb * ty2 + n2y * gap;
          if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'portalOut', jump: 1 });
        } else if (Q) {
          var ga = segAt(P, t, [0, 0, 0, 0]), gb = segAt(Q, t, [0, 0, 0, 0]);
          var ex1 = ga[2] - ga[0], ey1 = ga[3] - ga[1], l1 = Math.sqrt(ex1 * ex1 + ey1 * ey1);
          var ex2 = gb[2] - gb[0], ey2 = gb[3] - gb[1], l2 = Math.sqrt(ex2 * ex2 + ey2 * ey2);
          var sp = ((px - ga[0]) * ex1 + (py - ga[1]) * ey1) / (l1 * l1);
          var u1x = ex1 / l1, u1y = ey1 / l1, u2x = ex2 / l2, u2y = ey2 / l2;
          var cu = dx * u1x + dy * u1y, cn = dx * -u1y + dy * u1x;
          if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'portalIn' });
          dx = cu * u2x + cn * -u2y; dy = cu * u2y + cn * u2x;
          px = gb[0] + ex2 * sp + dx * 1e-6; py = gb[1] + ey2 * sp + dy * 1e-6;
          if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'portalOut', jump: 1 });
        }
      } else if (ev === 5) {
        var q2 = ck[idx];
        if (q2 === 0) {
          // Checkpoint (measured from the recording): the ball is caught, pulled to the centre and stops.
          // The bounce count carries on; the player then throws again from here with the same slingshot.
          cpHit[idx] = 1; cpDone++; open = left === 0 && cpDone === nCp && pinkDone === nPink;
          cpAt(circ[idx], t, cpos); px = cpos[0]; py = cpos[1];
          if (rec) rec.push({ t: t, x: px, y: py, dx: 0, dy: 0, sp: 0, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'capture', jump: 1, cp: idx });
          stage++;
          var gb = 6 + (stage - 1) * 4;
          if (g.length < gb + 3) { result = opts && opts.stopAtCapture ? 'captured' : 'stuck'; capIdx = idx; break; }
          var thr = g[gb], want = Math.min(g[gb + 1], L.maxPull), wait = g[gb + 2] || 0;
          t += wait; cpAt(circ[idx], t, cpos);                       // a hopping checkpoint carries the ball while you aim
          var pl = maxPullAlong(L, thr, want, cpos);
          if (pl < PULL_MIN) { result = 'stuck'; capIdx = idx; break; }
          dx = Math.cos(thr); dy = Math.sin(thr); px = cpos[0] - dx * pl; py = cpos[1] - dy * pl; speed = pl * SPEED_PER_PULL;
          lastBx = px; lastBy = py; if (open && !openRay) openRay = [px, py, dx, dy];
          if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: 'relaunch', jump: 1, anchor: [cpos[0], cpos[1]], pull: pl });
          continue;
        }
        else if (q2 === 1) keys |= 1 << cc[idx];
        else { dx = Math.cos(CG[idx * 4 + 3]); dy = Math.sin(CG[idx * 4 + 3]); px = CG[idx * 4]; py = CG[idx * 4 + 1]; }
        if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: ['checkpoint', 'key', 'arrow'][q2], jump: q2 === 2 ? 1 : 0 });
      } else { // ev === 6, left the box
        result = open ? 'win' : 'escape'; break;
      }
    }
    if (rec) rec.push({ t: t, x: px, y: py, dx: dx, dy: dy, sp: speed, S: snapshot(L, C, left, bounces, keys, cpDone, pinkDone, open), ev: result });
    if (result === 'over' && openRay && L.reds.length) {
      var miss = 1e9;
      for (var r = 0; r < L.reds.length; r++) {
        var rs = L.reds[r], rex = rs.bx - rs.ax, rey = rs.by - rs.ay, rlen = Math.sqrt(rex * rex + rey * rey);
        var den = openRay[2] * rey - openRay[3] * rex; if (den < 1e-14 && den > -1e-14) continue;
        var qx = rs.ax - openRay[0], qy = rs.ay - openRay[1];
        var tt = (qx * rey - qy * rex) / den, sv = (qx * openRay[3] - qy * openRay[2]) / den;
        if (tt <= 0) continue;
        var m;
        if (sv < 0) m = -sv * rlen + R; else if (sv > 1) m = (sv - 1) * rlen + R;
        else { // crosses the opening: the ball must also clear both corner caps by R
          var ox = openRay[0], oy = openRay[1], rdx = openRay[2], rdy = openRay[3];
          var da = Math.abs((rs.ax - ox) * rdy - (rs.ay - oy) * rdx), db = Math.abs((rs.bx - ox) * rdy - (rs.by - oy) * rdx);
          m = Math.max(0, R + 1e-6 - da) + Math.max(0, R + 1e-6 - db);
        }
        if (m < miss) miss = m;
      }
      shaping = miss < 1e9 ? 1 / (1 + miss / 5) : 0;
    }
    var nKeys = 0; for (var kb = keys; kb; kb &= kb - 1) nKeys++;
    var tgt = cpDone + pinkDone + nKeys;
    var fit = result === 'win' ? 1e9 : 4 * (bounces < L.count ? bounces : L.count) + 6 * tgt + (result === 'over' ? 2 : 0) + shaping;
    return { result: result, bounces: bounces, left: left, fit: fit, path: rec, time: t - t0, targets: tgt, endX: px, endY: py, capT: t, capIdx: capIdx, stage: stage };
  }
  var geoTmp = [0, 0, 0, 0], geoTmp2 = [0, 0, 0, 0], PO = new Float64Array(3);
  // if a moving wall swept into the ball, put the ball back on its surface (PO = x, y, moved?)
  function pushOut(px, py, G, r) {
    var ux = G[4], uy = G[5], len = G[6], hw = G[7], x0 = -G[11], x1 = len + G[12];
    var rx = px - G[0], ry = py - G[1], ps = rx * ux + ry * uy, pn = ry * ux - rx * uy;
    var qs = ps < x0 ? x0 : ps > x1 ? x1 : ps, qn = pn < -hw ? -hw : pn > hw ? hw : pn, ds = ps - qs, dnn = pn - qn, d = Math.sqrt(ds * ds + dnn * dnn);
    PO[2] = 0; if (d >= r - 1e-7) return;
    if (d < 1e-9) { // centre inside the rectangle: leave through the nearest side
      var cands = [[ps - x0, -1, 0], [x1 - ps, 1, 0], [pn + hw, 0, -1], [hw - pn, 0, 1]], m = cands[0];
      for (var k = 1; k < 4; k++) if (cands[k][0] < m[0]) m = cands[k];
      ds = m[1]; dnn = m[2]; d = 1; qs = m[1] < 0 ? x0 : m[1] > 0 ? x1 : ps; qn = m[2] < 0 ? -hw : m[2] > 0 ? hw : pn;
    }
    var fs = qs + ds / d * (r + 1e-6), fn = qn + dnn / d * (r + 1e-6);
    PO[0] = G[0] + ux * fs - uy * fn; PO[1] = G[1] + uy * fs + ux * fn; PO[2] = 1;
  }
  function distPtSeg(x, y, ax, ay, bx, by) {
    var ex = bx - ax, ey = by - ay, l2 = ex * ex + ey * ey, s = l2 ? ((x - ax) * ex + (y - ay) * ey) / l2 : 0;
    s = s < 0 ? 0 : s > 1 ? 1 : s;
    var qx = x - ax - ex * s, qy = y - ay - ey * s;
    return Math.sqrt(qx * qx + qy * qy);
  }

  // ---------- where the ball may be placed (drag-reachable from spawn) ----------
  function overlaps(L, x, y, S) {
    var R = L.hw + L.r, geo = [0, 0, 0, 0], r = L.r;
    for (var i = 0; i < L.segs.length; i++) {
      var s = L.segs[i];
      if ((s.k === 'portal' && !s.side) || s.k === 'ghost') continue;
      segAt(s, 0, geo);
      var ex = geo[2] - geo[0], ey = geo[3] - geo[1], len = Math.sqrt(ex * ex + ey * ey) || 1e-9, ux = ex / len, uy = ey / len;
      var qx = x - geo[0], qy = y - geo[1], ps = qx * ux + qy * uy, pn = qy * ux - qx * uy;
      var ds = Math.max(-s.ext0 - ps, 0, ps - len - s.ext1), dn = Math.max(Math.abs(pn) - s.hw, 0);
      if (ds * ds + dn * dn < r * r) return true;
    }
    for (var a = 0; a < L.arcs.length; a++) {
      var A = L.arcs[a], dx = x - A.cx, dy = y - A.cy, d = Math.sqrt(dx * dx + dy * dy);
      if (Math.abs(d - A.rad) < R && angIn(Math.atan2(dy, dx), A.a0, A.a1)) return true;
      for (var e = 0; e < 2; e++) {
        var an = e ? A.a1 : A.a0;
        var ex0 = x - A.cx - Math.cos(an) * A.rad, ey0 = y - A.cy - Math.sin(an) * A.rad; if (ex0 * ex0 + ey0 * ey0 < R * R) return true;
      }
    }
    var B = L.bounds;
    return x < B[0] || x > B[2] || y < B[1] || y > B[3];
  }
  function buildReach(L) {
    var B = L.bounds, step = 1;
    var W = Math.ceil((B[2] - B[0]) / step) + 1, H = Math.ceil((B[3] - B[1]) / step) + 1;
    var grid = new Uint8Array(W * H), cells = [];
    var Z = L.zone; // optional [x0,y0,x1,y1] spawn zone
    var sx = Math.round((L.spawn[0] - B[0]) / step), sy = Math.round((L.spawn[1] - B[1]) / step);
    var q = [sy * W + sx]; grid[sy * W + sx] = 2;
    while (q.length) {
      var id = q.pop(), cx = id % W, cy = (id / W) | 0;
      var x = B[0] + cx * step, y = B[1] + cy * step;
      cells.push(id);
      var nb = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var k = 0; k < 4; k++) {
        var nx = cx + nb[k][0], ny = cy + nb[k][1];
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        var nid = ny * W + nx; if (grid[nid]) continue;
        var X = B[0] + nx * step, Y = B[1] + ny * step;
        if (Z && (X < Z[0] || X > Z[2] || Y < Z[1] || Y > Z[3])) { grid[nid] = 1; continue; }
        if (overlaps(L, X, Y, null)) { grid[nid] = 1; continue; }
        grid[nid] = 2; q.push(nid);
      }
    }
    L.reach = { grid: grid, W: W, H: H, step: step, cells: cells };
  }
  function validPos(L, x, y) {
    var Rc = L.reach, B = L.bounds;
    var cx = Math.round((x - B[0]) / Rc.step), cy = Math.round((y - B[1]) / Rc.step);
    if (cx < 0 || cy < 0 || cx >= Rc.W || cy >= Rc.H) return false;
    if (Rc.grid[cy * Rc.W + cx] !== 2) return false;
    return !overlaps(L, x, y, null);
  }

  // ---------- slingshot launch ----------
  // Pulling the ball away from the anchor in direction -(cos th, sin th); walls stop the pull early.
  function maxPullAlong(L, th, want, anchor) {
    var ax = anchor ? anchor[0] : L.spawn[0], ay = anchor ? anchor[1] : L.spawn[1];
    var ok = anchor ? function (x, y) { return !overlaps(L, x, y, null); } : function (x, y) { return validPos(L, x, y); };
    var cx = Math.cos(th), cy = Math.sin(th), p = 0, step = 0.25;
    while (p + step <= want + 1e-9) { var q = p + step; if (!ok(ax - cx * q, ay - cy * q)) break; p = q; }
    if (p < want && p + step > want && ok(ax - cx * want, ay - cy * want)) p = want;
    return p;
  }
  function launchGene(L, th, pull, t0) {
    pull = Math.min(pull, L.maxPull);
    var p = maxPullAlong(L, th, pull);
    if (p < PULL_MIN) return null;
    return [L.spawn[0] - Math.cos(th) * p, L.spawn[1] - Math.sin(th) * p, th, t0 || 0, p * SPEED_PER_PULL, p];
  }

  // ---------- genetic algorithm ----------
  function rng(seed) { // xorshift128+ style, deterministic
    var s0 = seed >>> 0 || 1, s1 = (seed * 2654435761) >>> 0 || 7;
    return function () {
      var x = s0, y = s1; s0 = y; x ^= x << 23; x ^= x >>> 17; x ^= y ^ (y >>> 26); s1 = x;
      return ((s0 + s1) >>> 0) / 4294967296;
    };
  }
  function GA(L, opts) {
    opts = opts || {};
    var R = rng(opts.seed || 12345), N = opts.pop || 40, ELITE = opts.elite || 6;
    var TAU = 2 * Math.PI, B = L.bounds, cells = L.reach.cells, Rc = L.reach;
    function gauss() { return Math.sqrt(-2 * Math.log(R() + 1e-300)) * Math.cos(TAU * R()); }
    // internal genome h = [angle, pull, t0] + [angle, pull, wait] for each checkpoint throw
    var NS = 1 + L.nCp, WAITMAX = L.hasMoving ? L.period : 0, WAIT0 = 0.8;
    function build(h) {
      var g = launchGene(L, h[0], L.fixedSpawn ? L.maxPull : h[1], h[2]);
      if (!g) return null;
      for (var s2 = 1; s2 < NS; s2++) g.push(h[s2 * 3], L.fixedSpawn ? L.maxPull : h[s2 * 3 + 1], L.hasMoving ? h[s2 * 3 + 2] : WAIT0, 0);
      return g;
    }
    function stageRand(h, s2) { h[s2 * 3] = R() * TAU; h[s2 * 3 + 1] = R() < 0.35 ? L.maxPull : PULL_MIN + R() * (L.maxPull - PULL_MIN); h[s2 * 3 + 2] = s2 === 0 ? (L.hasMoving ? R() * L.period : 0) : R() * WAITMAX; }
    function randomH() {
      for (var k = 0; k < 40; k++) { var h = []; for (var s2 = 0; s2 < NS; s2++) stageRand(h, s2); if (build(h)) return h; }
      var hh = []; for (var s3 = 0; s3 < NS; s3++) stageRand(hh, s3); return hh;
    }
    // Step sizes: chaotic levels separate two throws 1e-15 rad apart within ~30 bounces, while flat-walled levels
    // stay close for hundreds. So each candidate carries its own step size (self-adaptive, like an evolution
    // strategy): a child inherits its parent's size, jittered, and good sizes spread with good throws. Steps go
    // down to the last digit of a double; a share of children still take a heavy-tailed jump of any size.
    var ADAPT = opts.adapt !== false, SMIN = 1e-16, LN10 = Math.log(10);
    function scaleFor(p) {
      if (!ADAPT || p.ls == null || R() < 0.5) return Math.pow(10, -13 + 13 * Math.pow(R(), 0.7));
      return Math.max(SMIN, Math.min(1, Math.exp(p.ls * LN10 + gauss() * 1.6)));
    }
    function mutateH(p) {
      var h = p.slice(), sc = ADAPT ? scaleFor(p) : Math.pow(10, -13 + 13 * Math.pow(R(), 0.7)), w = R();
      h.ls = Math.log(sc) / LN10;
      var s2 = NS > 1 && R() < 0.6 ? 1 + ((R() * (NS - 1)) | 0) : 0, o = s2 * 3;   // later throws get most of the attention
      if (R() < 0.04 && s2 > 0) { stageRand(h, s2); h.ls = null; return h; }
      if (w < 0.65 || L.fixedSpawn) h[o] += gauss() * sc * TAU;
      else if (w < 0.85) h[o + 1] += gauss() * sc * L.maxPull;
      else { h[o] += gauss() * sc * TAU; h[o + 1] += gauss() * sc * L.maxPull; }
      if (L.hasMoving && R() < 0.4) h[o + 2] += gauss() * sc * L.period;
      h[o] = ((h[o] % TAU) + TAU) % TAU;
      h[o + 1] = Math.min(L.maxPull, Math.max(PULL_MIN, h[o + 1]));
      if (L.hasMoving) h[o + 2] = ((h[o + 2] % L.period) + L.period) % L.period;
      if (h[o] === p[o] && h[o + 1] === p[o + 1]) h[o] = h[o] + (R() < 0.5 ? -1 : 1) * 4.5e-16 * (1 + (R() * 8 | 0)); // never a clone
      return h;
    }
    function crossH(a, b) { // swap whole throws between parents
      var h = []; for (var s2 = 0; s2 < NS; s2++) { var src = R() < 0.5 ? a : b; h.push(src[s2 * 3], src[s2 * 3 + 1], src[s2 * 3 + 2]); } h.ls = R() < 0.5 ? a.ls : b.ls; return h;
    }
    var randomGene = randomH, mutate = mutateH, cross = crossH;
    var gen = 0, evals = 0, best = null, NI = opts.islands || 4, restarts = 0;
    function evalG(h) {
      evals++; var g = build(h);
      if (!g) return { h: h, g: [L.spawn[0], L.spawn[1], h[0], 0, 0, 0], fit: -1, res: 'blocked', bounces: 0 };
      var r = simulate(L, g); return { h: h, g: g, fit: r.fit, res: r.result, bounces: r.bounces };
    }
    function newIsland() { var p = []; for (var i = 0; i < N; i++) p.push(evalG(randomGene())); return { pop: p, best: null, stale: 0 }; }
    var islands = []; for (var k = 0; k < NI; k++) islands.push(newIsland());
    function stepIsland(I) {
      var pop = I.pop;
      pop.sort(function (a, b) { return b.fit - a.fit; });
      if (!I.best || pop[0].fit > I.best.fit) { I.best = pop[0]; I.stale = 0; } else I.stale++;
      if (!best || I.best.fit > best.fit) best = I.best;
      if (best.res === 'win') return true;
      function tourn() { var a = pop[(R() * pop.length) | 0], b = pop[(R() * pop.length) | 0], c = pop[(R() * pop.length) | 0]; var m = a.fit > b.fit ? a : b; return m.fit > c.fit ? m : c; }
      var next = pop.slice(0, ELITE);
      while (next.length < N) {
        var r = R(), g;
        if (r < 0.06) g = randomGene();
        else if (r < 0.22) g = mutate(cross(tourn().h, tourn().h));
        else g = mutate(R() < 0.5 ? pop[(R() * ELITE) | 0].h : tourn().h);
        next.push(evalG(g));
      }
      I.pop = next;
      return false;
    }
    function step() {
      for (var k = 0; k < NI; k++) {
        if (stepIsland(islands[k])) return best;
        // an island stuck in a dead end is wiped and re-seeded (global best is kept aside)
        if (islands[k].stale > (opts.restart || 300)) { islands[k] = newIsland(); restarts++; }
      }
      gen++;
      return null;
    }
    function genBest() { // best individual in the current generation (not the all-time best)
      var gb = null;
      for (var k = 0; k < NI; k++) { var P = islands[k].pop; for (var i = 0; i < P.length; i++) if (!gb || P[i].fit > gb.fit) gb = P[i]; }
      return gb ? { g: gb.g, fit: gb.fit, res: gb.res, bounces: gb.bounces } : null;
    }
    return {
      step: step,
      stats: function () { return { genBest: genBest(), gen: gen, evals: evals, best: best, restarts: restarts, islands: islands.map(function (I) { return I.best ? { g: I.best.g, fit: I.best.fit, res: I.best.res, bounces: I.best.bounces, stale: I.stale } : null; }) }; }
    };
  }

  return { cpAt: cpAt, launchGene: launchGene, maxPullAlong: maxPullAlong, PULL_MAX: PULL_MAX, PULL_MIN: PULL_MIN, SPEED_PER_PULL: SPEED_PER_PULL, segMeta: segMeta, SPEED_MIN: SPEED_MIN, SPEED_MAX: SPEED_MAX, HW_KIND: HW_KIND, R_BALL: R_BALL, prep: prep, simulate: simulate, GA: GA, segAt: segAt, motionPeriod: motionPeriod, validPos: validPos, overlaps: overlaps, newState: newState, angIn: angIn, cloneState: cloneState };
})();
if (typeof module !== 'undefined') module.exports = WALLS;
