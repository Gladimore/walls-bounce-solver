// Walls screenshot -> level JSON.  Pure JS (no DOM), shared by the web page and the Node test harness.
// Pipeline: colour classes -> playfield -> anisotropic scale from wall thickness -> per-class skeleton graph
// -> line/arc fitting in level units -> snapping -> blobs (checkpoints, keys, aim dots, ball) -> counter OCR.
var WALLS_I2M = (function () {
  'use strict';
  // measured game constants (units: 1/100 of the reference box width)
  var U = { wallHW: 2.53, redHW: 1.25, yelHW: 2.05, ghostHW: 2.15, ball: 5.0, dot: 2.25, pull: 20 };
  var C_BG = 0, C_WHITE = 1, C_RED = 2, C_YEL = 3, C_PINK = 4, C_GRAY = 5, C_FAINT = 6, C_COL = 7;

  /* ---------------- colour classification ---------------- */
  function classify(px, w, h) {
    var n = w * h, cls = new Uint8Array(n), hue = new Int16Array(n), Ls = new Uint8Array(n), i;
    // background = most common dark luminance
    var hist = new Uint32Array(256);
    for (i = 0; i < n; i++) { var o = i * 4, L = (px[o] + px[o + 1] + px[o + 2]) / 3 | 0; Ls[i] = L; hist[L]++; }
    var bg = 0; for (i = 1; i < 120; i++) if (hist[i] > hist[bg]) bg = i;
    for (i = 0; i < n; i++) {
      var o2 = i * 4, r = px[o2], g = px[o2 + 1], b = px[o2 + 2], L2 = Ls[i];
      var mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx - mn, c = C_BG;
      if (L2 > 175 && sat < 45) c = C_WHITE;
      else if (r > 140 && r - g > 80 && r - b > 60 && !(b > 120 && b > g + 40)) c = C_RED;
      else if (r > 160 && g > 140 && b < 120 && r - b > 80) c = C_YEL;
      else if (r > 170 && b > 120 && g < 120) c = C_PINK;
      else if (sat > 70 && mx > 110) { c = C_COL; hue[i] = hueOf(r, g, b); }
      else if (sat < 34 && L2 >= bg + 42 && L2 <= 185) c = C_GRAY;
      else if (sat < 26 && L2 >= bg + 7 && L2 < bg + 42) c = C_FAINT;
      cls[i] = c;
    }
    return { cls: cls, hue: hue, L: Ls, bg: bg };
  }
  function hueOf(r, g, b) {
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn || 1, h;
    if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    return Math.round((h * 60 + 360) % 360);
  }

  /* ---------------- connected components ---------------- */
  function components(mask, w, h, eight) {
    var lab = new Int32Array(w * h), comps = [], q = new Int32Array(w * h), id = 0;
    for (var s = 0; s < w * h; s++) {
      if (!mask[s] || lab[s]) continue;
      id++; var head = 0, tail = 0; q[tail++] = s; lab[s] = id;
      var x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, area = 0, sx = 0, sy = 0;
      while (head < tail) {
        var p = q[head++], x = p % w, y = (p / w) | 0; area++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue; if (!eight && dx && dy) continue;
          var nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var np = ny * w + nx; if (mask[np] && !lab[np]) { lab[np] = id; q[tail++] = np; }
        }
      }
      comps.push({ id: id, area: area, x0: x0, y0: y0, x1: x1, y1: y1, cx: sx / area, cy: sy / area });
    }
    return { lab: lab, comps: comps };
  }

  /* ---------------- thickness (run-length mode) ---------------- */
  function runMode(mask, w, h, horizontal, box, cap) {
    var hist = new Uint32Array(400); cap = Math.min(399, cap || 399);
    if (horizontal) for (var y = box.y0; y <= box.y1; y++) { var run = 0; for (var x = box.x0; x <= box.x1 + 1; x++) { var v = x <= box.x1 && mask[y * w + x]; if (v) run++; else { if (run > 1 && run < 400) hist[run]++; run = 0; } } }
    else for (var x2 = box.x0; x2 <= box.x1; x2++) { var run2 = 0; for (var y2 = box.y0; y2 <= box.y1 + 1; y2++) { var v2 = y2 <= box.y1 && mask[y2 * w + x2]; if (v2) run2++; else { if (run2 > 1 && run2 < 400) hist[run2]++; run2 = 0; } } }
    // weight by run length (a thick wall contributes many identical runs); take the strongest peak
    var best = 0, bv = 0; for (var i = 2; i <= cap; i++) { var v3 = hist[i] + 0.5 * (hist[i - 1] + hist[i + 1]); if (v3 > bv) { bv = v3; best = i; } }
    // sub-pixel: weighted mean around the peak
    var s = 0, sw = 0; for (var k = Math.max(2, best - 2); k <= best + 2; k++) { s += k * hist[k]; sw += hist[k]; }
    return sw ? s / sw : best;
  }

  /* ---------------- chamfer distance transform (px, 3-4 metric / 3) ---------------- */
  function distT(mask, w, h) {
    var d = new Float32Array(w * h), INF = 1e9, x, y, i;
    for (i = 0; i < w * h; i++) d[i] = mask[i] ? INF : 0;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) { i = y * w + x; if (!d[i]) continue; var v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3); if (y > 0) { v = Math.min(v, d[i - w] + 3); if (x > 0) v = Math.min(v, d[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4); } d[i] = v; }
    for (y = h - 1; y >= 0; y--) for (x = w - 1; x >= 0; x--) { i = y * w + x; if (!d[i]) continue; var u = d[i];
      if (x < w - 1) u = Math.min(u, d[i + 1] + 3); if (y < h - 1) { u = Math.min(u, d[i + w] + 3); if (x < w - 1) u = Math.min(u, d[i + w + 1] + 4); if (x > 0) u = Math.min(u, d[i + w - 1] + 4); } d[i] = u; }
    for (i = 0; i < w * h; i++) d[i] /= 3;
    return d;
  }
  function near(mask, w, h, r) { // pixels within r px of mask
    var inv = new Uint8Array(w * h); for (var i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
    var d = distT(inv, w, h), o = new Uint8Array(w * h); for (i = 0; i < w * h; i++) o[i] = d[i] <= r ? 1 : 0; return o;
  }
  /* ---------------- outline of a solid region (Moore tracing) ---------------- */
  function traceOutline(mask, w, h, start) {
    var dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    var x = start % w, y = (start / w) | 0, sx = x, sy = y, pts = [[x, y]], dir = 6, guard = 0;
    function on(a, b) { return a >= 0 && b >= 0 && a < w && b < h && mask[b * w + a]; }
    do {
      var found = false;
      for (var k = 0; k < 8; k++) { var nd = (dir + 6 + k) % 8, nx = x + dirs[nd][0], ny = y + dirs[nd][1]; if (on(nx, ny)) { x = nx; y = ny; dir = nd; found = true; break; } }
      if (!found) break; pts.push([x, y]);
    } while ((x !== sx || y !== sy) && guard++ < 200000);
    return pts;
  }

  /* ---------------- Zhang–Suen thinning ---------------- */
  function thin(mask, w, h, box) {
    var sk = new Uint8Array(w * h), x, y;
    for (y = box.y0; y <= box.y1; y++) for (x = box.x0; x <= box.x1; x++) sk[y * w + x] = mask[y * w + x] ? 1 : 0;
    var changed = true, del = [];
    function P(xx, yy) { return xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : sk[yy * w + xx]; }
    while (changed) {
      changed = false;
      for (var pass = 0; pass < 2; pass++) {
        del.length = 0;
        for (y = Math.max(1, box.y0); y <= Math.min(h - 2, box.y1); y++) for (x = Math.max(1, box.x0); x <= Math.min(w - 2, box.x1); x++) {
          if (!sk[y * w + x]) continue;
          var p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1), p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
          var B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9; if (B < 2 || B > 6) continue;
          var A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (A !== 1) continue;
          if (pass === 0) { if (p2 * p4 * p6 || p4 * p6 * p8) continue; } else { if (p2 * p4 * p8 || p2 * p6 * p8) continue; }
          del.push(y * w + x);
        }
        for (var d = 0; d < del.length; d++) sk[del[d]] = 0;
        if (del.length) changed = true;
      }
    }
    return sk;
  }

  /* ---------------- skeleton -> graph of polylines ---------------- */
  var NB = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];
  var RING = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  function graph(sk, w, h, box) {
    function on(x, y) { return x >= 0 && y >= 0 && x < w && y < h && sk[y * w + x]; }
    var kind = new Uint8Array(w * h); // 1 end, 2 path, 3 junction
    var x, y;
    for (y = box.y0; y <= box.y1; y++) for (x = box.x0; x <= box.x1; x++) {
      if (!sk[y * w + x]) continue;
      var cross = 0, cnt = 0;
      for (var k = 0; k < 8; k++) { var a = on(x + RING[k][0], y + RING[k][1]), b = on(x + RING[(k + 1) % 8][0], y + RING[(k + 1) % 8][1]); if (!a && b) cross++; if (a) cnt++; }
      kind[y * w + x] = cnt === 0 ? 0 : cross === 1 ? 1 : cross >= 3 ? 3 : 2;
    }
    // cluster junction pixels into nodes
    var node = new Int32Array(w * h).fill(-1), nodes = [];
    for (y = box.y0; y <= box.y1; y++) for (x = box.x0; x <= box.x1; x++) {
      var p = y * w + x; if (kind[p] !== 1 && kind[p] !== 3 || node[p] >= 0) continue;
      var id = nodes.length, st = [p], sx = 0, sy = 0, n = 0, isJ = kind[p] === 3; node[p] = id;
      while (st.length) {
        var q = st.pop(), qx = q % w, qy = (q / w) | 0; sx += qx; sy += qy; n++;
        if (kind[p] !== 3) continue; // endpoints are single pixels
        for (var t = 0; t < 8; t++) { var nx = qx + NB[t][0], ny = qy + NB[t][1]; if (!on(nx, ny)) continue; var np = ny * w + nx; if (kind[np] === 3 && node[np] < 0) { node[np] = id; st.push(np); } }
      }
      nodes.push({ x: sx / n, y: sy / n, j: isJ, deg: 0 });
    }
    var vis = new Uint8Array(w * h), edges = [];
    function walk(sx0, sy0, fx, fy, fromNode) {
      var pts = [[fx, fy]], cx = sx0, cy = sy0; var guard = 0;
      while (guard++ < 1e6) {
        var cp = cy * w + cx;
        pts.push([cx, cy]);
        if (node[cp] >= 0) return { a: fromNode, b: node[cp], pts: pts };
        vis[cp] = 1;
        var nxt = null;
        for (var t2 = 0; t2 < 8; t2++) {
          var ax = cx + NB[t2][0], ay = cy + NB[t2][1]; if (!on(ax, ay)) continue;
          var ap = ay * w + ax;
          if (node[ap] >= 0 && node[ap] !== fromNode || node[ap] >= 0 && pts.length > 3) { nxt = [ax, ay]; break; }
          if (!vis[ap] && node[ap] < 0) { nxt = [ax, ay]; break; }
        }
        if (!nxt) return { a: fromNode, b: -1, pts: pts };
        cx = nxt[0]; cy = nxt[1];
      }
      return { a: fromNode, b: -1, pts: pts };
    }
    for (y = box.y0; y <= box.y1; y++) for (x = box.x0; x <= box.x1; x++) {
      var p0 = y * w + x; if (node[p0] < 0) continue;
      for (var t3 = 0; t3 < 8; t3++) {
        var bx = x + NB[t3][0], by = y + NB[t3][1]; if (!on(bx, by)) continue;
        var bp = by * w + bx; if (vis[bp] || node[bp] >= 0) continue;
        var e = walk(bx, by, x, y, node[p0]); if (e.pts.length >= 2) edges.push(e);
      }
    }
    // adjacent node pixels (two nodes touching) become direct edges
    // closed loops without any node
    for (y = box.y0; y <= box.y1; y++) for (x = box.x0; x <= box.x1; x++) {
      var p1 = y * w + x; if (!sk[p1] || vis[p1] || node[p1] >= 0) continue;
      var lid = nodes.length; nodes.push({ x: x, y: y, j: true, loop: true, deg: 0 }); node[p1] = lid;
      for (var t4 = 0; t4 < 8; t4++) {
        var cx2 = x + NB[t4][0], cy2 = y + NB[t4][1]; if (!on(cx2, cy2)) continue; var cp2 = cy2 * w + cx2;
        if (vis[cp2] || node[cp2] >= 0) continue;
        var e2 = walk(cx2, cy2, x, y, lid); if (e2.b < 0) e2.b = lid; edges.push(e2); break;
      }
    }
    edges.forEach(function (e) { if (e.a >= 0) nodes[e.a].deg++; if (e.b >= 0) nodes[e.b].deg++; });
    return { nodes: nodes, edges: edges };
  }

  /* ---------------- geometry helpers (level units) ---------------- */
  function dp(pts, eps) { // Douglas–Peucker, returns indices
    var keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    var st = [[0, pts.length - 1]];
    while (st.length) {
      var s = st.pop(), a = s[0], b = s[1], ax = pts[a][0], ay = pts[a][1], bx = pts[b][0], by = pts[b][1];
      var dx = bx - ax, dy = by - ay, l = Math.sqrt(dx * dx + dy * dy) || 1e-9, md = -1, mi = -1;
      for (var i = a + 1; i < b; i++) { var d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / l; if (d > md) { md = d; mi = i; } }
      if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    var out = []; for (var j = 0; j < pts.length; j++) if (keep[j]) out.push(j); return out;
  }
  function fitLine(pts) { // total least squares
    var n = pts.length, mx = 0, my = 0, i; for (i = 0; i < n; i++) { mx += pts[i][0]; my += pts[i][1]; } mx /= n; my /= n;
    var sxx = 0, syy = 0, sxy = 0; for (i = 0; i < n; i++) { var dx = pts[i][0] - mx, dy = pts[i][1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    var th = 0.5 * Math.atan2(2 * sxy, sxx - syy); return { mx: mx, my: my, ux: Math.cos(th), uy: Math.sin(th) };
  }
  function fitCircle(pts) { // Kåsa algebraic fit
    var n = pts.length, mx = 0, my = 0, i; for (i = 0; i < n; i++) { mx += pts[i][0]; my += pts[i][1]; } mx /= n; my /= n;
    var suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (i = 0; i < n; i++) { var u = pts[i][0] - mx, v = pts[i][1] - my; suu += u * u; svv += v * v; suv += u * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u; }
    var det = suu * svv - suv * suv; if (Math.abs(det) < 1e-12) return null;
    var r1 = 0.5 * (suuu + suvv), r2 = 0.5 * (svvv + svuu);
    var uc = (r1 * svv - r2 * suv) / det, vc = (r2 * suu - r1 * suv) / det;
    var R = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n), cx = uc + mx, cy = vc + my, e = 0;
    for (i = 0; i < n; i++) { var d = Math.sqrt((pts[i][0] - cx) * (pts[i][0] - cx) + (pts[i][1] - cy) * (pts[i][1] - cy)) - R; e += d * d; }
    return { cx: cx, cy: cy, r: R, rms: Math.sqrt(e / n) };
  }
  function intersect(L1, L2) {
    var den = L1.ux * L2.uy - L1.uy * L2.ux; if (Math.abs(den) < 1e-6) return null;
    var t = ((L2.mx - L1.mx) * L2.uy - (L2.my - L1.my) * L2.ux) / den; return [L1.mx + L1.ux * t, L1.my + L1.uy * t];
  }
  var dist = function (a, b) { return Math.sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])); };

  /* ---------------- per-class vectorisation ---------------- */
  // returns {segs:[{a,b,free:[bool,bool]}], arcs:[...]} in units
  function vectorise(mask, w, h, box, T, hw) {
    var sk = thin(mask, w, h, box), G = graph(sk, w, h, box);
    var thick = 2 * hw; // units
    var edges = G.edges.map(function (e) { return { a: e.a, b: e.b, pts: e.pts.map(T), len: 0 }; });
    edges.forEach(function (e) { var l = 0; for (var i = 1; i < e.pts.length; i++) l += dist(e.pts[i - 1], e.pts[i]); e.len = l; });
    // prune spurs (short branches ending in an endpoint), twice
    for (var round = 0; round < 3; round++) {
      var deg = G.nodes.map(function () { return 0; });
      edges.forEach(function (e) { if (e.a >= 0) deg[e.a]++; if (e.b >= 0) deg[e.b]++; });
      // shortest first, and only while the junction keeps at least two other branches: removing every short end
      // at once would eat a jagged bar from its end inwards, one piece per round
      var order = edges.map(function (e, k) { return k; }).sort(function (x, y) { return edges[x].len - edges[y].len; }), drop = new Uint8Array(edges.length);
      order.forEach(function (k) {
        var e = edges[k], endA = e.a < 0 || deg[e.a] === 1, endB = e.b < 0 || deg[e.b] === 1;
        if (endA && endB) { if (e.len < thick * 0.9) drop[k] = 1; return; } // specks
        if (!(endA || endB) || e.len >= thick * 1.6) return;
        var J = endA ? e.b : e.a; if (J < 0 || deg[J] < 3) return;
        drop[k] = 1; deg[J]--; if (!endA && e.a >= 0) deg[e.a]--; if (!endB && e.b >= 0) deg[e.b]--;
      });
      edges = edges.filter(function (e, k) { return !drop[k]; });
    }
    // merge chains through degree-2 nodes
    var deg2 = G.nodes.map(function () { return 0; });
    edges.forEach(function (e) { if (e.a >= 0) deg2[e.a]++; if (e.b >= 0) deg2[e.b]++; });
    var used = new Uint8Array(edges.length), chains = [];
    function other(e, n) { return e.a === n ? e.b : e.a; }
    function oriented(e, from) { return e.a === from ? e.pts.slice() : e.pts.slice().reverse(); }
    for (var i = 0; i < edges.length; i++) {
      if (used[i]) continue; used[i] = 1;
      var pts = edges[i].pts.slice(), endA = edges[i].a, endB = edges[i].b, closed = false;
      // extend forward from endB
      for (var g = 0; g < 1000; g++) {
        if (endB < 0 || deg2[endB] !== 2) break;
        var j = edges.findIndex(function (e, k) { return !used[k] && (e.a === endB || e.b === endB); }); if (j < 0) break;
        used[j] = 1; var op = oriented(edges[j], endB); pts = pts.concat(op.slice(1)); endB = other(edges[j], endB);
        if (endB === endA) { closed = true; break; }
      }
      for (var g2 = 0; g2 < 1000 && !closed; g2++) {
        if (endA < 0 || deg2[endA] !== 2) break;
        var j2 = edges.findIndex(function (e, k) { return !used[k] && (e.a === endA || e.b === endA); }); if (j2 < 0) break;
        used[j2] = 1; var op2 = oriented(edges[j2], endA).reverse(); pts = op2.slice(0, -1).concat(pts); endA = other(edges[j2], endA);
      }
      chains.push({ pts: pts, freeA: endA < 0 || deg2[endA] === 1, freeB: endB < 0 || deg2[endB] === 1, closed: closed || dist(pts[0], pts[pts.length - 1]) < thick * 0.6 && pts.length > 10 });
    }
    var segs = [], arcs = [];
    chains.forEach(function (c) {
      var P = c.pts; if (P.length < 3) return;
      var total = 0; for (var q = 1; q < P.length; q++) total += dist(P[q - 1], P[q]);
      if (total < thick * 1.2) return;
      // whole chain a circle/arc?
      var cf = P.length > 12 ? fitCircle(P) : null;
      var nLines = dp(P, Math.max(0.6, thick * 0.22)).length - 1;
      var chord = dist(P[0], P[P.length - 1]), bulge = 0; for (var q2 = 0; q2 < P.length; q2++) { var dd2 = chord > 1e-6 ? Math.abs((P[q2][0] - P[0][0]) * (P[P.length - 1][1] - P[0][1]) - (P[q2][1] - P[0][1]) * (P[P.length - 1][0] - P[0][0])) / chord : dist(P[0], P[q2]); if (dd2 > bulge) bulge = dd2; }
      if (cf && (c.closed || nLines >= 4 && bulge > 0.12 * chord) && cf.rms < Math.max(0.3, thick * 0.07) && cf.r > thick * 1.2 && cf.r < 150) {
        var a0 = Math.atan2(P[0][1] - cf.cy, P[0][0] - cf.cx), a1 = Math.atan2(P[P.length - 1][1] - cf.cy, P[P.length - 1][0] - cf.cx);
        var mid = Math.atan2(P[P.length >> 1][1] - cf.cy, P[P.length >> 1][0] - cf.cx);
        var sweepCCW = ((a1 - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI), midOff = ((mid - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        var sweep = midOff < sweepCCW ? sweepCCW : 2 * Math.PI - sweepCCW;
        if (c.closed) arcs.push({ c: [cf.cx, cf.cy], rad: cf.r, a0: 0, a1: 2 * Math.PI - 1e-6 });
        else if (sweep > 0.6) {
          // extend free ends by hw along the arc
          var ext = hw / cf.r;
          var s0 = midOff < sweepCCW ? a0 : a1, s1 = midOff < sweepCCW ? a1 : a0;
          if (midOff < sweepCCW) { if (c.freeA) s0 -= ext; if (c.freeB) s1 += ext; } else { if (c.freeB) s0 -= ext; if (c.freeA) s1 += ext; }
          arcs.push({ c: [cf.cx, cf.cy], rad: cf.r, a0: s0, a1: s1 });
        }
        if (c.closed || sweep > 0.6) return;
      }
      var idx = dp(P, Math.max(0.6, thick * 0.22));
      if (c.closed && idx.length > 2) { /* keep closing vertex */ }
      // refine each piece with a line fit (ignoring a margin near the corners), then re-intersect
      var lines = [];
      for (var s = 0; s + 1 < idx.length; s++) {
        var A = idx[s], Bi = idx[s + 1], seg = P.slice(A, Bi + 1), L = 0; for (var z = 1; z < seg.length; z++) L += dist(seg[z - 1], seg[z]);
        var m = Math.min(Math.floor(seg.length * 0.25), Math.floor(seg.length * thick / Math.max(L, 1e-9)));
        var core = seg.slice(m, seg.length - m); if (core.length < 2) core = seg;
        lines.push({ fit: fitLine(core), a: P[A], b: P[Bi] });
      }
      if (!lines.length) return;
      var verts = [lines[0].a];
      for (var v = 0; v + 1 < lines.length; v++) { var X = intersect(lines[v].fit, lines[v + 1].fit); verts.push(X && dist(X, lines[v].b) < thick * 2 ? X : lines[v].b); }
      verts.push(lines[lines.length - 1].b);
      if (c.closed) { var Xc = intersect(lines[lines.length - 1].fit, lines[0].fit); if (Xc && dist(Xc, verts[0]) < thick * 2) { verts[0] = Xc; verts[verts.length - 1] = Xc; } }
      // project free ends onto their fitted lines and extend by hw (skeletons stop hw short of a square end)
      function proj(pt, f) { var t = (pt[0] - f.mx) * f.ux + (pt[1] - f.my) * f.uy; return [f.mx + f.ux * t, f.my + f.uy * t]; }
      if (!c.closed) {
        var f0 = lines[0].fit, fN = lines[lines.length - 1].fit;
        var p0 = proj(verts[0], f0), p1 = proj(verts[1], f0); var d0 = dist(p0, p1) || 1;
        verts[0] = c.freeA ? [p0[0] + (p0[0] - p1[0]) / d0 * hw, p0[1] + (p0[1] - p1[1]) / d0 * hw] : p0;
        var n0 = verts.length - 1, q0 = proj(verts[n0], fN), q1 = proj(verts[n0 - 1], fN); var d1 = dist(q0, q1) || 1;
        verts[n0] = c.freeB ? [q0[0] + (q0[0] - q1[0]) / d1 * hw, q0[1] + (q0[1] - q1[1]) / d1 * hw] : q0;
        // thinning can eat a free end of a diagonal bar (2-px staircases erode), so walk the centreline outwards in the
        // picture until it leaves the shape; only ever lengthens
        if (T.sx) {
          var reach = function (P0, P1) {
            var dx = P0[0] - P1[0], dy = P0[1] - P1[1], dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
            var bx = P1[0] * T.sx - 0.5, by = P1[1] * T.sy - 0.5, pdx = dx * T.sx, pdy = dy * T.sy, pl = Math.hypot(pdx, pdy); pdx /= pl; pdy /= pl;
            var startT = Math.hypot((P0[0] - P1[0]) * T.sx, (P0[1] - P1[1]) * T.sy), tt = 0, last = 0;
            for (; tt < startT + 400; tt += 0.5) { var X = Math.round(bx + pdx * tt), Y = Math.round(by + pdy * tt); if (X < 0 || Y < 0 || X >= w || Y >= h) break; if (mask[Y * w + X]) last = tt; else if (tt > last + 2) break; }
            if (last + 0.5 <= startT) return P0;
            var ex = bx + pdx * (last + 0.5), ey = by + pdy * (last + 0.5); return [(ex + 0.5) / T.sx, (ey + 0.5) / T.sy];
          };
          if (c.freeA) verts[0] = reach(verts[0], verts[1]);
          if (c.freeB) verts[n0] = reach(verts[n0], verts[n0 - 1]);
        }
      }
      for (var k2 = 0; k2 + 1 < verts.length; k2++) segs.push({ a: verts[k2], b: verts[k2 + 1], free: [k2 === 0 && !c.closed && c.freeA, k2 + 2 === verts.length && !c.closed && c.freeB] });
    });
    return { segs: segs, arcs: arcs, skeleton: sk };
  }

  /* ---------------- OCR for the big background counter ---------------- */
  var GW = 12, GH = 18;
  function glyphFeature(mask, care, w, x0, y0, x1, y1) {
    var f = new Float32Array(GW * GH), m = new Float32Array(GW * GH);
    for (var gy = 0; gy < GH; gy++) for (var gx = 0; gx < GW; gx++) {
      var sx0 = x0 + (x1 - x0 + 1) * gx / GW, sx1 = x0 + (x1 - x0 + 1) * (gx + 1) / GW, sy0 = y0 + (y1 - y0 + 1) * gy / GH, sy1 = y0 + (y1 - y0 + 1) * (gy + 1) / GH;
      var on = 0, cnt = 0, unk = 0;
      for (var y = Math.floor(sy0); y < Math.ceil(sy1); y++) for (var x = Math.floor(sx0); x < Math.ceil(sx1); x++) { cnt++; if (!care[y * w + x]) unk++; else if (mask[y * w + x]) on++; }
      f[gy * GW + gx] = cnt - unk ? on / (cnt - unk) : 0; m[gy * GW + gx] = cnt ? (cnt - unk) / cnt : 0;
    }
    return { f: f, m: m };
  }
  function matchGlyph(F, aspect, templates) {
    var scored = [];
    templates.forEach(function (T) {
      var d = 0, n = 0;
      for (var i = 0; i < F.f.length; i++) if (F.m[i] > 0.5 && (!T.care || T.care[i])) { var e = F.f[i] - T.f[i]; d += e * e; n++; }
      if (n < F.f.length * 0.35) return;
      var a = Math.log(aspect / T.aspect);
      scored.push({ d: T.d, dist: d / n + 0.35 * a * a });
    });
    if (!scored.length) return null;
    scored.sort(function (a, b) { return a.dist - b.dist; });
    var votes = {}, k = Math.min(3, scored.length);
    for (var j = 0; j < k; j++) votes[scored[j].d] = (votes[scored[j].d] || 0) + 1 / (1e-3 + scored[j].dist);
    var bestD = null, bv = -1; for (var key in votes) if (votes[key] > bv) { bv = votes[key]; bestD = key; }
    return { d: bestD, score: 1 - scored[0].dist };
  }
  /* ---------------- main ---------------- */
  function detect(px, w, h, opts) {
    opts = opts || {};
    var t0 = Date.now(), rep = { notes: [] };
    var C = classify(px, w, h), cls = C.cls, n = w * h, i;
    var mk = function (c) { var m = new Uint8Array(n); for (var j = 0; j < n; j++) m[j] = cls[j] === c ? 1 : 0; return m; };
    var white = mk(C_WHITE);
    // playfield = white component with the largest bounding box
    var WC = components(white, w, h, true), box = null, ba = 0;
    WC.comps.forEach(function (c) { var a = (c.x1 - c.x0) * (c.y1 - c.y0); if (a > ba && c.area > 200) { ba = a; box = c; } });
    if (!box) return { error: 'No walls found — is this a Walls screenshot?' };
    var pad = 4, PB = { x0: Math.max(0, box.x0 - pad), y0: Math.max(0, box.y0 - pad), x1: Math.min(w - 1, box.x1 + pad), y1: Math.min(h - 1, box.y1 + pad) };
    // keep only white inside the playfield (HUD icons are outside)
    for (i = 0; i < n; i++) { var x = i % w, y = (i / w) | 0; if (x < PB.x0 || x > PB.x1 || y < PB.y0 || y > PB.y1) { if (cls[i] !== C_BG) cls[i] = C_BG; white[i] = 0; } }
    // anisotropic scale from wall thickness: vertical walls give x-scale, horizontal walls give y-scale
    var capR = Math.max(6, Math.min(PB.x1 - PB.x0, PB.y1 - PB.y0) * 0.09);
    // outer box walls are always full-thickness walls: measure the first white run in from each side
    function cv(p) { if (p < 0 || p >= n) return 0; var v = (C.L[p] - C.bg) / (250 - C.bg); return v < 0 ? 0 : v > 1 ? 1 : v; } // brightness coverage of one pixel
    function edgeRuns(horizontal) {
      var runs = [];
      if (horizontal) for (var y = PB.y0; y <= PB.y1; y++) {
        [[PB.x0, 1], [PB.x1, -1]].forEach(function (e) { var x = e[0], k = 0; while (k < 6 && !white[y * w + x]) { x += e[1]; k++; } if (k >= 6) return; var r = 0, cov = cv(y * w + x - e[1]); while (x >= PB.x0 && x <= PB.x1 && white[y * w + x]) { r++; cov += cv(y * w + x); x += e[1]; } if (x >= 0 && x < w) cov += cv(y * w + x); if (r < capR) runs.push(cov); });
      } else for (var x2 = PB.x0; x2 <= PB.x1; x2++) {
        [[PB.y0, 1], [PB.y1, -1]].forEach(function (e) { var y2 = e[0], k = 0; while (k < 6 && !white[y2 * w + x2]) { y2 += e[1]; k++; } if (k >= 6) return; var r = 0, cov = cv((y2 - e[1]) * w + x2); while (y2 >= PB.y0 && y2 <= PB.y1 && white[y2 * w + x2]) { r++; cov += cv(y2 * w + x2); y2 += e[1]; } if (y2 >= 0 && y2 < h) cov += cv(y2 * w + x2); if (r < capR) runs.push(cov); });
      }
      if (runs.length < 10) return null;
      runs.sort(function (a, b) { return a - b; }); var lo = runs.length >> 2, hi = runs.length - lo, m = 0; for (var q = lo; q < hi; q++) m += runs[q]; return m / (hi - lo); // inter-quartile mean
    }
    var tx = edgeRuns(true) || runMode(white, w, h, true, PB, capR), ty = edgeRuns(false) || runMode(white, w, h, false, PB, capR);
    if (tx / ty > 1.9 || ty / tx > 1.9) { var tm = Math.min(tx, ty); tx = ty = tm; rep.notes.push('Wall thickness disagreed between axes; assumed square pixels.'); }
    // round objects (ball, aim dots, checkpoints) reveal the true pixel aspect better than wall strokes
    var aspects = [];
    [C_WHITE, C_GRAY].forEach(function (cc) {
      var M = mk(cc), CCs = components(M, w, h, true);
      CCs.comps.forEach(function (c) {
        if (c.x0 < PB.x0 || c.x1 > PB.x1 || c.y0 < PB.y0 || c.y1 > PB.y1 || c.area < 60) return;
        var bw = c.x1 - c.x0 + 1, bh = c.y1 - c.y0 + 1, fill = c.area / (bw * bh);
        if (fill > 0.72 && fill < 0.86 && bw / bh < 2.2 && bh / bw < 2.2 && Math.max(bw, bh) < Math.min(PB.x1 - PB.x0, PB.y1 - PB.y0) * 0.3) aspects.push(bw / bh);
      });
    });
    var stretch;
    if (aspects.length) { aspects.sort(function (a, b) { return a - b; }); stretch = aspects[aspects.length >> 1]; rep.notes.push('Pixel aspect measured from ' + aspects.length + ' round object' + (aspects.length > 1 ? 's' : '') + '.'); }
    else stretch = Math.abs(tx / ty - 1) > 0.15 ? tx / ty : 1;
    if (Math.abs(stretch - 1) < 0.05) stretch = 1;
    var sx = (stretch >= 1 ? tx : ty * stretch) / (2 * U.wallHW), sy = sx / stretch;
    rep.scale = { pxPerUnitX: +sx.toFixed(3), pxPerUnitY: +sy.toFixed(3), stretch: +(sx / sy).toFixed(3), wallPx: [+tx.toFixed(2), +ty.toFixed(2)] };
    if (stretch !== 1) rep.notes.push('Image is stretched ' + (sx > sy ? 'horizontally' : 'vertically') + ' by ' + Math.round(Math.abs(sx / sy - 1) * 100) + '%; corrected.');
    var T = function (p) { return [(p[0] + 0.5) / sx, (p[1] + 0.5) / sy]; }; T.sx = sx; T.sy = sy;
    var tpx = Math.min(tx, ty);
    // ---- portal pads: a coloured strip lying on a white block (the game's portals). Find them before halos are
    // stripped, cut the block out of the wall mask (it would bend the wall's skeleton) and keep both as exact parts.
    var pads = [], padMask = new Uint8Array(w * h);
    (function () {
      var CCp = components(mk(C_COL), w, h, true);
      CCp.comps.forEach(function (c) {
        if (c.area < 40) return;
        // principal axis from second moments
        var sxx = 0, syy = 0, sxy = 0, m = 0;
        for (var y = c.y0; y <= c.y1; y++) for (var x = c.x0; x <= c.x1; x++) if (CCp.lab[y * w + x] === c.id) { var ddx = x - c.cx, ddy = y - c.cy; sxx += ddx * ddx; syy += ddy * ddy; sxy += ddx * ddy; m++; }
        var ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
        var s0 = 1e9, s1 = -1e9, q0 = 1e9, q1 = -1e9;
        for (var y2 = c.y0; y2 <= c.y1; y2++) for (var x2 = c.x0; x2 <= c.x1; x2++) if (CCp.lab[y2 * w + x2] === c.id) { var a = (x2 - c.cx) * ux + (y2 - c.cy) * uy, b = (x2 - c.cx) * nx + (y2 - c.cy) * ny; if (a < s0) s0 = a; if (a > s1) s1 = a; if (b < q0) q0 = b; if (b > q1) q1 = b; }
        var len = s1 - s0 + 1, th = q1 - q0 + 1; if (len / th < 3) return;
        var wpx = function (x, y) { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h && white[y * w + x]; };
        var side = [0, 0], tot = 0;
        for (var k = 0; k < 24; k++) { var a2 = s0 + len * (0.1 + 0.8 * k / 23); tot++;
          if (wpx(c.cx + ux * a2 + nx * (q0 - 3), c.cy + uy * a2 + ny * (q0 - 3))) side[0]++;
          if (wpx(c.cx + ux * a2 + nx * (q1 + 3), c.cy + uy * a2 + ny * (q1 + 3))) side[1]++; }
        var back = side[0] / tot > 0.6 && side[1] / tot < 0.2 ? 0 : side[1] / tot > 0.6 && side[0] / tot < 0.2 ? 1 : -1;
        if (back < 0) return; // a free-standing coloured bar: a door, handled below
        var bn = back === 0 ? -1 : 1, bq = back === 0 ? q0 - 0.5 : q1 + 0.5; // back plane offset along n; block lies further along bn
        var wallT = Math.abs(nx) > Math.abs(ny) ? tx : ty;
        // thickness profile of the white behind the strip, a bit past both ends
        var prof = [], aMin = s0 - len * 0.3, aMax = s1 + len * 0.3;
        for (var a3 = Math.floor(aMin); a3 <= aMax; a3++) {
          var run = 0; while (run < wallT * 4 && wpx(c.cx + ux * a3 + nx * (bq + bn * (run + 0.5)), c.cy + uy * a3 + ny * (bq + bn * (run + 0.5)))) run++;
          prof.push([a3, run]);
        }
        var exc = prof.map(function (p) { return p[1] - wallT; });
        var mid = prof.findIndex(function (p) { return p[0] >= (s0 + s1) / 2; }), lo = mid, hi = mid;
        if (mid < 0 || exc[mid] < 3) return;
        while (lo > 0 && exc[lo - 1] > 2.5) lo--; while (hi + 1 < exc.length && exc[hi + 1] > 2.5) hi++;
        var ex2 = exc.slice(lo, hi + 1).sort(function (a, b) { return a - b; }), depth = ex2[ex2.length >> 1];
        var b0 = prof[lo][0] - 0.5, b1 = prof[hi][0] + 0.5;
        // erase the block from the white mask and the strip from the colour classes
        for (var a4 = Math.floor(b0); a4 <= Math.ceil(b1); a4++) for (var d4 = 0; d4 <= depth + 1.5; d4 += 0.5) {
          var X4 = Math.round(c.cx + ux * a4 + nx * (bq + bn * d4)), Y4 = Math.round(c.cy + uy * a4 + ny * (bq + bn * d4)); if (X4 >= 0 && Y4 >= 0 && X4 < w && Y4 < h) { white[Y4 * w + X4] = 0; cls[Y4 * w + X4] = 8; padMask[Y4 * w + X4] = 1; }
        }
        for (var y5 = c.y0 - 2; y5 <= c.y1 + 2; y5++) for (var x5 = c.x0 - 2; x5 <= c.x1 + 2; x5++) { if (x5 < 0 || y5 < 0 || x5 >= w || y5 >= h) continue; var p5 = y5 * w + x5; if (CCp.lab[p5] === c.id || (cls[p5] !== C_WHITE && cls[p5] !== C_BG && cls[p5] !== C_RED)) { cls[p5] = 8; padMask[p5] = 1; } }
        var hs = []; for (var y6 = c.y0; y6 <= c.y1; y6++) for (var x6 = c.x0; x6 <= c.x1; x6++) if (CCp.lab[y6 * w + x6] === c.id) hs.push(C.hue[y6 * w + x6]);
        hs.sort(function (a, b) { return a - b; });
        var P = function (a, q) { return T([c.cx + ux * a, c.cy + uy * a].map(function (v, i) { return v + (i ? ny : nx) * q; })); };
        var qm = (q0 + q1) / 2, blockMid = bq + bn * depth / 2;
        pads.push({ col: hueName(hs[hs.length >> 1]),
          strip: { a: P(s0 - 0.5, qm), b: P(s1 + 0.5, qm), hw: th / 2 / (Math.abs(nx) > Math.abs(ny) ? sx : sy), n: [-bn * nx, -bn * ny] },
          block: { a: P(b0, blockMid), b: P(b1, blockMid), hw: depth / 2 / (Math.abs(nx) > Math.abs(ny) ? sx : sy) } });
      });
      if (pads.length) rep.notes.push('Found ' + pads.length + ' portal pad' + (pads.length > 1 ? 's' : '') + ' (coloured strip on a white block).');
    })();
    // halos: anti-aliased / JPEG fringes around white, red and yellow strokes are not objects
    var strong = new Uint8Array(n); for (i = 0; i < n; i++) strong[i] = cls[i] === C_WHITE || cls[i] === C_RED || cls[i] === C_YEL || cls[i] === C_PINK ? 1 : 0;
    var halo = near(strong, w, h, Math.max(1.5, tpx * 0.22));
    for (i = 0; i < n; i++) if (halo[i] && (cls[i] === C_GRAY || cls[i] === C_FAINT || cls[i] === C_COL)) cls[i] = 8; // 8 = ignore
    // soft glows around strokes (common in screenshots/photos) look like faint text: ignore faint pixels within ~1 wall width

    // red/yellow fringe pixels that are only a thin rim around white are anti-aliasing too
    // ---- aim dots and ball, before anything is vectorised ----
    var gray0 = mk(C_GRAY), GC0 = components(gray0, w, h, true), dots = [];
    GC0.comps.forEach(function (c) {
      var wu = (c.x1 - c.x0 + 1) / sx, hu = (c.y1 - c.y0 + 1) / sy, au = c.area / (sx * sy), fill = au / (wu * hu), rEq = Math.sqrt(au / Math.PI);
      if (fill > 0.6 && Math.abs(Math.log(wu / hu)) < 0.35 && rEq > 1.3 && rEq < 3.4) dots.push({ p: T([c.cx - 0.5, c.cy - 0.5]), r: rEq, c: c });
    });
    var anchor = null, ballPos = null, trip = dots.length >= 2 ? bestCollinear(dots) : null;
    if (trip) {
      // the dots run anchor -> ball; pick the direction whose far end actually has a ball sprite there
      function massAt(p) { var r = U.ball, m = 0, tot = 0;
        for (var yy = Math.floor((p[1] - r) * sy); yy <= Math.ceil((p[1] + r) * sy); yy++) for (var xx = Math.floor((p[0] - r) * sx); xx <= Math.ceil((p[0] + r) * sx); xx++) {
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; var du = (xx + .5) / sx - p[0], dv = (yy + .5) / sy - p[1]; if (du * du + dv * dv > r * r) continue; tot++; if (cls[yy * w + xx] !== C_BG && cls[yy * w + xx] !== C_FAINT) m++; }
        return tot ? m / tot : 0; }
      var pa = trip[0].p, pb = trip[1].p, st = [pb[0] - pa[0], pb[1] - pa[1]];
      // option 1: pa is the 1/4 dot (anchor before it); option 2: reversed
      var A1 = [pa[0] - st[0], pa[1] - st[1]], B1 = [A1[0] + st[0] * 4, A1[1] + st[1] * 4];
      var A2 = [pb[0] + st[0], pb[1] + st[1]], B2 = [A2[0] - st[0] * 4, A2[1] - st[1] * 4];
      var m1 = massAt(B1), m2 = massAt(B2);
      if (m1 >= m2) { anchor = A1; ballPos = B1; } else { anchor = A2; ballPos = B2; }
      var step2 = st;
      rep.pull = +(Math.sqrt(step2[0] * step2[0] + step2[1] * step2[1]) * 4).toFixed(2);
      rep.notes.push('Ball is being aimed: anchor reconstructed from the aim dots (pull ' + rep.pull + ' units).');
    }
    if (!ballPos) { // a white ball: round white blob ~10 units across
      WC.comps.forEach(function (c) {
        if (c === box || c.x0 < PB.x0 || c.x1 > PB.x1 || c.y0 < PB.y0 || c.y1 > PB.y1) return;
        var wu = (c.x1 - c.x0 + 1) / sx, hu = (c.y1 - c.y0 + 1) / sy, au = c.area / (sx * sy), rr = Math.sqrt(au / Math.PI);
        if (Math.abs(rr - U.ball) < 1.8 && Math.abs(Math.log(wu / hu)) < 0.3 && au / (wu * hu) > 0.6) { ballPos = T([c.cx - 0.5, c.cy - 0.5]); anchor = anchor || ballPos; }
      });
    }
    // erase the ball sprite (any skin), its trail and the aim dots
    var eraseR = U.ball * 1.9;
    if (ballPos) for (var yb = Math.max(0, Math.floor((ballPos[1] - eraseR) * sy)); yb <= Math.min(h - 1, Math.ceil((ballPos[1] + eraseR) * sy)); yb++) for (var xb = Math.max(0, Math.floor((ballPos[0] - eraseR) * sx)); xb <= Math.min(w - 1, Math.ceil((ballPos[0] + eraseR) * sx)); xb++) {
      var du = (xb + 0.5) / sx - ballPos[0], dv = (yb + 0.5) / sy - ballPos[1]; if (du * du + dv * dv < eraseR * eraseR) { cls[yb * w + xb] = 8; white[yb * w + xb] = 0; }
    }
    if (trip) dots.forEach(function (d) { var c = d.c; for (var y4 = c.y0; y4 <= c.y1; y4++) for (var x4 = c.x0; x4 <= c.x1; x4++) if (GC0.lab[y4 * w + x4] === c.id) cls[y4 * w + x4] = 8; });
    // trail: grey blobs touching the ball
    if (ballPos) { var GC1 = components(mk(C_GRAY), w, h, true); GC1.comps.forEach(function (c) {
      var cx0 = Math.max(c.x0 / sx, Math.min(ballPos[0], c.x1 / sx)), cy0 = Math.max(c.y0 / sy, Math.min(ballPos[1], c.y1 / sy));
      if (Math.hypot(cx0 - ballPos[0], cy0 - ballPos[1]) < eraseR + 1) for (var y5 = c.y0; y5 <= c.y1; y5++) for (var x5 = c.x0; x5 <= c.x1; x5++) if (GC1.lab[y5 * w + x5] === c.id) cls[y5 * w + x5] = 8;
    }); }
    // ---- solid white areas: outline them instead of thinning ----
    var dW = distT(white, w, h), core = new Uint8Array(n), anyCore = false;
    for (i = 0; i < n; i++) if (dW[i] > tpx * 1.15) { core[i] = 1; anyCore = true; }
    var out = { segs: [], arcs: [], circles: [] };
    if (anyCore) {
      var solid = near(core, w, h, tpx * 1.2); for (i = 0; i < n; i++) solid[i] = solid[i] && white[i] ? 1 : 0;
      var SC = components(solid, w, h, true);
      SC.comps.forEach(function (c) {
        if (c.area < tpx * tpx * 6) return;
        var start = -1; for (var y6 = c.y0; y6 <= c.y1 && start < 0; y6++) for (var x6 = c.x0; x6 <= c.x1; x6++) if (SC.lab[y6 * w + x6] === c.id) { start = y6 * w + x6; break; }
        var rawPoly = traceOutline(solid, w, h, start); 
        var poly = rawPoly.map(T), far = 0, fd = -1;
        for (var q = 0; q < poly.length; q++) { var dd = dist(poly[0], poly[q]); if (dd > fd) { fd = dd; far = q; } }
        var i1 = dp(poly.slice(0, far + 1), U.wallHW * 0.6), i2 = dp(poly.slice(far), U.wallHW * 0.6).map(function (k) { return k + far; });
        var idx = i1.concat(i2.slice(1));
        var vs = idx.map(function (k) { return poly[k]; });
        // inset each edge by hw so the wall's outer face sits on the region's edge
        var area2 = 0; for (var k = 0; k + 1 < vs.length; k++) area2 += vs[k][0] * vs[k + 1][1] - vs[k + 1][0] * vs[k][1];
        var sgn = area2 > 0 ? 1 : -1;
        for (var k2 = 0; k2 + 1 < vs.length; k2++) {
          var A2 = vs[k2], B2 = vs[k2 + 1], ex = B2[0] - A2[0], ey = B2[1] - A2[1], l = Math.hypot(ex, ey); if (l < U.wallHW) continue;
          var nx = -ey / l * sgn, ny = ex / l * sgn; // inward normal
          out.segs.push({ a: [A2[0] + nx * U.wallHW, A2[1] + ny * U.wallHW], b: [B2[0] + nx * U.wallHW, B2[1] + ny * U.wallHW], k: 'wall', solid: true });
        }
        for (var y7 = c.y0; y7 <= c.y1; y7++) for (var x7 = c.x0; x7 <= c.x1; x7++) if (SC.lab[y7 * w + x7] === c.id) white[y7 * w + x7] = 0;
      });
      rep.notes.push('Solid white areas were outlined with walls.');
    }
    // vectorise each wall class
    var specs = [[C_WHITE, 'wall', U.wallHW], [C_RED, 'red', U.redHW], [C_YEL, 'yellow', U.yelHW], [C_PINK, 'pink', U.wallHW]];
    var skels = {};
    specs.forEach(function (sp) {
      var m = sp[0] === C_WHITE ? white : mk(sp[0]);
      var cc = components(m, w, h, true); var keep = new Uint8Array(cc.comps.length + 1);
      cc.comps.forEach(function (c) { var minA = Math.max(6, 0.6 * sx * sy * sp[2] * sp[2] * 4); keep[c.id] = c.area >= minA ? 1 : 0; });
      for (var j = 0; j < n; j++) if (m[j] && !keep[cc.lab[j]]) m[j] = 0;
      var V = vectorise(m, w, h, PB, T, sp[2]); skels[sp[1]] = V.skeleton;
      V.segs.forEach(function (s) { out.segs.push({ a: s.a, b: s.b, k: sp[1], free: s.free }); });
      V.arcs.forEach(function (a) { out.arcs.push({ c: a.c, rad: a.rad, a0: a.a0, a1: a.a1, k: sp[1] === 'red' ? 'red' : 'wall' }); });
    });
    // grey objects: checkpoints (filled discs), aim dots (small discs), ghost walls (bars) and thin grey lines
    var gray = mk(C_GRAY), GC = components(gray, w, h, true), grays = [];
    GC.comps.forEach(function (c) {
      var wu = (c.x1 - c.x0 + 1) / sx, hu = (c.y1 - c.y0 + 1) / sy, au = c.area / (sx * sy), fill = au / (wu * hu);
      if (au < 2.5) return;
      var rEq = Math.sqrt(au / Math.PI), round = fill > 0.62 && Math.abs(Math.log(wu / hu)) < 0.35;
      var cu = T([c.cx - 0.5, c.cy - 0.5]);
      if (round && rEq > 1.3 && rEq < 3.4) return;
      else if (round && rEq >= 3.4) out.circles.push({ p: cu, rad: rEq, k: 'checkpoint' });
      else grays.push(c);
    });
    // elongated grey: ghost walls
    if (grays.length) {
      var gm = new Uint8Array(n), any = false;
      grays.forEach(function (c) { for (var y2 = c.y0; y2 <= c.y1; y2++) for (var x2 = c.x0; x2 <= c.x1; x2++) { var p = y2 * w + x2; if (GC.lab[p] === c.id) { gm[p] = 1; any = true; } } });
      if (any) {
        var gt = Math.min(runMode(gm, w, h, true, PB) / sx, runMode(gm, w, h, false, PB) / sy);
        var V2 = vectorise(gm, w, h, PB, T, Math.max(0.4, gt / 2));
        V2.segs.forEach(function (s) { out.segs.push({ a: s.a, b: s.b, k: 'ghost', free: s.free, thin: gt < 2.5 }); });
        if (gt < 2.5) rep.notes.push('Found a thin grey line (' + gt.toFixed(1) + ' units thick, game ghost walls are ~4.3): mapped as a ghost wall, but it may be a different object.');
      }
    }
    // coloured objects: doors (bars) and keys (small blobs), grouped by hue
    var colm = mk(C_COL), CC = components(colm, w, h, true);
    CC.comps.forEach(function (c) {
      var wu = (c.x1 - c.x0 + 1) / sx, hu = (c.y1 - c.y0 + 1) / sy, au = c.area / (sx * sy); if (au < 3) return;
      var hs = [], step = Math.max(1, (c.area / 200) | 0), cntc = 0;
      for (var y3 = c.y0; y3 <= c.y1; y3++) for (var x3 = c.x0; x3 <= c.x1; x3++) { var p3 = y3 * w + x3; if (CC.lab[p3] === c.id && (cntc++ % step === 0)) hs.push(C.hue[p3]); }
      hs.sort(function (a, b) { return a - b; }); var hu2 = hs[hs.length >> 1];
      var col = hueName(hu2), elong = Math.max(wu, hu) / Math.max(1e-9, Math.min(wu, hu));
      if (elong > 2.5) { var cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2, horiz = wu > hu; out.segs.push({ a: T(horiz ? [c.x0, cy] : [cx, c.y0]), b: T(horiz ? [c.x1, cy] : [cx, c.y1]), k: 'door', c: col }); }
      else if (Math.max(wu, hu) < 16) out.circles.push({ p: T([c.cx, c.cy]), rad: 5, k: 'key', c: col });
    });
    // counter OCR
    var count = null;
    var glyphs = [];
    count = readCounter(C, w, h, PB, sx, sy, opts.templates || [], rep, glyphs);
    // the counter's big translucent digits are grey too: a "1" was being read as two ghost walls
    if (glyphs.length) {
      var inGlyph = function (p) { var x = p[0] * sx - 0.5, y = p[1] * sy - 0.5; return glyphs.some(function (g) { var b = g.box, mx = (b[2] - b[0]) * 0.12 + 2, my = (b[3] - b[1]) * 0.06 + 2; return x >= b[0] - mx && x <= b[2] + mx && y >= b[1] - my && y <= b[3] + my; }); };
      var before = out.segs.length;
      var thick = function (S) { // median grey run across the stroke, in units
        var A = [S.a[0] * sx - 0.5, S.a[1] * sy - 0.5], B = [S.b[0] * sx - 0.5, S.b[1] * sy - 0.5], lx = B[0] - A[0], ly = B[1] - A[1], l = Math.hypot(lx, ly) || 1, nx = -ly / l, ny = lx / l, runs = [];
        var g = function (x, y) { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h && (cls[y * w + x] === C_GRAY || cls[y * w + x] === 8); };
        for (var k = 1; k < 8; k++) { var cx = A[0] + lx * k / 8, cy = A[1] + ly * k / 8, r1 = 0, r2 = 0; if (!g(cx, cy)) continue; while (r1 < 300 && g(cx + nx * (r1 + 1), cy + ny * (r1 + 1))) r1++; while (r2 < 300 && g(cx - nx * (r2 + 1), cy - ny * (r2 + 1))) r2++; runs.push(r1 + r2 + 1); }
        runs.sort(function (a, b) { return a - b; }); return runs.length ? runs[runs.length >> 1] / (Math.abs(nx) * sx + Math.abs(ny) * sy) : 0;
      };
      out.segs = out.segs.filter(function (S) { return S.k !== 'ghost' || !(inGlyph(S.a) && inGlyph(S.b) && thick(S) > U.ghostHW * 2 * 1.6); });
      if (out.segs.length < before) rep.notes.push('Ignored ' + (before - out.segs.length) + ' grey stroke(s) inside the counter digits.');
    }
    // ---- normalise into level space: origin at the box's top-left wall centreline ----
    var minx = 1e9, miny = 1e9;
    out.segs.forEach(function (s) { if (s.k === 'wall' || s.k === 'red') { minx = Math.min(minx, s.a[0], s.b[0]); miny = Math.min(miny, s.a[1], s.b[1]); } });
    var sh = function (p) { return [round2(p[0] - minx), round2(p[1] - miny)]; };
    snap(out.segs, U.wallHW * 2 + 1.5);
    out.segs = out.segs.filter(function (s) { return dist(s.a, s.b) > 0.3; });
    // corner chips: a short segment joining two longer ones at an angle is an anti-aliasing artefact
    for (var pass = 0; pass < 3; pass++) {
      var removed = false;
      for (var si = 0; si < out.segs.length && !removed; si++) {
        var S0 = out.segs[si], L0 = dist(S0.a, S0.b); if (L0 > U.wallHW * 3.2 || S0.solid) continue;
        var na = out.segs.filter(function (o, k) { return k !== si && (dist(o.a, S0.a) < 0.05 || dist(o.b, S0.a) < 0.05); });
        var nb = out.segs.filter(function (o, k) { return k !== si && (dist(o.a, S0.b) < 0.05 || dist(o.b, S0.b) < 0.05); });
        if (na.length !== 1 || nb.length !== 1) continue;
        var A1 = na[0], B1 = nb[0];
        var la1 = { mx: A1.a[0], my: A1.a[1], ux: A1.b[0] - A1.a[0], uy: A1.b[1] - A1.a[1] }, lb1 = { mx: B1.a[0], my: B1.a[1], ux: B1.b[0] - B1.a[0], uy: B1.b[1] - B1.a[1] };
        var X1 = intersect(la1, lb1); if (!X1 || dist(X1, S0.a) > U.wallHW * 4) continue;
        [A1, B1].forEach(function (o) { if (dist(o.a, S0.a) < 0.05 || dist(o.a, S0.b) < 0.05) o.a = X1; else o.b = X1; });
        out.segs.splice(si, 1); removed = true;
      }
      if (!removed) break;
    }
    axisLock(out.segs);
    // a bar that ends against a wall at a slant leaves a bent stub in its skeleton: fold it into the bar
    for (var gp = 0; gp < 4; gp++) {
      var folded = false;
      out.segs.forEach(function (S, si) {
        if (folded || S.k === 'wall' || S.k === 'red' || S.solid) return; var Ls = dist(S.a, S.b); if (Ls > 9) return;
        out.segs.forEach(function (M, mi) {
          if (folded || mi === si || M.k !== S.k) return; var Lm = dist(M.a, M.b); if (Lm < Ls * 2.5) return;
          var shared = dist(M.a, S.a) < 0.05 || dist(M.a, S.b) < 0.05 ? 'a' : dist(M.b, S.a) < 0.05 || dist(M.b, S.b) < 0.05 ? 'b' : null; if (!shared) return;
          var J = M[shared], far = dist(S.a, J) < 0.05 ? S.b : S.a, O = shared === 'a' ? M.b : M.a;
          var ux = (J[0] - O[0]) / Lm, uy = (J[1] - O[1]) / Lm, t = (far[0] - J[0]) * ux + (far[1] - J[1]) * uy; if (t <= 0) return;
          M[shared] = [J[0] + ux * t, J[1] + uy * t]; out.segs.splice(si, 1); folded = true;
        });
      });
      if (!folded) break;
    }
    // drop stubs left at corners by anti-aliasing
    out.segs = out.segs.filter(function (s) { return dist(s.a, s.b) > (s.k === 'wall' ? U.wallHW * 1.2 : 2.5); });
    // ---- sub-pixel refinement (fixes walls that poke out, sit off-centre or carry the wrong thickness) ----
    // Every part is re-measured from the picture itself, not from the binary masks used to find it:
    //  1. colour-aware coverage per kind (0 = background, 1 = full colour), read with bilinear interpolation;
    //  2. ~25 cross-sections per part: the two 50% edges give a centre and a width to a fraction of a pixel;
    //  3. a robust straight-line fit through the centres (fixes offset and angle), median width -> thickness;
    //  4. joints rebuilt where the fitted lines meet;
    //  5. each end walked outwards until the part's colour stops: a free end moves there, a joint stores how far
    //     the part really runs past the joint (e0/e1), so the engine never guesses a corner.
    if (opts.refine !== false) (function () {
      var DEF = { wall: U.wallHW, red: U.redHW, yellow: U.yelHW, pink: U.wallHW, ghost: U.ghostHW };
      var bgv = C.bg, n0 = w * h;
      // reference strength of each colour, from its own pixels inside the playfield
      function score(k, o) {
        var r = px[o], g = px[o + 1], b = px[o + 2];
        if (k === 'wall') return Math.min(r, g, b) - bgv;
        if (k === 'red') return r - Math.max(g, b);
        if (k === 'yellow') return Math.min(r, g) - b;
        if (k === 'pink') return Math.min(r, b) - g;
        var L = (r + g + b) / 3, sat = Math.max(r, g, b) - Math.min(r, g, b); return sat > 45 ? 0 : L - bgv; // ghost
      }
      var clsOf = { wall: C_WHITE, red: C_RED, yellow: C_YEL, pink: C_PINK, ghost: C_GRAY }, ref = {};
      Object.keys(clsOf).forEach(function (k) {
        var v = []; for (var y = PB.y0; y <= PB.y1; y += 2) for (var x = PB.x0; x <= PB.x1; x += 2) { var i = y * w + x; if (C.cls0 ? C.cls0[i] === clsOf[k] : cls[i] === clsOf[k]) v.push(score(k, i * 4)); }
        v.sort(function (a, b) { return a - b; }); ref[k] = v.length > 20 ? v[(v.length * 0.6) | 0] : null;
      });
      function cov1(k, x, y) {
        if (x < 0 || y < 0 || x >= w || y >= h || padMask[y * w + x]) return 0; // portal blocks are measured on their own
        var v = score(k, (y * w + x) * 4) / ref[k];
        if (k === 'ghost') return v > 1.6 ? Math.max(0, 3.2 - 2 * v) / 1.6 * 0.5 : v; // brighter than grey (a white wall) is not grey
        return v;
      }
      function cov(k, x, y) { // bilinear
        var x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
        return (cov1(k, x0, y0) * (1 - fx) + cov1(k, x0 + 1, y0) * fx) * (1 - fy) + (cov1(k, x0, y0 + 1) * (1 - fx) + cov1(k, x0 + 1, y0 + 1) * fx) * fy;
      }
      function edge(k, cx, cy, dx, dy, maxT) { // distance from (cx,cy) to the 50% crossing along (dx,dy)
        var prev = cov(k, cx, cy); if (prev < 0.5) return -1;
        for (var t = 0.25; t <= maxT; t += 0.25) { var c = cov(k, cx + dx * t, cy + dy * t); if (c < 0.5) return t - 0.25 + 0.25 * (prev - 0.5) / (prev - c); prev = c; }
        return -1;
      }
      var toPx = function (p) { return [p[0] * sx - 0.5, p[1] * sy - 0.5]; }, toU = function (p) { return [(p[0] + 0.5) / sx, (p[1] + 0.5) / sy]; };
      var parts = out.segs.filter(function (S) { return !S.solid && (S.k in DEF) && ref[S.k]; });
      parts.forEach(function (S) {
        var A = toPx(S.a), B = toPx(S.b), lx = B[0] - A[0], ly = B[1] - A[1], l = Math.hypot(lx, ly); if (l < 8) return;
        var ux = lx / l, uy = ly / l, nx = -uy, ny = ux, hwPx = (S.hw || DEF[S.k]) * (Math.abs(nx) * sx + Math.abs(ny) * sy), maxT = hwPx * 2.2 + 4;
        var smp = [];
        for (var q = 0; q < 25; q++) {
          var f = 0.1 + 0.8 * q / 24, cx = A[0] + lx * f, cy = A[1] + ly * f;
          // start from the brightest point near the expected centre (the skeleton can be a pixel or two off)
          var bestT = 0, bestC = -1; for (var t0 = -hwPx; t0 <= hwPx; t0 += 0.5) { var cc = cov(S.k, cx + nx * t0, cy + ny * t0); if (cc > bestC + 1e-9) { bestC = cc; bestT = t0; } }
          if (bestC < 0.7) continue; cx += nx * bestT; cy += ny * bestT;
          var e1 = edge(S.k, cx, cy, nx, ny, maxT), e2 = edge(S.k, cx, cy, -nx, -ny, maxT); if (e1 < 0 || e2 < 0) continue;
          smp.push({ x: cx + nx * (e1 - e2) / 2, y: cy + ny * (e1 - e2) / 2, wd: e1 + e2 });
        }
        if (smp.length < 6) return;
        var wds = smp.map(function (m) { return m.wd; }).sort(function (a, b) { return a - b; }), wmed = wds[wds.length >> 1];
        smp = smp.filter(function (m) { return m.wd < wmed * 1.25 + 0.75 && m.wd > wmed * 0.75 - 0.75; }); // touching other things
        if (smp.length < 6) return;
        var fit;
        for (var it = 0; it < 3; it++) { // total least squares, then drop outliers
          var mx = 0, my = 0; smp.forEach(function (m) { mx += m.x; my += m.y; }); mx /= smp.length; my /= smp.length;
          var sxx = 0, syy = 0, sxy = 0; smp.forEach(function (m) { var dx = m.x - mx, dy = m.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
          var ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), dx = Math.cos(ang), dy = Math.sin(ang); if (dx * ux + dy * uy < 0) { dx = -dx; dy = -dy; }
          fit = { x: mx, y: my, dx: dx, dy: dy };
          var res = smp.map(function (m) { return Math.abs((m.x - mx) * -dy + (m.y - my) * dx); }), rs = res.slice().sort(function (a, b) { return a - b; }), mad = rs[rs.length >> 1];
          var keep = smp.filter(function (m, i) { return res[i] <= Math.max(0.45, 3 * mad); }); if (keep.length === smp.length || keep.length < 6) break; smp = keep;
        }
        if (Math.abs(fit.dx * ux + fit.dy * uy) < Math.cos(6 * Math.PI / 180)) return; // refuses to turn a part by more than 6 degrees
        wds = smp.map(function (m) { return m.wd; }).sort(function (a, b) { return a - b; }); wmed = wds[wds.length >> 1];
        var pxPerU = Math.hypot(-fit.dy * sx, fit.dx * sy) / Math.hypot(fit.dy, fit.dx), hwU = wmed / 2 / pxPerU;
        if (Math.abs(hwU - DEF[S.k]) * 2 * pxPerU > 0.6 && hwU < DEF[S.k] * 3) S.hw = round2(hwU); else delete S.hw;
        var P1 = toU([fit.x, fit.y]), P2 = toU([fit.x + fit.dx * 10, fit.y + fit.dy * 10]), dl = dist(P1, P2);
        S._L = { px: P1[0], py: P1[1], ux: (P2[0] - P1[0]) / dl, uy: (P2[1] - P1[1]) / dl };
      });
      // joints: group shared end points, place each where the fitted lines meet best
      var groups = [];
      out.segs.forEach(function (S) { ['a', 'b'].forEach(function (e) {
        var P = S[e], g = groups.find(function (q) { return dist(q.p, P) < 0.05; }); if (!g) { g = { p: P.slice(), ends: [] }; groups.push(g); } g.ends.push({ S: S, e: e }); }); });
      function lineOf(S) { if (S._L) return S._L; var dl = dist(S.a, S.b) || 1; return { px: S.a[0], py: S.a[1], ux: (S.b[0] - S.a[0]) / dl, uy: (S.b[1] - S.a[1]) / dl }; }
      groups.forEach(function (g) {
        var Ls = g.ends.map(function (E) { return lineOf(E.S); }), a11 = 0, a12 = 0, a22 = 0, b1 = 0, b2 = 0;
        Ls.forEach(function (l) { var nx = -l.uy, ny = l.ux, c = nx * l.px + ny * l.py; a11 += nx * nx; a12 += nx * ny; a22 += ny * ny; b1 += nx * c; b2 += ny * c; });
        var det = a11 * a22 - a12 * a12, q;
        if (Ls.length > 1 && det > 0.03 * Ls.length * Ls.length) q = [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
        else { q = g.p.slice(); Ls.forEach(function (l) { var d = -l.uy * (q[0] - l.px) + l.ux * (q[1] - l.py); q[0] -= -l.uy * d / Ls.length; q[1] -= l.ux * d / Ls.length; }); }
        if (dist(q, g.p) > U.wallHW * 2) q = g.p.slice();
        g.q = q; g.ends.forEach(function (E) { E.S[E.e] = q.slice(); });
      });
      // ends: walk outwards until the colour stops
      parts.forEach(function (S) {
        ['a', 'b'].forEach(function (e) {
          var P = S[e], O = e === 'a' ? S.b : S.a, g = groups.find(function (q) { return q.ends.some(function (E) { return E.S === S && E.e === e; }); });
          var others = g ? g.ends.filter(function (E) { return E.S !== S; }) : [];
          var Pp = toPx(P), Op = toPx(O), tx = Pp[0] - Op[0], ty = Pp[1] - Op[1], tl = Math.hypot(tx, ty); if (tl < 6) return; tx /= tl; ty /= tl;
          var collinear = others.some(function (E) { var o = E.S, vx = o.b[0] - o.a[0], vy = o.b[1] - o.a[1], vl = Math.hypot(vx, vy) || 1; return Math.abs((tx * vy - ty * vx) / vl) < 0.14; });
          if (collinear) { S[e === 'a' ? 'e0' : 'e1'] = 0; return; }
          var nx = -ty, ny = tx, hwPx = (S.hw || DEF[S.k]) * (Math.abs(nx) * sx + Math.abs(ny) * sy);
          var maxOther = others.reduce(function (m, E) { return Math.max(m, (E.S.hw || DEF[E.S.k] || U.wallHW)); }, 0) * sx;
          var s0 = -Math.min(tl * 0.3, hwPx * 3 + 4), s1 = others.length ? maxOther * 2.5 + 6 : Math.min(tl, 60 + hwPx * 4);
          var frac = function (s) { var c = 0; for (var j = -3; j <= 3; j++) { var o = j / 3 * hwPx * 0.7; if (cov(S.k, Pp[0] + tx * s + nx * o, Pp[1] + ty * s + ny * o) >= 0.5) c++; } return c / 7; };
          var prevF = frac(s0); if (prevF < 0.5) return;
          var end = null;
          for (var sv = s0 + 0.25; sv <= s1; sv += 0.25) { var fr = frac(sv); if (fr < 0.5) { end = sv - 0.25 + 0.25 * (prevF - 0.5) / Math.max(1e-6, prevF - fr); break; } prevF = fr; }
          if (end == null) return;
          var pxPerU = Math.hypot(tx * sx, ty * sy) ? 1 / Math.hypot(tx / sx, ty / sy) : sx;
          if (!others.length) { S[e] = toU([Pp[0] + tx * end, Pp[1] + ty * end]); }
          else S[e === 'a' ? 'e0' : 'e1'] = round2(Math.max(-(S.hw || DEF[S.k]) - maxOther / sx - 1, end / pxPerU));
        });
      });
    })();
    // an exit shorter than the ball (10 units) can never be used: such red bits are corner fringes
    out.segs = out.segs.filter(function (S) { return S.k !== 'red' || dist(S.a, S.b) >= 8; });
    minx = 1e9; miny = 1e9; out.segs.forEach(function (s) { if (s.k === 'wall' || s.k === 'red') { minx = Math.min(minx, s.a[0], s.b[0]); miny = Math.min(miny, s.a[1], s.b[1]); } });
    var level = {
      name: opts.name || 'Imported level', count: count != null ? count : 1,
      spawn: anchor ? sh(anchor) : null,
      segs: out.segs.filter(function (s) { return dist(s.a, s.b) > 1.5; }).map(function (s) { var o = { a: sh(s.a), b: sh(s.b), k: s.k }; if (s.c) o.c = s.c; if (s.hw) o.hw = s.hw; if (s.e0 != null) o.e0 = s.e0; if (s.e1 != null) o.e1 = s.e1; return o; }),
      arcs: out.arcs.map(function (a) { return { c: sh(a.c), rad: round2(a.rad), a0: round2(a.a0, 4), a1: round2(a.a1, 4), k: a.k }; }),
      circles: out.circles.map(function (c) { var o = { p: sh(c.p), rad: round2(c.rad), k: c.k }; if (c.c) o.c = c.c; return o; })
    };
    pads.forEach(function (P) {
      var A = sh(P.strip.a), B = sh(P.strip.b), tx0 = B[0] - A[0], ty0 = B[1] - A[1], l0 = Math.hypot(tx0, ty0) || 1;
      // side: +1 when the open face is on the (-t.y, t.x) side of a->b
      var sd = (-ty0 / l0) * P.strip.n[0] + (tx0 / l0) * P.strip.n[1] > 0 ? 1 : -1;
      level.segs.push({ a: sh(P.block.a), b: sh(P.block.b), k: 'wall', hw: round2(P.block.hw) });
      level.segs.push({ a: A, b: B, k: 'portal', c: P.col, side: sd, hw: round2(P.strip.hw) });
    });
    var pcount = {}; pads.forEach(function (P) { pcount[P.col] = (pcount[P.col] || 0) + 1; });
    Object.keys(pcount).forEach(function (c) { if (pcount[c] !== 2) rep.notes.push(pcount[c] + ' portal pad(s) of one colour: portals work in pairs, check the colours in the editor.'); });
    if (!level.spawn) { level.spawn = [50, 150]; rep.notes.push('No ball found; anchor set to (50, 150). Move it in the editor.'); }
    rep.counter = count; rep.ms = Date.now() - t0;
    rep.found = { walls: level.segs.filter(function (s) { return s.k === 'wall'; }).length, exits: level.segs.filter(function (s) { return s.k === 'red'; }).length + level.arcs.filter(function (a) { return a.k === 'red'; }).length,
      bricks: level.segs.filter(function (s) { return s.k === 'yellow'; }).length, ghosts: level.segs.filter(function (s) { return s.k === 'ghost'; }).length, arcs: level.arcs.length,
      checkpoints: level.circles.filter(function (c) { return c.k === 'checkpoint'; }).length, keys: level.circles.filter(function (c) { return c.k === 'key'; }).length, doors: level.segs.filter(function (s) { return s.k === 'door'; }).length, portals: level.segs.filter(function (s) { return s.k === 'portal'; }).length };
    return { level: level, report: rep, glyphs: glyphs, debug: { box: PB, sx: sx, sy: sy, origin: [minx, miny], dots: dots.map(function (d) { return d.p; }), ballPos: ballPos } };
  }
  function round2(v, d) { var k = Math.pow(10, d || 2); return Math.round(v * k) / k; }
  function hueName(hh) { return hh < 15 || hh >= 345 ? '#ff5f7e' : hh < 45 ? '#ff9800' : hh < 70 ? '#ffd60a' : hh < 170 ? '#7cd65a' : hh < 200 ? '#26d7c4' : hh < 250 ? '#29b6f6' : '#b388ff'; }
  function bestCollinear(dots) {
    var best = null, bs = 1e9;
    for (var a = 0; a < dots.length; a++) for (var b = 0; b < dots.length; b++) {
      if (a === b) continue; var A = dots[a].p, Bp = dots[b].p, sv = [Bp[0] - A[0], Bp[1] - A[1]], sl = Math.sqrt(sv[0] * sv[0] + sv[1] * sv[1]);
      if (sl < 2 || sl > 9) continue;
      // third dot (may be hidden under the ball)
      var third = dots.find(function (d, k) { return k !== a && k !== b && dist(d.p, [Bp[0] + sv[0], Bp[1] + sv[1]]) < 1.5; });
      var sc = Math.abs(dots[a].r - dots[b].r) + (third ? 0 : 1) + Math.abs(sl * 4 - U.pull) * 0.05;
      if (sc < bs) { bs = sc; best = [dots[a], dots[b]]; }
    }
    return best;
  }
  // joints: endpoints that are close meet at the intersection of their lines (corners, wall/exit joints)
  function snap(segs, tol) {
    // straighten (first, so corners are joined on straight lines) near-axis-aligned segments (game walls are mostly axis aligned)
    segs.forEach(function (s) {
      var dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], an = Math.abs(Math.atan2(dy, dx)) * 180 / Math.PI;
      if (an < 1.2 || an > 178.8) { var y = (s.a[1] + s.b[1]) / 2; s.a = [s.a[0], y]; s.b = [s.b[0], y]; }
      else if (Math.abs(an - 90) < 1.2) { var x = (s.a[0] + s.b[0]) / 2; s.a = [x, s.a[1]]; s.b = [x, s.b[1]]; }
    });
    var pts = []; segs.forEach(function (s, i) { pts.push({ s: i, e: 'a', p: s.a }, { s: i, e: 'b', p: s.b }); });
    var grp = pts.map(function (_, i) { return i; });
    function f(i) { while (grp[i] !== i) i = grp[i] = grp[grp[i]]; return i; }
    function compatible(si, sj) { // join only at real corners or straight continuations, never parallel neighbours
      var A = segs[si], B = segs[sj], ax = A.b[0] - A.a[0], ay = A.b[1] - A.a[1], bx = B.b[0] - B.a[0], by = B.b[1] - B.a[1];
      var la = Math.hypot(ax, ay), lb = Math.hypot(bx, by); if (!la || !lb) return true;
      var cross = Math.abs((ax * by - ay * bx) / (la * lb));
      if (cross > 0.17) return true;                                   // corner (> ~10 degrees)
      var off = Math.abs((B.a[0] - A.a[0]) * ay - (B.a[1] - A.a[1]) * ax) / la; // perpendicular offset between the lines
      return off < 1.2;                                                // collinear continuation (e.g. wall -> exit)
    }
    for (var i = 0; i < pts.length; i++) for (var j = i + 1; j < pts.length; j++) if (pts[i].s !== pts[j].s && !segs[pts[i].s].solid && !segs[pts[j].s].solid && dist(pts[i].p, pts[j].p) < tol && compatible(pts[i].s, pts[j].s)) grp[f(i)] = f(j);
    // grouping is transitive: a brick and an exit that both touch one wall corner would be glued together although
    // they are parallel neighbours. Split such groups, longest parts first; a part left on its own keeps its own end.
    var acc0 = {}; pts.forEach(function (q, i) { var r = f(i); (acc0[r] = acc0[r] || []).push(i); });
    Object.keys(acc0).forEach(function (r) {
      var g = acc0[r]; if (g.length < 3) return;
      var L = function (i) { var S = segs[pts[i].s]; return dist(S.a, S.b); };
      g.sort(function (x, y) { return L(y) - L(x); });
      var cl = [];
      var chip = function (i) { return L(i) < U.wallHW * 2.2 && segs[pts[i].s].k === 'wall'; }; // corner chips go with anything; they are removed later
      g.forEach(function (i) { var c = cl.find(function (c) { return c.every(function (j) { return chip(i) || chip(j) || (pts[i].s !== pts[j].s && compatible(pts[i].s, pts[j].s)); }); }); if (c) c.push(i); else cl.push([i]); });
      if (cl.length < 2) return;
      cl.forEach(function (c) { c.forEach(function (i) { grp[i] = c[0]; }); grp[c[0]] = c[0]; });
    });
    var acc = {}; pts.forEach(function (q, i) { var r = f(i); (acc[r] = acc[r] || []).push(q); });
    Object.keys(acc).forEach(function (r) {
      var g = acc[r]; if (g.length < 2) return;
      var X = [], k1, k2;
      for (k1 = 0; k1 < g.length; k1++) for (k2 = k1 + 1; k2 < g.length; k2++) {
        var A = segs[g[k1].s], B = segs[g[k2].s];
        var LA = { mx: A.a[0], my: A.a[1], ux: A.b[0] - A.a[0], uy: A.b[1] - A.a[1] }, LB = { mx: B.a[0], my: B.a[1], ux: B.b[0] - B.a[0], uy: B.b[1] - B.a[1] };
        var la = Math.hypot(LA.ux, LA.uy), lb = Math.hypot(LB.ux, LB.uy); LA.ux /= la; LA.uy /= la; LB.ux /= lb; LB.uy /= lb;
        if (Math.abs(LA.ux * LB.uy - LA.uy * LB.ux) > 0.17) { var P = intersect(LA, LB); if (P && dist(P, g[k1].p) < tol * 1.6) X.push(P); }
      }
      var mx = 0, my = 0;
      if (X.length) { X.forEach(function (p) { mx += p[0]; my += p[1]; }); mx /= X.length; my /= X.length; }
      else { g.forEach(function (q) { mx += q.p[0]; my += q.p[1]; }); mx /= g.length; my /= g.length; }
      g.forEach(function (q) { segs[q.s][q.e] = [mx, my]; });
    });
  }
  // corners shared by a horizontal and a vertical wall become exactly square
  function axisLock(segs) {
    var J = [];
    function joint(p) { for (var k = 0; k < J.length; k++) if (dist(J[k].p, p) < 0.05) return J[k]; var j = { p: p.slice(), x: [], y: [] }; J.push(j); return j; }
    var refs = segs.map(function (s) { return s.solid ? [{ p: s.a.slice(), x: [], y: [] }, { p: s.b.slice(), x: [], y: [] }] : [joint(s.a), joint(s.b)]; });
    segs.forEach(function (s, i) {
      var dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], an = Math.abs(Math.atan2(dy, dx)) * 180 / Math.PI;
      if (an < 3 || an > 177) { var y = (s.a[1] + s.b[1]) / 2; refs[i][0].y.push(y); refs[i][1].y.push(y); }
      else if (Math.abs(an - 90) < 3) { var x = (s.a[0] + s.b[0]) / 2; refs[i][0].x.push(x); refs[i][1].x.push(x); }
    });
    var avg = function (a) { return a.reduce(function (p, q) { return p + q; }, 0) / a.length; };
    J.forEach(function (j) { if (j.x.length) j.p[0] = avg(j.x); if (j.y.length) j.p[1] = avg(j.y); });
    segs.forEach(function (s, i) { s.a = refs[i][0].p.slice(); s.b = refs[i][1].p.slice(); });
  }
  function readCounter(C, w, h, PB, sx, sy, templates, rep, glyphsOut) {
    var n = w * h, faint = new Uint8Array(n), care = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      var x = i % w, y = (i / w) | 0; if (x < PB.x0 || x > PB.x1 || y < PB.y0 || y > PB.y1) continue;
      var c = C.cls[i]; faint[i] = c === C_FAINT ? 1 : 0; care[i] = c === C_FAINT || c === C_BG ? 1 : 0;
    }
    // bridge digit fragments across anything drawn on top (ghost bars, walls, trails): occluders up to ~7 units
    var seg = faint.slice(), gx = Math.round(7 * sx), gy = Math.round(7 * sy), x, y;
    for (y = PB.y0; y <= PB.y1; y++) { var last = -1; for (x = PB.x0; x <= PB.x1; x++) { var p = y * w + x;
      if (faint[p]) { if (last >= 0 && x - last > 1 && x - last <= gx) { var occl = true; for (var k = last + 1; k < x; k++) if (C.cls[y * w + k] === C_BG) { occl = false; break; } if (occl) for (k = last + 1; k < x; k++) seg[y * w + k] = 1; } last = x; } } }
    for (x = PB.x0; x <= PB.x1; x++) { var lastY = -1; for (y = PB.y0; y <= PB.y1; y++) { var q = y * w + x;
      if (faint[q]) { if (lastY >= 0 && y - lastY > 1 && y - lastY <= gy) { var occ2 = true; for (var k2 = lastY + 1; k2 < y; k2++) if (C.cls[k2 * w + x] === C_BG) { occ2 = false; break; } if (occ2) for (k2 = lastY + 1; k2 < y; k2++) seg[k2 * w + x] = 1; } lastY = y; } } }
    var FC = components(seg, w, h, true), H = (PB.y1 - PB.y0), glyphs = [];
    var Wd = PB.x1 - PB.x0;
    // trim each component to its dense core (drops thin lines / glows that touch a digit)
    var hs = FC.comps.filter(function (c) { return c.area > 40 && c.y1 - c.y0 + 1 > H * 0.12; }).map(function (c) { return c.y1 - c.y0 + 1; }).sort(function (a, b) { return a - b; });
    var medH = hs.length ? hs[hs.length >> 1] : 0;
    FC.comps.forEach(function (c) {
      if (c.area < 40 || !medH || c.y1 - c.y0 + 1 < medH * 1.4) return; // only abnormally tall pieces
      var rows = new Uint32Array(c.y1 - c.y0 + 1), cols = new Uint32Array(c.x1 - c.x0 + 1), yy, xx;
      for (yy = c.y0; yy <= c.y1; yy++) for (xx = c.x0; xx <= c.x1; xx++) if (FC.lab[yy * w + xx] === c.id) { rows[yy - c.y0]++; cols[xx - c.x0]++; }
      function core(arr) { var mx = 0, k; for (k = 0; k < arr.length; k++) if (arr[k] > mx) mx = arr[k]; var th = mx * 0.1, best = [0, -1], st = -1;
        for (k = 0; k <= arr.length; k++) { var on = k < arr.length && arr[k] >= th; if (on && st < 0) st = k; if (!on && st >= 0) { if (k - 1 - st > best[1] - best[0]) best = [st, k - 1]; st = -1; } } return best; }
      var rc = core(rows), cc2 = core(cols); c.y1 = c.y0 + rc[1]; c.y0 = c.y0 + rc[0]; c.x1 = c.x0 + cc2[1]; c.x0 = c.x0 + cc2[0];
    });
    FC.comps.forEach(function (c) { var gh = c.y1 - c.y0 + 1, gw = c.x1 - c.x0 + 1, fill = c.area / (gw * gh);
      if (gh > H * 0.12 && gw < Wd * 0.8 && c.area > 40 && fill > 0.08 && fill < 0.75 && (gw / sx) / (gh / sy) > 0.17) glyphs.push(c); });
    if (!glyphs.length) { rep.notes.push('No counter digits found.'); return null; }
    // the text row: the glyph whose row (glyphs overlapping it vertically) has the most ink
    function rowOf(g0) { return glyphs.filter(function (g) { var ov = Math.min(g.y1, g0.y1) - Math.max(g.y0, g0.y0); return ov > 0.5 * Math.min(g.y1 - g.y0, g0.y1 - g0.y0); }); }
    glyphs.sort(function (a, b) { return (b.y1 - b.y0) - (a.y1 - a.y0); });
    var ref = glyphs[0], row = glyphs.filter(function (g) { var ov = Math.min(g.y1, ref.y1) - Math.max(g.y0, ref.y0); return ov > 0.5 * (ref.y1 - ref.y0); });
    row.sort(function (a, b) { return a.x0 - b.x0; });
    // merge pieces of one digit split by an occluding wall (horizontal overlap)
    var merged = [];
    row.forEach(function (g) { var l = merged[merged.length - 1]; if (l && g.x0 <= l.x1 - 2) { l.x0 = Math.min(l.x0, g.x0); l.x1 = Math.max(l.x1, g.x1); l.y0 = Math.min(l.y0, g.y0); l.y1 = Math.max(l.y1, g.y1); } else merged.push({ x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1 }); });
    var digits = '', conf = 1, glyphH = ref.y1 - ref.y0 + 1;
    merged.forEach(function (g) {
      // glyphs share the row's height: a "1" or a "7" is narrow, so judge aspect in undistorted units
      var y0 = Math.min(g.y0, ref.y0), y1 = Math.max(g.y1, ref.y1);
      var F = glyphFeature(faint, care, w, g.x0, y0, g.x1, y1), aspect = ((g.x1 - g.x0 + 1) / sx) / ((y1 - y0 + 1) / sy);
      glyphsOut.push({ box: [g.x0, y0, g.x1, y1], f: Array.from(F.f, function (v) { return Math.round(v * 100) / 100; }), care: Array.from(F.m, function (v) { return v > 0.5 ? 1 : 0; }), aspect: +aspect.toFixed(3) });
      if (!templates.length) return;
      var m = matchGlyph(F, aspect, templates); if (!m) return; digits += m.d; conf = Math.min(conf, m.score);
    });
    if (!templates.length) return null;
    rep.counterConfidence = +conf.toFixed(3);
    rep.counterGlyphHeightUnits = +((glyphH) / sy).toFixed(1);
    return digits ? parseInt(digits, 10) : null;
  }
  function makeTemplate(px, w, h, digitString, opts) {
    // learn glyph templates from a screenshot whose counter is known
    var C = classify(px, w, h), n = w * h, white = new Uint8Array(n); for (var i = 0; i < n; i++) white[i] = C.cls[i] === C_WHITE ? 1 : 0;
    var WC = components(white, w, h, true), box = null, ba = 0;
    WC.comps.forEach(function (c) { var a = (c.x1 - c.x0) * (c.y1 - c.y0); if (a > ba && c.area > 200) { ba = a; box = c; } });
    var PB = { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
    var tx = runMode(white, w, h, true, PB), ty = runMode(white, w, h, false, PB), sx = tx / (2 * U.wallHW), sy = ty / (2 * U.wallHW);
    var faint = new Uint8Array(n), care = new Uint8Array(n);
    for (i = 0; i < n; i++) { var x = i % w, y = (i / w) | 0; if (x < PB.x0 || x > PB.x1 || y < PB.y0 || y > PB.y1) continue; faint[i] = C.cls[i] === C_FAINT ? 1 : 0; care[i] = C.cls[i] === C_FAINT || C.cls[i] === C_BG ? 1 : 0; }
    var FC = components(faint, w, h, true), H = PB.y1 - PB.y0, glyphs = [];
    FC.comps.forEach(function (c) { if (c.y1 - c.y0 + 1 > H * 0.12 && c.area > 40) glyphs.push(c); });
    glyphs.sort(function (a, b) { return (b.y1 - b.y0) - (a.y1 - a.y0); });
    if (!glyphs.length) return [];
    var ref = glyphs[0], row = glyphs.filter(function (g) { var ov = Math.min(g.y1, ref.y1) - Math.max(g.y0, ref.y0); return ov > 0.5 * (ref.y1 - ref.y0); }).sort(function (a, b) { return a.x0 - b.x0; });
    var merged = []; row.forEach(function (g) { var l = merged[merged.length - 1]; if (l && g.x0 <= l.x1 - 2) { l.x0 = Math.min(l.x0, g.x0); l.x1 = Math.max(l.x1, g.x1); l.y0 = Math.min(l.y0, g.y0); l.y1 = Math.max(l.y1, g.y1); } else merged.push({ x0: g.x0, x1: g.x1, y0: g.y0, y1: g.y1 }); });
    if (merged.length !== digitString.length) return [];
    return merged.map(function (g, k) {
      var y0 = Math.min(g.y0, ref.y0), y1 = Math.max(g.y1, ref.y1);
      var F = glyphFeature(faint, care, w, g.x0, y0, g.x1, y1);
      return { d: digitString[k], f: Array.from(F.f, function (v) { return Math.round(v * 100) / 100; }), aspect: +(((g.x1 - g.x0 + 1) / sx) / ((y1 - y0 + 1) / sy)).toFixed(3), care: F.m };
    });
  }
  return { detect: detect, makeTemplate: makeTemplate, classify: classify, U: U };
})();
if (typeof module !== 'undefined') module.exports = WALLS_I2M;
