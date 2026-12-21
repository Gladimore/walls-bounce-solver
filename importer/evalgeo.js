// Engine-accurate check of an imported level against its picture.
// node evalgeo.js detector.js file.raw [overlay.png-prefix]
const fs = require('fs'), path = require('path');
const D = require(path.resolve(process.argv[2])), W = require('../src/engine.js');
const f = process.argv[3], buf = fs.readFileSync(f), w = buf.readUInt32LE(0), h = buf.readUInt32LE(4);
const px = new Uint8ClampedArray(buf.buffer, buf.byteOffset + 8, w * h * 4);
const T = JSON.parse(fs.readFileSync(__dirname + '/templates_all.json'));
const r = D.detect(px.slice(), w, h, { templates: T });
const C = D.classify(px.slice(), w, h), d = r.debug, sx = d.sx, sy = d.sy, ox = d.origin[0], oy = d.origin[1];
const L = W.prep(r.level);
const KC = { wall: 1, red: 2, yellow: 3, ghost: 6, pink: 4 }; // detector class ids
const clsId = { wall: 1, red: 2, yellow: 3, pink: 4, ghost: 5 };
const res = {};
// rasterise each kind's union of rounded-square rectangles (engine geometry: ends extended by ext0/ext1, square)
const kinds = ['wall', 'red', 'yellow', 'ghost'];
const box = d.box, ball = r.level.spawn;
const draw = {};
kinds.forEach(k => draw[k] = new Uint8Array(w * h));
L.segs.forEach(s => {
  if (!(s.k in draw) || s.move) return;
  const m = draw[s.k], ux = s.bx - s.ax, uy = s.by - s.ay, l = Math.hypot(ux, uy); if (!l) return;
  const tx = ux / l, ty = uy / l, nx = -ty, ny = tx, s0 = -s.ext0, s1 = l + s.ext1, hw = s.hw;
  const xs = [s.ax + tx * s0 + nx * hw, s.ax + tx * s0 - nx * hw, s.ax + tx * s1 + nx * hw, s.ax + tx * s1 - nx * hw].map(v => (v + ox) * sx - 0.5);
  const ys = [s.ay + ty * s0 + ny * hw, s.ay + ty * s0 - ny * hw, s.ay + ty * s1 + ny * hw, s.ay + ty * s1 - ny * hw].map(v => (v + oy) * sy - 0.5);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(h - 1, Math.ceil(Math.max(...ys))); y++)
    for (let x = Math.max(0, Math.floor(Math.min(...xs))); x <= Math.min(w - 1, Math.ceil(Math.max(...xs))); x++) {
      const u = (x + 0.5) / sx - ox, v = (y + 0.5) / sy - oy, a = (u - s.ax) * tx + (v - s.ay) * ty, b = (u - s.ax) * nx + (v - s.ay) * ny;
      if (a >= s0 && a <= s1 && Math.abs(b) <= hw) m[y * w + x] = 1;
    }
});
const bx = (ball[0] + ox) * sx, by = (ball[1] + oy) * sy, br = 6.5 * sx;
// truth = 50% colour coverage (the physical edge of an anti-aliased shape), per kind
const bgv = C.bg;
const score = (k, o) => { const r = px[o], g = px[o + 1], b = px[o + 2];
  if (k === 'wall') return Math.min(r, g, b) - bgv; if (k === 'red') return r - Math.max(g, b); if (k === 'yellow') return Math.min(r, g) - b;
  const L = (r + g + b) / 3, sat = Math.max(r, g, b) - Math.min(r, g, b); return sat > 45 ? 0 : L - bgv; };
const ref = {}; kinds.forEach(k => { const v = []; for (let y = box.y0; y <= box.y1; y += 2) for (let x = box.x0; x <= box.x1; x += 2) { const i = y * w + x; if (C.cls[i] === clsId[k]) v.push(score(k, i * 4)); } v.sort((a, b) => a - b); ref[k] = v.length > 20 ? v[(v.length * 0.6) | 0] : 1e9; });
const truthOf = (k, i) => { const v = score(k, i * 4) / ref[k]; return k === 'ghost' ? v >= 0.5 && v <= 1.6 : v >= 0.5; };
const holes = r.level.circles.map(c => [(c.p[0] + ox) * sx, (c.p[1] + oy) * sy, c.rad * sx + 3]).concat((d.dots || []).map(p => [p[0], p[1], 3.2 * sx]));
let tot = { poke: 0, miss: 0, both: 0 };
const ov = Buffer.alloc(w * h * 3);
for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
  const i = y * w + x; if (Math.hypot(x - bx, y - by) < br) continue; if (holes.some(q => Math.hypot(x - q[0], y - q[1]) < q[2])) continue;
  ov[i * 3] = ov[i * 3 + 1] = ov[i * 3 + 2] = C.L[i] >> 1;
  kinds.forEach(k => {
    const t = truthOf(k, i), p = draw[k][i];
    if (!res[k]) res[k] = { poke: 0, miss: 0, both: 0 };
    if (p && t) res[k].both++; else if (p) { res[k].poke++; ov[i * 3] = 255; ov[i * 3 + 1] = 40; ov[i * 3 + 2] = 40; } else if (t) { res[k].miss++; ov[i * 3] = 40; ov[i * 3 + 1] = 120; ov[i * 3 + 2] = 255; }
  });
}
// anti-aliased edges are half-covered: ignore one-pixel slivers by also reporting an eroded count
kinds.forEach(k => { const q = res[k]; if (q && q.both + q.poke + q.miss) { tot.poke += q.poke; tot.miss += q.miss; tot.both += q.both; } });
const out = { file: f, kinds: Object.fromEntries(Object.entries(res).filter(([k, q]) => q.both + q.poke + q.miss > 0)), iou: +(tot.both / (tot.both + tot.poke + tot.miss)).toFixed(4), poke: tot.poke, miss: tot.miss };
console.log(JSON.stringify(out));
if (process.argv[4]) { fs.writeFileSync(process.argv[4] + '.rgb', ov); fs.writeFileSync(process.argv[4] + '.json', JSON.stringify({ w, h, box })); }
