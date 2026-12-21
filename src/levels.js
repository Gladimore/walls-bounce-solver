// Level set. Box is 100 wide x 200 tall (measured from the recording: 255 x 512 px) (y grows downward), like the phone layout.
var WALLS_LEVELS = (function () {
  function S(ax, ay, bx, by, k, extra) { var o = { a: [ax, ay], b: [bx, by], k: k || 'wall' }; if (extra) for (var p in extra) o[p] = extra[p]; return o; }
  // rectangle outline with optional replacements on a side: gaps = [{side:'top'|'right'|'bottom'|'left', from, to, k}]
  function box(x0, y0, x1, y1, specials) {
    specials = specials || [];
    var sides = { top: [x0, y0, x1, y0], right: [x1, y0, x1, y1], bottom: [x0, y1, x1, y1], left: [x0, y0, x0, y1] };
    var out = [];
    Object.keys(sides).forEach(function (name) {
      var s = sides[name], horiz = s[1] === s[3];
      var lo = horiz ? s[0] : s[1], hi = horiz ? s[2] : s[3];
      var cuts = specials.filter(function (q) { return q.side === name; }).sort(function (a, b) { return a.from - b.from; });
      var cur = lo;
      function seg(a, b, k) { if (b - a < 1e-9) return; out.push(horiz ? S(a, s[1], b, s[1], k) : S(s[0], a, s[0], b, k)); }
      cuts.forEach(function (q) { seg(cur, q.from, 'wall'); if (q.k) seg(q.from, q.to, q.k); cur = q.to; });
      seg(cur, hi, 'wall');
    });
    return out;
  }
  var L = [];
  L.push({ name: 'Level 1', count: 1, spawn: [50, 150], // measured from the second recording
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 56.5, to: 106.5, k: 'red' }]) });
  L.push({ name: 'Level 4 — two bounces', count: 2, spawn: [50, 150],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 0, to: 100, k: 'red' }]) });
  L.push({ name: 'Level 9 — corner ramps', count: 2, spawn: [50, 60],
    segs: box(0, 0, 100, 100, [{ side: 'top', from: 55, to: 100, k: 'red' }]).concat([S(0, 75, 25, 100), S(100, 75, 75, 100)]) });
  L.push({ name: 'Level 13 — the pillar', count: 3, spawn: [35, 160],
    segs: box(0, 0, 100, 200, [{ side: 'bottom', from: 0, to: 100, k: 'red' }]).concat([S(50, 55, 50, 120)]) });
  L.push({ name: 'Level 21 — four diagonals', count: 3, spawn: [20, 170],
    segs: box(0, 0, 100, 200, [{ side: 'left', from: 120, to: 200, k: 'red' }]).concat([S(12, 45, 32, 25), S(65, 25, 85, 45), S(60, 120, 80, 100), S(65, 175, 85, 155)]) });
  // Levels 27 and 28 were rebuilt from the recording with the screenshot importer.
  // A checkpoint catches the ball, stops it at its centre, and you throw again from there.
  L.push({ name: 'Level 27 — checkpoint', count: 1, spawn: [25.3, 153],
    segs: box(0, 0, 100, 200, [{ side: 'bottom', from: 50, to: 100, k: 'red' }]).concat([S(50, 0, 50, 104.7), S(50, 147.3, 50, 200)]),
    circles: [{ p: [74.7, 49], rad: 7.3, k: 'checkpoint' }] });
  L.push({ name: 'Level 28 — moving checkpoint', count: 1, spawn: [24.8, 126.4],
    segs: box(0, 0, 100, 153, [{ side: 'top', from: 50, to: 100, k: 'red' }]).concat([S(50, 0, 50, 65.5), S(50, 89.6, 50, 153)]),
    circles: [{ p: [25.4, 77.5], rad: 7.3, k: 'checkpoint', move: { type: 'hop', dx: 50, dy: 0, dwell: 2.05, travel: 0.13 } }] });
  L.push({ name: 'Level 33 — the arc', count: 1, spawn: [50, 100],
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 0, to: 70, k: 'red' }]).concat([S(0, 95, 20, 95), S(80, 95, 100, 95)]),
    arcs: [{ c: [50, 95], rad: 24, a0: -Math.PI * 0.35, a1: Math.PI * 1.35 }] });
  L.push({ name: 'Level 38 — yellow brick', count: 3, spawn: [60, 160],
    segs: [S(0, 40, 40, 0, 'red'), S(40, 0, 100, 40), S(100, 40, 100, 200), S(100, 200, 0, 200), S(0, 200, 0, 40),
      S(2, 110, 98, 110, 'yellow')] });
  L.push({ name: 'Level 45 — yellow stack (18)', count: 18, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 0, to: 100, k: 'red' }]).concat(
      [0, 1, 2, 3, 4, 5, 6, 7].map(function (i) { return S(2, 5.5 + i * 4.5, 98, 5.5 + i * 4.5, 'yellow'); })) });
  L.push({ name: 'Level 49 — ghost wall', count: 4, spawn: [25, 150],
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 20, to: 75, k: 'red' }]).concat([S(50, 20, 50, 200, 'ghost')]) });
  L.push({ name: 'Level 16 — moving bar', count: 1, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 0, to: 100, k: 'red' }]).concat([S(35, 60, 65, 60, 'wall', { move: { type: 'slide', dx: 30, dy: 0, period: 2.4 } })]) });
  L.push({ name: 'Level 54 — rotating ghost', count: 2, spawn: [50, 175], zone: [38, 150, 62, 200],
    segs: [S(0, 0, 0, 140), S(0, 140, 40, 140), S(40, 140, 40, 200), S(40, 200, 60, 200), S(60, 200, 60, 140), S(60, 140, 100, 140), S(100, 140, 100, 0),
      S(0, 0, 100, 0, 'red'), S(2, 4, 98, 4, 'yellow'),
      S(25, 75, 75, 75, 'ghost', { move: { type: 'rot', cx: 50, cy: 75, w: 1.3 } })] });
  L.push({ name: 'Level 58 — hit the pink wall', count: 2, spawn: [50, 60],
    segs: box(0, 0, 100, 100, [{ side: 'right', from: 60, to: 85, k: 'red' }]).concat([S(30, 6, 70, 6, 'pink'), S(30, 60, 55, 82)]) });
  L.push({ name: 'Key & door (inferred)', count: 3, spawn: [30, 160],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 60, to: 100, k: 'red' }]).concat([S(60, 0, 60, 45), S(60, 45, 100, 45, 'door', { c: 'orange' })]),
    circles: [{ p: [25, 40], rad: 5, k: 'key', c: 'orange' }] });
  L.push({ name: 'Color portals (inferred)', count: 2, spawn: [25, 160],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 55, to: 100, k: 'red' }, { side: 'left', from: 20, to: 60, k: 'portal' }, { side: 'right', from: 130, to: 170, k: 'portal' }]).concat([
      S(50, 0, 50, 200)]).map(function (s) { if (s.k === 'portal' && !s.c) s.c = '#29b6f6'; return s; }) });
  L.push({ name: 'Arrow pad (inferred)', count: 3, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 20, to: 50, k: 'red' }]).concat([S(20, 100, 80, 100)]),
    circles: [{ p: [15, 140], rad: 7, k: 'arrow', ang: -Math.PI / 2 }] });
  L.push({ name: 'Classic — 100 bounces', count: 100, spawn: [50, 150],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 40, to: 60, k: 'red' }]) });
  L.push({ name: 'Chaos — 300 bounces', count: 300, spawn: [50, 150],
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 30, to: 45, k: 'red' }]).concat([S(0, 30, 25, 0), S(75, 200, 100, 160), S(30, 95, 55, 110)]),
    arcs: [{ c: [70, 60], rad: 12, a0: 0, a1: Math.PI * 2 - 0.001 }] });
  L.push({ name: 'Classic — 1000 bounces', count: 1000, spawn: [50, 150],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 42, to: 58, k: 'red' }]) });
  L.push({ name: 'Sinai chaos — 500, fixed start', count: 500, spawn: [50, 160], fixedSpawn: true,
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 35, to: 65, k: 'red' }]),
    arcs: [{ c: [50, 95], rad: 22, a0: 0, a1: Math.PI * 2 - 1e-6 }, { c: [20, 40], rad: 8, a0: 0, a1: Math.PI * 2 - 1e-6 }, { c: [80, 150], rad: 8, a0: 0, a1: Math.PI * 2 - 1e-6 }] });
  // ---- moving walls (made for this recreation: slide, back-and-forth, hop, rotate, swing) ----
  L.push({ name: 'Moving — gate', count: 2, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 35, to: 65, k: 'red' }]).concat([
      S(0, 90, 30, 90), S(70, 90, 100, 90),
      S(30, 90, 50, 90, 'wall', { move: { type: 'linear', dx: 20, dy: 0, period: 3 } })]) });
  L.push({ name: 'Moving — piston', count: 4, spawn: [25, 165],
    segs: box(0, 0, 100, 200, [{ side: 'right', from: 20, to: 50, k: 'red' }]).concat([
      S(50, 60, 50, 200), S(16, 40, 38, 40, 'wall', { move: { type: 'hop', dx: 0, dy: 70, dwell: 1.2, travel: 0.6 } })]) });
  L.push({ name: 'Moving — windmill', count: 6, spawn: [50, 175],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 0, to: 30, k: 'red' }]).concat([
      S(20, 80, 80, 80, 'wall', { move: { type: 'rot', cx: 50, cy: 80, w: 1.1 } }),
      S(50, 50, 50, 110, 'wall', { move: { type: 'rot', cx: 50, cy: 80, w: 1.1 } })]) });
  L.push({ name: 'Moving — pendulum', count: 8, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'left', from: 10, to: 40, k: 'red' }]).concat([
      S(50, 20, 50, 85, 'wall', { move: { type: 'swing', cx: 50, cy: 20, amp: 0.55, period: 2.6 } }),
      S(20, 130, 80, 130, 'yellow'), S(0, 60, 25, 60)]) });
  L.push({ name: 'Moving — chaos 120', count: 120, spawn: [50, 170],
    segs: box(0, 0, 100, 200, [{ side: 'top', from: 40, to: 60, k: 'red' }]).concat([
      S(30, 60, 50, 60, 'wall', { move: { type: 'slide', dx: 15, dy: 0, period: 2.2 } }),
      S(55, 120, 75, 120, 'wall', { move: { type: 'slide', dx: -12, dy: 10, period: 3.1, ph: 1 } }),
      S(50, 85, 50, 105, 'wall', { move: { type: 'rot', cx: 50, cy: 95, w: -0.8 } })]) });
  // Imported with the screenshot reader from a community level ("Myfirstlevel", shown as Level 71): portal pads,
  // thinner inner walls and grey ghost bars, all measured from the picture.
  L.push({"name":"Level 71 — portals (Myfirstlevel)","count":5,"spawn":[75.17,99.41],"segs":[{"a":[50.28,74.57],"b":[50.28,98.31],"k":"wall","hw":2.05},{"a":[0.01,98.31],"b":[50.28,98.31],"k":"wall","hw":1.99},{"a":[0.01,98.31],"b":[0.03,200.11],"k":"wall"},{"a":[0.03,200.11],"b":[47.54,200.11],"k":"wall"},{"a":[0.01,98.31],"b":[0,0],"k":"wall"},{"a":[0,0],"b":[100.22,0],"k":"wall"},{"a":[100.22,0],"b":[100.11,123.31],"k":"wall"},{"a":[50.28,98.31],"b":[50.28,123.31],"k":"wall","hw":2.05},{"a":[50.28,123.31],"b":[65.62,123.31],"k":"wall","hw":1.69},{"a":[100.11,123.31],"b":[100.04,157.55],"k":"wall"},{"a":[100.11,123.31],"b":[65.62,123.31],"k":"wall","hw":1.69},{"a":[65.62,123.31],"b":[100.04,157.55],"k":"wall","hw":1.39},{"a":[100.04,157.55],"b":[100.1,200.11],"k":"wall"},{"a":[47.54,200.11],"b":[100.1,200.11],"k":"red"},{"a":[90.79,17.12],"b":[54.29,53.54],"k":"ghost"},{"a":[0.77,129.56],"b":[36.21,165.28],"k":"ghost"},{"a":[3.89,6.57],"b":[3.89,40.9],"k":"wall","hw":1.26},{"a":[6,8.13],"b":[6,39.34],"k":"portal","c":"#29b6f6","side":-1,"hw":0.84},{"a":[5.7,196.5],"b":[40.16,196.5],"k":"wall","hw":1.02},{"a":[7.33,194.69],"b":[38.65,194.69],"k":"portal","c":"#29b6f6","side":-1,"hw":0.78}],"arcs":[],"circles":[]});
  return L;
})();
if (typeof module !== 'undefined') module.exports = WALLS_LEVELS;
